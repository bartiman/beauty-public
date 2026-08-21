/**
 * Контрактные тесты движка каскада (TDD): планирование таймингов, эскалация
 * «нет ответа → следующий канал», fallback мастеру, остановка при ответе
 * клиента, идемпотентность тика, анти-гонки параллельного тика, изоляция по
 * master_id в логе, обезличивание message_log при стирании клиента (152-ФЗ).
 * Работают на отдельной БД ne_zabyl_test.
 */

import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import { setupTestDatabase, truncateAll } from './helpers/db.js';
import { call } from './helpers/http.js';
import { registerMaster, createClient, slotPayload } from './helpers/cabinet.js';

let app;
let pool;
let cascade;
let buildDefaultRegistry;

before(async () => {
  await setupTestDatabase();
  ({ pool } = await import('../src/db/pool.js'));
  cascade = await import('../src/services/cascadeService.js');
  ({ buildDefaultRegistry } = await import('../src/cascade/channels/registry.js'));
  const { createApp } = await import('../src/app.js');
  app = createApp();
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll();
});

const MS_PER_MINUTE = 60000;

/**
 * Фейковый канал: фиксирует отправленные сообщения, поведение настраивается.
 *
 * @param {(msg: object) => object} [behavior] Функция, возвращающая DeliveryResult.
 * @returns {{sent: Array<object>, canDeliver: Function, send: Function}} Канал.
 */
function fakeChannel(behavior) {
  return {
    sent: [],
    canDeliver(recipient) {
      return typeof recipient === 'string' && recipient.trim().length > 0;
    },
    async send(msg) {
      this.sent.push(msg);
      return behavior ? behavior(msg) : { status: 'sent', providerMessageId: 'fake' };
    },
  };
}

/**
 * Реестр каналов из карты {имя: канал}.
 *
 * @param {Record<string, object>} map Карта каналов.
 * @returns {{get: (name: string) => object}} Реестр.
 */
function registry(map) {
  return { get: (name) => map[name] };
}

/**
 * Готовит мастера, клиента (с email и telegram_chat_id) и слот в будущем.
 * Возвращает контекст с идентификаторами и ступенями каскада.
 *
 * @param {object} [opts] Параметры.
 * @param {string} [opts.startsAt] Настенное время начала визита.
 * @returns {Promise<object>} Контекст теста.
 */
async function setupSlot({ startsAt = '2026-09-01T12:00' } = {}) {
  const { cookie, master } = await registerMaster(app);
  const client = await createClient(app, cookie, { email: 'client@example.com' });
  // telegram_chat_id выставляется флоу привязки (yut); в тесте — напрямую.
  await pool.query('UPDATE core.client SET telegram_chat_id = $2 WHERE id = $1', [
    client.id,
    `tg-${client.id}`,
  ]);

  const res = await call(app, 'post', '/api/slots')
    .set('Cookie', cookie)
    .send(slotPayload({ client_id: client.id, starts_at: startsAt }));
  assert.equal(res.status, 201, `создание слота: ${JSON.stringify(res.body)}`);
  const slot = res.body.slot;

  const { rows: notifications } = await pool.query(
    'SELECT * FROM core.notification WHERE slot_id = $1 ORDER BY scheduled_at, created_at',
    [slot.id],
  );
  return { cookie, master, client, slot, notifications };
}

/**
 * Возвращает строки лога слота из БД.
 *
 * @param {string} slotId Идентификатор слота.
 * @returns {Promise<Array<object>>} Строки message_log.
 */
async function logsForSlot(slotId) {
  const { rows } = await pool.query(
    'SELECT * FROM logs.message_log WHERE slot_id = $1 ORDER BY created_at, id',
    [slotId],
  );
  return rows;
}

/**
 * Возвращает ступень по offset_label.
 *
 * @param {Array<object>} notifications Ступени.
 * @param {string} label Ярлык (client|fallback_master).
 * @param {string} [channel] Канал (если несколько client-ступеней).
 * @returns {object|undefined} Ступень.
 */
function pick(notifications, label, channel) {
  return notifications.find(
    (n) => n.offset_label === label && (channel === undefined || n.channel === channel),
  );
}

describe('Планировщик каскада — тайминги', () => {
  test('создание слота материализует ступени по дефолтам мастера', async () => {
    const { slot, notifications } = await setupSlot();
    const startsMs = new Date(slot.starts_at).getTime();

    assert.equal(notifications.length, 3, 'tg + email + fallback');

    const tg = pick(notifications, 'client', 'telegram');
    const email = pick(notifications, 'client', 'email');
    const fb = pick(notifications, 'fallback_master');

    assert.equal(new Date(tg.scheduled_at).getTime(), startsMs - 1440 * MS_PER_MINUTE, 'tg за 24ч');
    assert.equal(new Date(email.scheduled_at).getTime(), startsMs - 1200 * MS_PER_MINUTE, 'email за 20ч');
    assert.equal(new Date(fb.scheduled_at).getTime(), startsMs - 120 * MS_PER_MINUTE, 'fallback за 2ч');
    assert.equal(fb.channel, 'email', 'fallback дефолтным каналом email');
    assert.equal(tg.status, 'pending');
  });

  test('перенос слота перепланирует каскад: старые cancelled, новые pending', async () => {
    const { cookie, slot } = await setupSlot({ startsAt: '2026-09-01T12:00' });

    const res = await call(app, 'patch', `/api/slots/${slot.id}`)
      .set('Cookie', cookie)
      .send({ starts_at: '2026-09-05T15:00' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const newStartMs = new Date(res.body.slot.starts_at).getTime();

    const { rows } = await pool.query(
      'SELECT status, channel, offset_label, scheduled_at FROM core.notification WHERE slot_id = $1',
      [slot.id],
    );
    const cancelled = rows.filter((r) => r.status === 'cancelled');
    const pending = rows.filter((r) => r.status === 'pending');
    assert.equal(cancelled.length, 3, 'старые ступени аннулированы');
    assert.equal(pending.length, 3, 'созданы новые ступени');

    const tgNew = pending.find((r) => r.channel === 'telegram' && r.offset_label === 'client');
    assert.equal(new Date(tgNew.scheduled_at).getTime(), newStartMs - 1440 * MS_PER_MINUTE, 'новое время tg');
  });

  test('эскалация: следующая ступень не раньше предыдущая + gap', async () => {
    const { cookie } = await registerMaster(app);
    // gap первой ступени доминирует над статическим offset второй.
    const put = await call(app, 'put', '/api/cascade')
      .set('Cookie', cookie)
      .send({
        fallback_enabled: false,
        fallback_offset_minutes: 60,
        fallback_channel: 'email',
        steps: [
          { channel: 'telegram', position: 1, enabled: true, offset_minutes: 1440, gap_minutes: 1440 },
          { channel: 'email', position: 2, enabled: true, offset_minutes: 1200, gap_minutes: 240 },
        ],
      });
    assert.equal(put.status, 200, JSON.stringify(put.body));

    const client = await createClient(app, cookie, { email: 'c@example.com' });
    const res = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-09-01T12:00' }));
    assert.equal(res.status, 201);
    const startsMs = new Date(res.body.slot.starts_at).getTime();

    const { rows } = await pool.query(
      'SELECT * FROM core.notification WHERE slot_id = $1 ORDER BY scheduled_at',
      [res.body.slot.id],
    );
    const tg = rows.find((n) => n.channel === 'telegram');
    const email = rows.find((n) => n.channel === 'email');
    assert.equal(new Date(tg.scheduled_at).getTime(), startsMs - 1440 * MS_PER_MINUTE);
    // max(starts-1200, (starts-1440)+1440) = starts: эскалация по gap доминирует.
    assert.equal(new Date(email.scheduled_at).getTime(), startsMs, 'email эскалирован по gap');
  });
});

describe('Отправка и прогресс каскада', () => {
  test('нет ответа → следующий канал → fallback мастеру', async () => {
    const { master, slot, notifications } = await setupSlot();
    const tg = fakeChannel();
    const email = fakeChannel();
    const reg = registry({ telegram: tg, email });

    const tgStep = pick(notifications, 'client', 'telegram');
    const emailStep = pick(notifications, 'client', 'email');
    const fbStep = pick(notifications, 'fallback_master');

    // Тик в момент первой ступени: уходит только Telegram.
    await cascade.runTick({ now: new Date(tgStep.scheduled_at), channels: reg });
    assert.equal(tg.sent.length, 1, 'tg отправлен');
    assert.equal(email.sent.length, 0, 'email ещё не время');

    // Клиент не ответил → в момент email-ступени уходит email.
    await cascade.runTick({ now: new Date(emailStep.scheduled_at), channels: reg });
    assert.equal(email.sent.length, 1, 'email отправлен (нет ответа)');

    // Всё ещё нет ответа → fallback мастеру (на email мастера).
    await cascade.runTick({ now: new Date(fbStep.scheduled_at), channels: reg });
    assert.equal(email.sent.length, 2, 'fallback ушёл каналом email');
    const fbMsg = email.sent[1];
    assert.equal(fbMsg.recipient, master.email, 'fallback получатель — email мастера');
    assert.match(fbMsg.body, /не подтвердил/i);

    // Все ступени отправлены, в логе три записи с master_id мастера.
    const logRows = await logsForSlot(slot.id);
    assert.equal(logRows.length, 3);
    assert.ok(logRows.every((r) => r.master_id === master.id), 'master_id во всех строках');
    assert.ok(logRows.every((r) => r.status === 'sent'));
  });

  test('сбой сборки сообщения (битая TZ мастера) не роняет тик; ступень -> failed', async () => {
    const { master, slot, notifications } = await setupSlot();
    const tgStep = pick(notifications, 'client', 'telegram');

    // Симулируем повреждение данных: невалидная IANA-таймзона у мастера (на
    // входе отсекается валидацией регистрации, поэтому пишем напрямую в БД).
    await pool.query('UPDATE core.master SET timezone = $2 WHERE id = $1', [
      master.id,
      'Mars/Phobos',
    ]);

    const tg = fakeChannel();
    const reg = registry({ telegram: tg, email: fakeChannel() });

    // Тик не должен бросать, несмотря на сбой сборки сообщения.
    await cascade.runTick({ now: new Date(tgStep.scheduled_at), channels: reg });

    // Сообщение не собрано → канал доставки не вызывался.
    assert.equal(tg.sent.length, 0, 'канал не вызывается при сбое сборки');

    // Ступень финализирована терминально (failed), в логе строка о сбое сборки.
    const { rows } = await pool.query(
      'SELECT status FROM core.notification WHERE id = $1',
      [tgStep.id],
    );
    assert.equal(rows[0].status, 'failed', 'ступень переведена в failed');

    const logRows = await logsForSlot(slot.id);
    assert.equal(logRows.length, 1, 'одна строка лога о сбое');
    assert.equal(logRows[0].status, 'failed');
    assert.match(logRows[0].error, /build_failed/);
  });

  test('подтверждение клиента останавливает каскад', async () => {
    const { slot, notifications } = await setupSlot();
    const tg = fakeChannel();
    const email = fakeChannel();
    const reg = registry({ telegram: tg, email });
    const tgStep = pick(notifications, 'client', 'telegram');
    const emailStep = pick(notifications, 'client', 'email');

    await cascade.runTick({ now: new Date(tgStep.scheduled_at), channels: reg });
    assert.equal(tg.sent.length, 1);

    const updated = await cascade.recordClientResponse(slot.id, { response: 'confirmed', channel: 'telegram' });
    assert.equal(updated.status, 'confirmed', 'слот переходит в confirmed');
    assert.equal(updated.client_response, 'confirmed');

    // Оставшиеся ступени пропущены.
    const { rows } = await pool.query(
      "SELECT status FROM core.notification WHERE slot_id = $1 AND offset_label IN ('client','fallback_master') AND id <> $2",
      [slot.id, tgStep.id],
    );
    assert.ok(rows.every((r) => r.status === 'skipped'), 'остальные ступени skipped');

    // Дальнейшие тики ничего не шлют.
    await cascade.runTick({ now: new Date(emailStep.scheduled_at), channels: reg });
    assert.equal(email.sent.length, 0, 'после подтверждения email не уходит');
  });

  test('отмена клиента останавливает каскад и отменяет слот', async () => {
    const { slot, notifications } = await setupSlot();
    const tgStep = pick(notifications, 'client', 'telegram');

    const updated = await cascade.recordClientResponse(slot.id, { response: 'cancelled', channel: 'email' });
    assert.equal(updated.status, 'cancelled');

    await cascade.runTick({ now: new Date(tgStep.scheduled_at), channels: registry({ telegram: fakeChannel(), email: fakeChannel() }) });
    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM core.notification WHERE slot_id = $1 AND status = 'sent'",
      [slot.id],
    );
    assert.equal(rows[0].n, 0, 'после отмены ничего не отправлено');
  });
});

describe('First-answer-wins (одноразовость ответа клиента)', () => {
  test('повторный ответ не перезаписывает зафиксированный: confirmed нельзя отменить', async () => {
    const { slot } = await setupSlot();

    const first = await cascade.recordClientResponse(slot.id, { response: 'confirmed', channel: 'telegram' });
    assert.equal(first.status, 'confirmed');
    assert.equal(first.client_response, 'confirmed');

    // Повторный/гоночный callback другим действием не должен отменить подтверждённый слот.
    const second = await cascade.recordClientResponse(slot.id, { response: 'cancelled', channel: 'email' });
    assert.equal(second.status, 'confirmed', 'слот остаётся confirmed');
    assert.equal(second.client_response, 'confirmed', 'ответ не перезаписан');

    const { rows } = await pool.query(
      'SELECT status, client_response, responded_via FROM core.slot WHERE id = $1',
      [slot.id],
    );
    assert.equal(rows[0].status, 'confirmed');
    assert.equal(rows[0].client_response, 'confirmed');
    assert.equal(rows[0].responded_via, 'telegram', 'канал первого ответа сохранён');
  });

  test('повторный тот же ответ идемпотентен (отмена не плодит эффектов)', async () => {
    const { slot } = await setupSlot();

    await cascade.recordClientResponse(slot.id, { response: 'cancelled', channel: 'telegram' });
    const repeat = await cascade.recordClientResponse(slot.id, { response: 'cancelled', channel: 'telegram' });
    assert.equal(repeat.status, 'cancelled');
    assert.equal(repeat.client_response, 'cancelled');
  });
});

describe('Деградация канала без драйвера (без фиктивного sent)', () => {
  test('telegram без валидного токена: ступень и лог = failed, не sent', async () => {
    const { slot, notifications } = await setupSlot();
    const tgStep = pick(notifications, 'client', 'telegram');
    // Дефолтный реестр с пустым токеном: telegram деградирует в UnavailableChannel.
    const reg = buildDefaultRegistry({ telegramToken: '' });

    const res = await cascade.runTick({ now: new Date(tgStep.scheduled_at), channels: reg });
    const tgOutcome = res.outcomes.find((o) => o.id === tgStep.id);
    assert.ok(tgOutcome, 'telegram-ступень обработана тиком');
    assert.notEqual(tgOutcome.outcome, 'sent', 'деградация не считается доставкой');

    const { rows: stepRows } = await pool.query('SELECT status FROM core.notification WHERE id = $1', [tgStep.id]);
    assert.notEqual(stepRows[0].status, 'sent', 'ступень не помечена sent');

    const logs = await logsForSlot(slot.id);
    const tgLog = logs.find((l) => l.channel === 'telegram');
    assert.ok(tgLog, 'строка лога telegram записана');
    assert.notEqual(tgLog.status, 'sent', 'лог не считает фиктивную доставку sent');
    assert.equal(tgLog.status, 'failed', 'деградация фиксируется как failed');
  });
});

describe('Идемпотентность и анти-гонки', () => {
  test('повторный тик не дублирует отправку', async () => {
    const { slot, notifications } = await setupSlot();
    const tg = fakeChannel();
    const reg = registry({ telegram: tg, email: fakeChannel() });
    const tgStep = pick(notifications, 'client', 'telegram');
    const now = new Date(tgStep.scheduled_at);

    await cascade.runTick({ now, channels: reg });
    await cascade.runTick({ now, channels: reg });

    assert.equal(tg.sent.length, 1, 'отправка ровно одна');
    const logRows = await logsForSlot(slot.id);
    assert.equal(logRows.filter((r) => r.channel === 'telegram').length, 1, 'одна строка лога');
  });

  test('параллельные тики не обрабатывают одну ступень дважды', async () => {
    const { slot, notifications } = await setupSlot();
    const tg = fakeChannel();
    const reg = registry({ telegram: tg, email: fakeChannel() });
    const tgStep = pick(notifications, 'client', 'telegram');
    const now = new Date(tgStep.scheduled_at);

    await Promise.all([
      cascade.runTick({ now, channels: reg }),
      cascade.runTick({ now, channels: reg }),
    ]);

    assert.equal(tg.sent.length, 1, 'параллельные тики — одна отправка');
    const logRows = await logsForSlot(slot.id);
    assert.equal(logRows.filter((r) => r.channel === 'telegram').length, 1);
  });
});

describe('Восстановление зависших ступеней (lease)', () => {
  test('зависшая processing-ступень старше lease возвращается в обработку', async () => {
    const { slot, notifications } = await setupSlot();
    const tg = fakeChannel();
    const reg = registry({ telegram: tg, email: fakeChannel() });
    const tgStep = pick(notifications, 'client', 'telegram');

    // Симулируем падение воркера: ступень зависла в processing давно (> lease).
    // Триггер updated_at в норме держит «время последнего захвата»; отключаем
    // его только чтобы подделать давность без ожидания реального времени.
    await pool.query('ALTER TABLE core.notification DISABLE TRIGGER notification_set_updated_at');
    await pool.query(
      "UPDATE core.notification SET status = 'processing', updated_at = now() - interval '10 minutes' WHERE id = $1",
      [tgStep.id],
    );
    await pool.query('ALTER TABLE core.notification ENABLE TRIGGER notification_set_updated_at');

    await cascade.runTick({ now: new Date(), channels: reg });

    assert.equal(tg.sent.length, 1, 'зависшая ступень переотправлена');
    const { rows } = await pool.query('SELECT status FROM core.notification WHERE id = $1', [tgStep.id]);
    assert.equal(rows[0].status, 'sent');
    const logRows = await logsForSlot(slot.id);
    assert.equal(logRows.length, 1);
  });

  test('свежая processing-ступень (в пределах lease) не перехватывается', async () => {
    const { notifications } = await setupSlot();
    const tg = fakeChannel();
    const reg = registry({ telegram: tg, email: fakeChannel() });
    const tgStep = pick(notifications, 'client', 'telegram');

    // Активная отправка: processing с недавним updated_at — реклейм не должен брать.
    await pool.query(
      "UPDATE core.notification SET status = 'processing', updated_at = now() WHERE id = $1",
      [tgStep.id],
    );

    await cascade.runTick({ now: new Date(), channels: reg });
    assert.equal(tg.sent.length, 0, 'свежая processing не перехвачена');
  });
});

describe('Ретраи и сбои канала', () => {
  test('транзиентный сбой ретраится, затем терминальный failed', async () => {
    const { slot, notifications } = await setupSlot();
    const failing = fakeChannel(() => ({ status: 'failed', error: 'timeout' }));
    const reg = registry({ telegram: failing, email: fakeChannel() });
    const tgStep = pick(notifications, 'client', 'telegram');

    // Бюджет попыток (CASCADE_MAX_ATTEMPTS дефолт 3): тикаем, продвигая время.
    for (let i = 0; i < 4; i += 1) {
      const now = new Date(new Date(tgStep.scheduled_at).getTime() + i * 5 * MS_PER_MINUTE);
      await cascade.runTick({ now, channels: reg });
    }

    const { rows } = await pool.query('SELECT status, attempts FROM core.notification WHERE id = $1', [tgStep.id]);
    assert.equal(rows[0].status, 'failed', 'после исчерпания попыток — failed');
    assert.ok(rows[0].attempts >= 3, 'попытки учтены');
    const logRows = await logsForSlot(slot.id);
    assert.ok(logRows.filter((r) => r.status === 'failed').length >= 3, 'каждая попытка залогирована');
  });

  test('нет получателя у канала → ступень skipped с причиной в логе', async () => {
    const { cookie, master } = await registerMaster(app);
    // Клиент без email и без telegram_chat_id.
    const client = await createClient(app, cookie);
    const res = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-09-01T12:00' }));
    assert.equal(res.status, 201);
    const slot = res.body.slot;

    const { rows: notifs } = await pool.query(
      "SELECT * FROM core.notification WHERE slot_id = $1 AND channel = 'telegram'",
      [slot.id],
    );
    const tgStep = notifs[0];
    await cascade.runTick({
      now: new Date(tgStep.scheduled_at),
      channels: registry({ telegram: fakeChannel(), email: fakeChannel() }),
    });

    const { rows } = await pool.query('SELECT status FROM core.notification WHERE id = $1', [tgStep.id]);
    assert.equal(rows[0].status, 'skipped', 'без получателя ступень skipped');
    const logRows = await logsForSlot(slot.id);
    const tgLog = logRows.find((r) => r.channel === 'telegram');
    assert.equal(tgLog.status, 'failed');
    assert.equal(tgLog.error, 'recipient_unavailable');
    assert.equal(tgLog.master_id, master.id);
  });
});

describe('Изоляция master_id', () => {
  test('лог каждого мастера изолирован', async () => {
    const a = await setupSlot();
    const b = await setupSlot();
    const reg = registry({ telegram: fakeChannel(), email: fakeChannel() });

    const aStep = pick(a.notifications, 'client', 'telegram');
    const bStep = pick(b.notifications, 'client', 'telegram');
    await cascade.runTick({ now: new Date(aStep.scheduled_at), channels: reg });
    await cascade.runTick({ now: new Date(bStep.scheduled_at), channels: reg });

    const { rows: aLogs } = await pool.query('SELECT * FROM logs.message_log WHERE master_id = $1', [a.master.id]);
    const { rows: bLogs } = await pool.query('SELECT * FROM logs.message_log WHERE master_id = $1', [b.master.id]);
    assert.ok(aLogs.length > 0 && bLogs.length > 0);
    assert.ok(aLogs.every((r) => r.slot_id === a.slot.id), 'лог A только по слоту A');
    assert.ok(bLogs.every((r) => r.slot_id === b.slot.id), 'лог B только по слоту B');
  });

  test('PUT /api/cascade не принимает master_id из тела, изоляция по сессии', async () => {
    const a = await registerMaster(app);
    const b = await registerMaster(app);

    const put = await call(app, 'put', '/api/cascade')
      .set('Cookie', a.cookie)
      .send({
        master_id: b.master.id, // должен игнорироваться
        fallback_enabled: true,
        fallback_offset_minutes: 90,
        fallback_channel: 'email',
        steps: [{ channel: 'telegram', position: 1, enabled: true, offset_minutes: 1440, gap_minutes: 240 }],
      });
    assert.equal(put.status, 200, JSON.stringify(put.body));

    // У мастера B конфигурация осталась дефолтной (две ступени).
    const bGet = await call(app, 'get', '/api/cascade').set('Cookie', b.cookie);
    assert.equal(bGet.body.steps.length, 2, 'конфиг B не затронут');
    // У мастера A применилась его правка (одна ступень, fallback 90).
    const aGet = await call(app, 'get', '/api/cascade').set('Cookie', a.cookie);
    assert.equal(aGet.body.steps.length, 1);
    assert.equal(aGet.body.settings.fallback_offset_minutes, 90);
  });
});

describe('152-ФЗ: стирание клиента обезличивает message_log', () => {
  test('после DELETE клиента строки лога обезличены, факт отправки сохранён', async () => {
    const { cookie, client, slot, notifications } = await setupSlot();
    const reg = registry({ telegram: fakeChannel(), email: fakeChannel() });
    const tgStep = pick(notifications, 'client', 'telegram');
    await cascade.runTick({ now: new Date(tgStep.scheduled_at), channels: reg });

    const before = await logsForSlot(slot.id);
    assert.equal(before.length, 1);
    assert.notEqual(before[0].recipient, '[erased]');

    const del = await call(app, 'delete', `/api/clients/${client.id}`).set('Cookie', cookie);
    assert.equal(del.status, 200);

    const after = await logsForSlot(slot.id);
    assert.equal(after.length, 1, 'строка лога сохранена (факт отправки)');
    assert.equal(after[0].recipient, '[erased]', 'получатель обезличен');
    assert.equal(after[0].payload, null, 'payload стёрт');
    assert.equal(after[0].channel, 'telegram', 'канал/статус сохранены для отчётности');
  });
});

describe('Конфигурация каскада — валидация', () => {
  test('GET /api/cascade без сессии → 401', async () => {
    const res = await call(app, 'get', '/api/cascade');
    assert.equal(res.status, 401);
  });

  test('fallback позже клиентских ступеней — отклоняется', async () => {
    const { cookie } = await registerMaster(app);
    const res = await call(app, 'put', '/api/cascade')
      .set('Cookie', cookie)
      .send({
        fallback_enabled: true,
        fallback_offset_minutes: 1500, // больше offset ступени → раньше неё
        fallback_channel: 'email',
        steps: [{ channel: 'telegram', position: 1, enabled: true, offset_minutes: 1440, gap_minutes: 240 }],
      });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation_error');
  });

  test('нет включённых ступеней и fallback выключен — отклоняется', async () => {
    const { cookie } = await registerMaster(app);
    const res = await call(app, 'put', '/api/cascade')
      .set('Cookie', cookie)
      .send({
        fallback_enabled: false,
        fallback_offset_minutes: 60,
        fallback_channel: 'email',
        steps: [{ channel: 'telegram', position: 1, enabled: false, offset_minutes: 1440, gap_minutes: 240 }],
      });
    assert.equal(res.status, 400);
  });
});
