import { pool } from '../db/pool.js';

/**
 * Доступ к детальному логу отправок (logs.message_log) — отдельное хранилище
 * под журнал каждого шага каскада. Каждая запись привязана к master_id для
 * изоляции per-master и 152-ФЗ (стирание/обезличивание данных).
 */

/**
 * Пишет строку лога отправки.
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса (клиент/пул).
 * @param {object} row Поля записи лога.
 * @param {string} row.masterId Идентификатор мастера-владельца.
 * @param {string} row.notificationId Идентификатор ступени.
 * @param {string} row.slotId Идентификатор слота (денормализовано).
 * @param {string} row.channel Канал отправки.
 * @param {string} row.recipient Фактический получатель.
 * @param {string} row.status Статус (queued|sent|delivered|failed|bounced).
 * @param {string|null} [row.providerMessageId] Идентификатор у провайдера.
 * @param {string|null} [row.error] Текст ошибки.
 * @param {object|null} [row.payload] Снимок сообщения (минимизированный).
 * @returns {Promise<object>} Созданная строка лога.
 */
export async function insert(db, row) {
  const { rows } = await db.query(
    `INSERT INTO logs.message_log
       (master_id, notification_id, slot_id, channel, recipient, status,
        provider_message_id, error, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *`,
    [
      row.masterId,
      row.notificationId,
      row.slotId,
      row.channel,
      row.recipient,
      row.status,
      row.providerMessageId ?? null,
      row.error ?? null,
      row.payload ? JSON.stringify(row.payload) : null,
    ],
  );
  return rows[0];
}

/**
 * Возвращает записи лога по ступени напоминания.
 *
 * @param {string} notificationId Идентификатор ступени.
 * @returns {Promise<Array<object>>} Записи лога по ступени.
 */
export async function listByNotification(notificationId) {
  const { rows } = await pool.query(
    'SELECT * FROM logs.message_log WHERE notification_id = $1 ORDER BY created_at',
    [notificationId],
  );
  return rows;
}

/**
 * Возвращает записи лога мастера (изоляция per-master) с пагинацией.
 *
 * @param {string} masterId Идентификатор мастера.
 * @param {object} [opts] Параметры выборки.
 * @param {number} [opts.limit] Лимит строк (по умолчанию 100).
 * @param {number} [opts.offset] Смещение (по умолчанию 0).
 * @returns {Promise<Array<object>>} Записи лога мастера (новые сверху).
 */
export async function listByMaster(masterId, { limit = 100, offset = 0 } = {}) {
  const { rows } = await pool.query(
    `SELECT * FROM logs.message_log
      WHERE master_id = $1
      ORDER BY created_at DESC
      LIMIT $2 OFFSET $3`,
    [masterId, limit, offset],
  );
  return rows;
}

/**
 * Возвращает записи лога мастера с фильтрами периода/канала и пагинацией (§6.6).
 * Интервал по created_at полуоткрытый [fromUtc, toUtc); любой из фильтров
 * (from/to/channel) опционален — null отключает соответствующее условие.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {object} [opts] Параметры выборки.
 * @param {Date|null} [opts.fromUtc] Начало периода (UTC) или null.
 * @param {Date|null} [opts.toUtc] Конец периода (UTC, исключительно) или null.
 * @param {string|null} [opts.channel] Канал (core.channel) или null.
 * @param {number} [opts.limit] Лимит строк (по умолчанию 50).
 * @param {number} [opts.offset] Смещение (по умолчанию 0).
 * @returns {Promise<Array<object>>} Записи лога (новые сверху).
 */
export async function listByMasterFiltered(
  masterId,
  { fromUtc = null, toUtc = null, channel = null, limit = 50, offset = 0 } = {},
) {
  const { rows } = await pool.query(
    `SELECT ml.*, c.name AS client_name
       FROM logs.message_log ml
       LEFT JOIN core.slot s ON s.id = ml.slot_id AND s.master_id = ml.master_id
       LEFT JOIN core.client c ON c.id = s.client_id AND c.master_id = ml.master_id
      WHERE ml.master_id = $1
        AND ($2::timestamptz IS NULL OR ml.created_at >= $2)
        AND ($3::timestamptz IS NULL OR ml.created_at <  $3)
        AND ($4::core.channel IS NULL OR ml.channel = $4)
      ORDER BY ml.created_at DESC, ml.id DESC LIMIT $5 OFFSET $6`,
    [masterId, fromUtc, toUtc, channel, limit, offset],
  );
  return rows;
}

/**
 * Считает записи лога мастера с теми же фильтрами, что и listByMasterFiltered
 * (без пагинации) — для метаданных постраничной выдачи.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {object} [opts] Параметры фильтра.
 * @param {Date|null} [opts.fromUtc] Начало периода (UTC) или null.
 * @param {Date|null} [opts.toUtc] Конец периода (UTC, исключительно) или null.
 * @param {string|null} [opts.channel] Канал (core.channel) или null.
 * @returns {Promise<number>} Число подходящих записей.
 */
export async function countByMasterFiltered(masterId, { fromUtc = null, toUtc = null, channel = null } = {}) {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS n FROM logs.message_log
      WHERE master_id = $1
        AND ($2::timestamptz IS NULL OR created_at >= $2)
        AND ($3::timestamptz IS NULL OR created_at <  $3)
        AND ($4::core.channel IS NULL OR channel = $4)`,
    [masterId, fromUtc, toUtc, channel],
  );
  return rows[0].n;
}

/**
 * Возвращает разбивку числа записей лога мастера по каналам за период.
 * Каналы без записей отдаются нулями (telegram/email/sms).
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {object} [opts] Параметры фильтра.
 * @param {Date|null} [opts.fromUtc] Начало периода (UTC) или null.
 * @param {Date|null} [opts.toUtc] Конец периода (UTC, исключительно) или null.
 * @returns {Promise<{telegram: number, email: number, sms: number}>} Счётчики по каналам.
 */
export async function channelCounts(masterId, { fromUtc = null, toUtc = null } = {}) {
  const { rows } = await pool.query(
    `SELECT channel, count(*)::int AS n FROM logs.message_log
      WHERE master_id = $1
        AND ($2::timestamptz IS NULL OR created_at >= $2)
        AND ($3::timestamptz IS NULL OR created_at <  $3)
      GROUP BY channel`,
    [masterId, fromUtc, toUtc],
  );
  const counts = { telegram: 0, email: 0, sms: 0 };
  for (const row of rows) counts[row.channel] = row.n;
  return counts;
}

/**
 * Приводит строку лога к публичному виду для выдачи аналитики: без payload и
 * provider_message_id (внутренние/чувствительные поля наружу не отдаём).
 *
 * @param {object} row Строка logs.message_log.
 * @returns {object} Публичный вид записи лога.
 */
export function toPublic(row) {
  return {
    id: row.id,
    slot_id: row.slot_id,
    notification_id: row.notification_id,
    channel: row.channel,
    client_name: row.client_name ?? null,
    recipient: row.recipient,
    status: row.status,
    error: row.error,
    created_at: row.created_at,
  };
}

/**
 * Обезличивает строки лога по слотам клиента при стирании клиента (152-ФЗ §12):
 * стирает получателя и payload, сохраняя факт отправки (канал, статус, время)
 * для отчётности. Изоляция строго по master_id.
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса (клиент в транзакции).
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {Array<string>} slotIds Идентификаторы слотов клиента.
 * @returns {Promise<number>} Число обезличенных строк.
 */
export async function anonymizeBySlots(db, masterId, slotIds) {
  if (slotIds.length === 0) return 0;
  const { rowCount } = await db.query(
    `UPDATE logs.message_log
        SET recipient = '[erased]', payload = NULL, error = NULL
      WHERE master_id = $1 AND slot_id = ANY($2::uuid[])`,
    [masterId, slotIds],
  );
  return rowCount;
}
