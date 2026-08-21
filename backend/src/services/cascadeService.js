/**
 * Движок каскада уведомлений (§8) — ядро системы.
 *
 * Отвечает за: материализацию ступеней по расписанию мастера, своевременную
 * отправку через абстракцию канала, эскалацию «нет ответа → следующий канал»,
 * fallback мастеру, остановку при ответе клиента, идемпотентность и устойчивость
 * к гонкам, детальное логирование каждого шага в logs.message_log (с master_id).
 *
 * Гарантии корректности — на уровне БД (§8.4): атомарный захват ступени
 * pending→processing через FOR UPDATE SKIP LOCKED и CAS-переходы статуса; ни
 * повторный тик крона, ни параллельные тики, ни несколько инстансов backend не
 * приводят к двойной отправке. Очередь+крон (pg-boss, src/cascade/queue.js)
 * лишь надёжно запускают тик; реальная дисциплина — в этих транзакциях.
 *
 * Каналы инъецируются (реестр) — это и точка подключения реальных драйверов
 * (Telegram yut, Email iid), и способ детерминированно тестировать отправку.
 */

import { withTransaction } from '../db/pool.js';
import { config } from '../config/env.js';
import * as notificationModel from '../models/notification.js';
import * as messageLogModel from '../models/messageLog.js';
import * as cascadeSettingsModel from '../models/cascadeSettings.js';
import { buildDefaultRegistry } from '../cascade/channels/registry.js';
import { buildClientReminder, buildMasterFallback } from '../cascade/messages.js';

const MS_PER_MINUTE = 60000;
const ACTIVE_SLOT_STATUSES = new Set(['scheduled', 'confirmed']);
const FALLBACK_LABEL = 'fallback_master';
const CLIENT_LABEL = 'client';

/**
 * Выполняет fn в переданной транзакции (opts.db) либо в собственной.
 *
 * @param {{db?: import('pg').ClientBase}} opts Опции (необязательный клиент).
 * @param {(db: import('pg').ClientBase) => Promise<*>} fn Тело операции.
 * @returns {Promise<*>} Результат fn.
 */
function withDb(opts, fn) {
  if (opts && opts.db) return fn(opts.db);
  return withTransaction(fn);
}

/**
 * Материализует/перематериализует ступени каскада для слота по конфигурации
 * мастера (§8.1, §8.2). Ранее запланированные активные ступени слота
 * аннулируются (cancelled), затем создаются новые — поэтому повторный вызов
 * идемпотентен по итоговому состоянию.
 *
 * Тайминги: первая клиентская ступень — starts_at − offset; каждая следующая —
 * max(starts_at − offset, время_предыдущей + gap_предыдущей) (эскалация «нет
 * ответа через gap»). Fallback мастеру — статически starts_at − fallback_offset.
 *
 * @param {string} slotId Идентификатор слота.
 * @param {{db?: import('pg').ClientBase}} [opts] Опции (клиент транзакции).
 * @returns {Promise<Array<object>>} Созданные ступени (для слота).
 */
export async function scheduleForSlot(slotId, opts = {}) {
  return withDb(opts, async (db) => {
    const { rows } = await db.query(
      'SELECT id, master_id, starts_at, status FROM core.slot WHERE id = $1 FOR UPDATE',
      [slotId],
    );
    const slot = rows[0];
    if (!slot) return [];

    // Сначала гасим прежние активные ступени (перепланирование/повторный вызов).
    await notificationModel.transitionActiveBySlot(db, slotId, 'cancelled');

    // Для неактивного слота (отменён/завершён) ступени не планируем.
    if (!ACTIVE_SLOT_STATUSES.has(slot.status)) return [];

    const steps = await cascadeSettingsModel.listEnabledSteps(slot.master_id, db);
    const settings = await cascadeSettingsModel.getSettings(slot.master_id, db);
    const startsMs = slot.starts_at.getTime();

    const created = [];
    let prevSendMs = null;
    let prevGapMin = null;
    for (const step of steps) {
      const baseMs = startsMs - step.offset_minutes * MS_PER_MINUTE;
      let sendMs = baseMs;
      if (prevSendMs !== null && prevGapMin !== null) {
        sendMs = Math.max(baseMs, prevSendMs + prevGapMin * MS_PER_MINUTE);
      }
      created.push(
        await notificationModel.insertStep(db, {
          slotId,
          channel: step.channel,
          scheduledAt: new Date(sendMs),
          offsetLabel: CLIENT_LABEL,
        }),
      );
      prevSendMs = sendMs;
      prevGapMin = step.gap_minutes; // null → следующая ступень без эскалации по gap
    }

    if (settings && settings.fallback_enabled) {
      const fallbackMs = startsMs - settings.fallback_offset_minutes * MS_PER_MINUTE;
      created.push(
        await notificationModel.insertStep(db, {
          slotId,
          channel: settings.fallback_channel,
          scheduledAt: new Date(fallbackMs),
          offsetLabel: FALLBACK_LABEL,
        }),
      );
    }
    return created;
  });
}

/**
 * Отменяет ещё не отправленные ступени слота (отмена/перенос слота, §6.3).
 *
 * @param {string} slotId Идентификатор слота.
 * @param {{db?: import('pg').ClientBase}} [opts] Опции (клиент транзакции).
 * @returns {Promise<number>} Число аннулированных ступеней.
 */
export async function cancelForSlot(slotId, opts = {}) {
  return withDb(opts, (db) => notificationModel.transitionActiveBySlot(db, slotId, 'cancelled'));
}

/**
 * Фиксирует ответ клиента (Подтвердить/Отменить) и останавливает каскад (§5.3,
 * §8.2): обновляет слот (confirmed→статус confirmed; cancelled→cancelled), и
 * переводит все ещё не отправленные ступени в skipped. Вызывается обработчиками
 * Telegram/Email (yut/iid). First-answer-wins: первый ответ фиксируется, любой
 * последующий (повторный/гоночный callback, второй клик) не перезаписывает уже
 * зафиксированное решение — возвращает слот без изменений.
 *
 * @param {string} slotId Идентификатор слота.
 * @param {object} response Ответ клиента.
 * @param {'confirmed'|'cancelled'} response.response Тип ответа.
 * @param {'telegram'|'email'|null} [response.channel] Канал ответа.
 * @param {{db?: import('pg').ClientBase, now?: Date}} [opts] Опции.
 * @returns {Promise<object|null>} Слот (обновлённый либо уже зафиксированный),
 *   либо null, если не найден.
 */
export async function recordClientResponse(slotId, { response, channel = null }, opts = {}) {
  const now = opts.now ?? new Date();
  return withDb(opts, async (db) => {
    const { rows } = await db.query(
      'SELECT * FROM core.slot WHERE id = $1 FOR UPDATE',
      [slotId],
    );
    const slot = rows[0];
    if (!slot) return null;

    // First-answer-wins (одноразовость ответа клиента, §5.3 — тот же инвариант,
    // что и в публичных роутах /r/*): если ответ уже зафиксирован, решение НЕ
    // перезаписываем и возвращаем слот как есть. Это закрывает путь Telegram-
    // бота, где нет внешнего guard: повторный/гоночный callback либо второй клик
    // по другой кнопке того же сообщения иначе перевёл бы уже подтверждённый
    // (confirmed) слот в cancelled. Атомарность — за счёт удержания строки слота
    // FOR UPDATE: конкурентный ответ сериализуется и увидит уже не 'none'.
    if (slot.client_response !== 'none') return slot;

    // Новый статус слота: подтверждение поднимает scheduled→confirmed; отмена
    // переводит в cancelled (освобождая время). Завершённые слоты не трогаем.
    let nextStatus = slot.status;
    if (response === 'confirmed' && slot.status === 'scheduled') nextStatus = 'confirmed';
    else if (response === 'cancelled' && ACTIVE_SLOT_STATUSES.has(slot.status)) {
      nextStatus = 'cancelled';
    }

    const { rows: updated } = await db.query(
      `UPDATE core.slot
          SET status = $2,
              client_response = $3,
              client_responded_at = $4,
              responded_via = $5
        WHERE id = $1
        RETURNING *`,
      [slotId, nextStatus, response, now, channel],
    );

    // Останавливаем каскад: оставшиеся ступени (вкл. fallback) → skipped.
    await notificationModel.transitionActiveBySlot(db, slotId, 'skipped');
    return updated[0];
  });
}

/**
 * Атомарно захватывает созревшие ступени (pending→processing) в собственной
 * транзакции. После коммита захваченные ступени эксклюзивно принадлежат
 * вызвавшему тику.
 *
 * @param {object} [params] Параметры.
 * @param {Date} [params.now] Текущий момент (UTC).
 * @param {number} [params.limit] Размер батча.
 * @param {{db?: import('pg').ClientBase}} [opts] Опции (клиент транзакции).
 * @returns {Promise<Array<string>>} Идентификаторы захваченных ступеней.
 */
export async function captureDueNotifications({ now = new Date(), limit = config.cascade.batchSize } = {}, opts = {}) {
  return withDb(opts, (db) => notificationModel.captureDue(db, now, limit, config.cascade.leaseSeconds));
}

/**
 * Резолвит канал и получателя ступени по её контексту. Канал берётся из самой
 * ступени (ctx.channel — материализован при планировании), не из текущих
 * настроек: смена настроек мастера после планирования не «уводит» уже
 * запланированный fallback в другой канал. Получатель fallback — мастер,
 * клиентской ступени — клиент.
 *
 * @param {object} ctx Контекст ступени (notificationModel.lockContext).
 * @returns {{channelName: string, recipient: string|null, isFallback: boolean}}
 *   Канал, получатель (или null, если недоступен) и признак fallback.
 */
function resolveRecipient(ctx) {
  const channelName = ctx.channel;
  const isFallback = ctx.offset_label === FALLBACK_LABEL;
  let recipient = null;
  if (isFallback) {
    recipient = channelName === 'telegram' ? ctx.master_chat_id : ctx.master_email;
  } else if (channelName === 'telegram') {
    recipient = ctx.client_chat_id;
  } else if (channelName === 'email') {
    recipient = ctx.client_email;
  }
  return { channelName, recipient: recipient ?? null, isFallback };
}

/**
 * Отправляет одну захваченную ступень в рамках одной транзакции, удерживающей
 * блокировку слота на время отправки (lockContext, FOR UPDATE OF slot). Это
 * сериализует отправку с ответом клиента: пока идёт отправка, ответ
 * (recordClientResponse берёт SELECT slot FOR UPDATE) не может быть зафиксирован
 * — значит, на момент отправки клиент гарантированно не отвечал (§8.4).
 *
 * Повторно проверяет инвариант (статус processing, активный слот, нет ответа),
 * пишет строку лога с master_id и финализирует статус. Сбой отправки даёт
 * ретрай (по бюджету попыток) или терминальный failed; всё фиксируется в одной
 * транзакции, поэтому ступень не зависает.
 *
 * @param {string} id Идентификатор ступени.
 * @param {object} [params] Параметры.
 * @param {Date} [params.now] Текущий момент (UTC).
 * @param {import('../cascade/channels/registry.js').ChannelRegistry} [params.channels] Реестр каналов.
 * @returns {Promise<{outcome: string, reason?: string}>} Итог обработки.
 */
export async function dispatchNotification(id, { now = new Date(), channels = buildDefaultRegistry() } = {}) {
  return withTransaction(async (db) => {
    const ctx = await notificationModel.lockContext(db, id);
    if (!ctx) return { outcome: 'missing' };

    // Инвариант: обрабатываем только захваченную ступень.
    if (ctx.status !== 'processing') return { outcome: 'skipped', reason: 'not_processing' };

    // Слот стал неактивным (отменён/завершён) — ступень неактуальна.
    if (!ACTIVE_SLOT_STATUSES.has(ctx.slot_status)) {
      await notificationModel.casStatus(db, id, 'processing', 'skipped');
      return { outcome: 'skipped', reason: 'slot_inactive' };
    }

    // Клиент уже ответил — клиентские и fallback-ступени неактуальны.
    if (ctx.client_response !== 'none') {
      await notificationModel.casStatus(db, id, 'processing', 'skipped');
      return { outcome: 'skipped', reason: 'client_responded' };
    }

    const { channelName, recipient } = resolveRecipient(ctx);
    const channel = channels.get(channelName);

    /**
     * Пишет лог попытки и переводит ступень в финальный статус (в той же tx).
     *
     * @param {object} entry Поля лога (status/error/providerMessageId/payload).
     * @param {() => Promise<*>} finalize Перевод статуса ступени.
     * @returns {Promise<void>}
     */
    const logAndFinalize = async (entry, finalize) => {
      await messageLogModel.insert(db, {
        masterId: ctx.master_id,
        notificationId: ctx.id,
        slotId: ctx.slot_id,
        channel: channelName,
        recipient: recipient ?? '[unavailable]',
        status: entry.status,
        providerMessageId: entry.providerMessageId ?? null,
        error: entry.error ?? null,
        payload: entry.payload ?? null,
      });
      await finalize();
    };

    // Канал без драйвера/получателя — ступень пропускается с причиной (§8.5).
    if (!channel || !channel.canDeliver(recipient)) {
      const reason = !channel ? 'channel_unavailable' : 'recipient_unavailable';
      await logAndFinalize({ status: 'failed', error: reason }, () =>
        notificationModel.casStatus(db, id, 'processing', 'skipped'),
      );
      return { outcome: 'skipped', reason };
    }

    const meta = { slotId: ctx.slot_id, notificationId: ctx.id, masterId: ctx.master_id };
    let message;
    try {
      message = ctx.offset_label === FALLBACK_LABEL
        ? buildMasterFallback({
            channel: channelName,
            recipient,
            clientName: ctx.client_name,
            procedureName: ctx.procedure_name,
            startsAt: ctx.starts_at,
            timeZone: ctx.master_timezone,
            meta,
          })
        : buildClientReminder({
            channel: channelName,
            recipient,
            procedureName: ctx.procedure_name,
            startsAt: ctx.starts_at,
            timeZone: ctx.master_timezone,
            meta,
          });
    } catch (err) {
      // Сборка сообщения не должна ронять тик: при некорректных данных (напр.
      // битая IANA-таймзона мастера) фиксируем терминальный failed и строку
      // лога — ретрай детерминированного сбоя бессмыслен, а «зависшая»
      // processing-ступень иначе будет перезахватываться по lease бесконечно.
      await logAndFinalize({ status: 'failed', error: `build_failed: ${err.message}` }, () =>
        notificationModel.casStatus(db, id, 'processing', 'failed'),
      );
      return { outcome: 'failed', reason: 'build_failed' };
    }

    let result;
    try {
      result = await channel.send(message, { db });
    } catch (err) {
      result = { status: 'failed', error: err.message };
    }

    if (result.status === 'sent') {
      await logAndFinalize(
        { status: 'sent', providerMessageId: result.providerMessageId, payload: message.payload },
        () => notificationModel.casStatus(db, id, 'processing', 'sent'),
      );
      return { outcome: 'sent' };
    }

    // Сбой отправки: ретрай по бюджету попыток либо терминальный failed.
    const permanent = result.permanent === true;
    const exhausted = ctx.attempts >= config.cascade.maxAttempts;
    const retryAt = new Date(now.getTime() + config.cascade.retryDelaySeconds * 1000);

    await logAndFinalize({ status: 'failed', error: result.error ?? 'send_failed', payload: message.payload }, () =>
      permanent || exhausted
        ? notificationModel.casStatus(db, id, 'processing', 'failed')
        : notificationModel.requeue(db, id, retryAt),
    );

    if (permanent || exhausted) return { outcome: 'failed', reason: result.error ?? 'send_failed' };
    return { outcome: 'retry', reason: result.error ?? 'send_failed' };
  });
}

/**
 * Один тик каскада: атомарно захватывает созревшие ступени и отправляет каждую.
 * Идемпотентен (повторный тик не найдёт уже захваченных) и безопасен при
 * параллельном/многоинстансовом запуске (захват через FOR UPDATE SKIP LOCKED).
 *
 * @param {object} [params] Параметры.
 * @param {Date} [params.now] Текущий момент (UTC).
 * @param {number} [params.limit] Размер батча.
 * @param {import('../cascade/channels/registry.js').ChannelRegistry} [params.channels] Реестр каналов.
 * @returns {Promise<{captured: number, outcomes: Array<object>}>} Итоги тика.
 */
export async function runTick({ now = new Date(), limit = config.cascade.batchSize, channels = buildDefaultRegistry() } = {}) {
  const ids = await captureDueNotifications({ now, limit });
  const outcomes = [];
  for (const id of ids) {
    try {
      outcomes.push({ id, ...(await dispatchNotification(id, { now, channels })) });
    } catch (err) {
      // Сбой обработки одной ступени не должен ронять весь тик.
      outcomes.push({ id, outcome: 'error', reason: err.message });
    }
  }
  return { captured: ids.length, outcomes };
}
