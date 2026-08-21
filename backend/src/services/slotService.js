/**
 * Сервис бронирования слотов: создание и перенос с защитой от double-booking
 * (§7). Защита трёхслойная — advisory-lock по мастеру (сериализация,
 * закрывает TOCTOU), SELECT пересечений (понятный 409 вместо ошибки БД),
 * EXCLUSION-ограничение slot_no_overlap (§5.4 — гарантия БД на случай гонки).
 *
 * Также содержит eraseClient — стирание клиента и его слотов (152-ФЗ).
 */

import { withTransaction } from '../db/pool.js';
import * as messageLogModel from '../models/messageLog.js';
import { scheduleForSlot } from './cascadeService.js';

/**
 * Активные статусы слота — единственные, из которых разрешён переход в
 * терминальный (cancelled/completed/no_show). Единый источник правды для
 * сервиса и роутера слотов.
 */
export const ACTIVE_STATUSES = ['scheduled', 'confirmed'];
const PG_EXCLUSION_VIOLATION = '23P01';

/**
 * Ошибка пересечения слотов — маппится в 409 slot_overlap.
 */
export class SlotOverlapError extends Error {
  /**
   * @param {string} [message] Сообщение ошибки.
   */
  constructor(message = 'Пересечение слотов') {
    super(message);
    this.name = 'SlotOverlapError';
  }
}

/**
 * Ошибка отсутствия связанной сущности — маппится в 404 с переданным кодом.
 */
export class SlotRefError extends Error {
  /**
   * @param {'client_not_found'|'procedure_not_found'|'slot_not_found'} code Код причины.
   */
  constructor(code) {
    super(code);
    this.name = 'SlotRefError';
    this.code = code;
  }
}

/**
 * Преобразует нарушение EXCLUDE-ограничения в доменную ошибку пересечения.
 *
 * @param {*} err Перехваченная ошибка.
 * @returns {never} Всегда выбрасывает ошибку.
 * @throws {SlotOverlapError} Если код ошибки — нарушение EXCLUDE.
 * @throws {*} Иначе пробрасывает исходную ошибку.
 */
function rethrowOverlap(err) {
  if (err && err.code === PG_EXCLUSION_VIOLATION) {
    throw new SlotOverlapError();
  }
  throw err;
}

/**
 * Создаёт слот мастера с проверкой пересечений в транзакции.
 *
 * @param {object} params Параметры создания.
 * @param {string} params.masterId Идентификатор мастера.
 * @param {string} params.clientId Идентификатор клиента.
 * @param {string|null} [params.procedureId] Идентификатор процедуры (опц.).
 * @param {Date} params.startsAt Начало (UTC).
 * @param {Date} params.endsAt Конец (UTC).
 * @returns {Promise<object>} Созданная строка слота.
 * @throws {SlotRefError} Если клиент/процедура не принадлежат мастеру.
 * @throws {SlotOverlapError} Если время пересекается с активным слотом.
 */
export async function createSlot({ masterId, clientId, procedureId = null, startsAt, endsAt }) {
  return withTransaction(async (db) => {
    // Слой 1: сериализация бронирований мастера — закрывает TOCTOU.
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1::text)::bigint)', [masterId]);

    const client = await db.query(
      'SELECT id FROM core.client WHERE id = $1 AND master_id = $2',
      [clientId, masterId],
    );
    if (client.rowCount === 0) throw new SlotRefError('client_not_found');

    if (procedureId) {
      const procedure = await db.query(
        'SELECT id FROM core.procedure WHERE id = $1 AND master_id = $2',
        [procedureId, masterId],
      );
      if (procedure.rowCount === 0) throw new SlotRefError('procedure_not_found');
    }

    // Слой 2: явная проверка пересечений активных слотов.
    const overlap = await db.query(
      `SELECT 1 FROM core.slot
        WHERE master_id = $1 AND status = ANY($2::core.slot_status[])
          AND tstzrange(starts_at, ends_at) && tstzrange($3, $4)
        LIMIT 1`,
      [masterId, ACTIVE_STATUSES, startsAt, endsAt],
    );
    if (overlap.rowCount > 0) throw new SlotOverlapError();

    // Слой 3: при гонке INSERT упадёт на EXCLUDE — переводим в 409.
    try {
      const { rows } = await db.query(
        `INSERT INTO core.slot (master_id, client_id, procedure_id, starts_at, ends_at)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [masterId, clientId, procedureId, startsAt, endsAt],
      );
      const slot = rows[0];
      // Планируем каскад в той же транзакции — слот и его ступени появляются
      // атомарно (тик не застанет слот без ступеней).
      await scheduleForSlot(slot.id, { db });
      return slot;
    } catch (err) {
      rethrowOverlap(err);
    }
  });
}

/**
 * Переносит/изменяет слот мастера с ре-проверкой пересечений (своя строка
 * исключается). procedureId применяется только при procedureProvided
 * (позволяет явно сбросить процедуру в null).
 *
 * @param {object} params Параметры обновления.
 * @param {string} params.masterId Идентификатор мастера.
 * @param {string} params.slotId Идентификатор слота.
 * @param {string|null} [params.procedureId] Новая процедура (если provided).
 * @param {boolean} params.procedureProvided Передавалась ли процедура в запросе.
 * @param {Date} params.startsAt Новое начало (UTC).
 * @param {Date} params.endsAt Новый конец (UTC).
 * @returns {Promise<object>} Обновлённая строка слота.
 * @throws {SlotRefError} Если слот/процедура не принадлежат мастеру.
 * @throws {SlotOverlapError} Если новое время пересекается с активным слотом.
 */
export async function updateSlot({
  masterId,
  slotId,
  procedureId = null,
  procedureProvided,
  startsAt,
  endsAt,
}) {
  return withTransaction(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1::text)::bigint)', [masterId]);

    const current = await db.query(
      'SELECT * FROM core.slot WHERE id = $1 AND master_id = $2 FOR UPDATE',
      [slotId, masterId],
    );
    if (current.rowCount === 0) throw new SlotRefError('slot_not_found');

    if (procedureProvided && procedureId) {
      const procedure = await db.query(
        'SELECT id FROM core.procedure WHERE id = $1 AND master_id = $2',
        [procedureId, masterId],
      );
      if (procedure.rowCount === 0) throw new SlotRefError('procedure_not_found');
    }

    const overlap = await db.query(
      `SELECT 1 FROM core.slot
        WHERE master_id = $1 AND id <> $2 AND status = ANY($3::core.slot_status[])
          AND tstzrange(starts_at, ends_at) && tstzrange($4, $5)
        LIMIT 1`,
      [masterId, slotId, ACTIVE_STATUSES, startsAt, endsAt],
    );
    if (overlap.rowCount > 0) throw new SlotOverlapError();

    try {
      const { rows } = await db.query(
        `UPDATE core.slot
            SET starts_at = $3,
                ends_at = $4,
                procedure_id = CASE WHEN $5 THEN $6 ELSE procedure_id END
          WHERE id = $1 AND master_id = $2
          RETURNING *`,
        [slotId, masterId, startsAt, endsAt, procedureProvided, procedureId],
      );
      const slot = rows[0];
      // Перепланируем каскад в той же транзакции (слот уже заблокирован FOR
      // UPDATE): старые активные ступени аннулируются и создаются новые под
      // новое время атомарно — тик не отправит устаревшую ступень (§6.3).
      await scheduleForSlot(slot.id, { db });
      return slot;
    } catch (err) {
      rethrowOverlap(err);
    }
  });
}

/**
 * Полное стирание клиента и его слотов в FK-корректном порядке (152-ФЗ, §12).
 *
 * Порядок (FK-корректный): сначала удаляем слоты клиента, затем обезличиваем
 * строки лога по их сохранённым slot_id (стираем получателя/payload, сохраняя
 * факт отправки для отчётности — §12), и наконец удаляем самого клиента. Слоты
 * удаляются до клиента, т.к. slot.client_id — ON DELETE RESTRICT; notification
 * снимается каскадом по slot_id. slot_id фиксируем ДО удаления слотов, чтобы
 * обезличить лог по уже удалённым слотам. Изоляция строго по master_id.
 *
 * Заделы для других задач (не существуют в схеме на этой стадии):
 * consent — hqs; slot_action_token — iid; telegram_link_token — yut.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {string} clientId Идентификатор клиента.
 * @returns {Promise<boolean>} true — клиент удалён, false — не найден.
 */
export async function eraseClient(masterId, clientId) {
  return withTransaction(async (db) => {
    const found = await db.query(
      'SELECT id FROM core.client WHERE id = $1 AND master_id = $2 FOR UPDATE',
      [clientId, masterId],
    );
    if (found.rowCount === 0) return false;

    const slots = await db.query(
      'SELECT id FROM core.slot WHERE client_id = $1 AND master_id = $2',
      [clientId, masterId],
    );
    const slotIds = slots.rows.map((r) => r.id);

    // Удаляем слоты ПЕРЕД обезличиванием лога (152-ФЗ §12). DELETE слота берёт
    // эксклюзивную блокировку строки, поэтому ждёт завершения конкурентной
    // отправки ступени (dispatch держит slot FOR UPDATE и в той же транзакции
    // пишет свою строку лога). После удаления слота новая отправка по нему
    // невозможна (dispatch не найдёт активный слот) — значит, к моменту
    // обезличивания все строки лога уже на месте, ни одна не «проскочит» мимо.
    await db.query('DELETE FROM core.slot WHERE client_id = $1 AND master_id = $2', [
      clientId,
      masterId,
    ]);
    // Обезличиваем лог по slot_id: ступени удалены каскадом (notification_id в
    // логе стал NULL), поэтому опираемся на сохранённый slot_id.
    await messageLogModel.anonymizeBySlots(db, masterId, slotIds);

    await db.query('DELETE FROM core.client WHERE id = $1 AND master_id = $2', [
      clientId,
      masterId,
    ]);
    return true;
  });
}
