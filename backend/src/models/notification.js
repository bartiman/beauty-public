import { pool } from '../db/pool.js';

/**
 * Доступ к данным ступеней каскада (core.notification).
 *
 * Транзакционные операции принимают первым аргументом executor (клиент pg или
 * пул) — движок (cascadeService) управляет транзакциями; простые чтения по
 * умолчанию идут на пуле. Идемпотентность и анти-гонки строятся здесь на
 * атомарном захвате (FOR UPDATE SKIP LOCKED, pending→processing) и CAS-переходах.
 */

const ACTIVE_STATUSES = ['pending', 'processing'];

/**
 * Вставляет ступень каскада.
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса (клиент/пул).
 * @param {object} step Поля ступени.
 * @param {string} step.slotId Идентификатор слота.
 * @param {string} step.channel Канал (telegram|email|sms).
 * @param {Date} step.scheduledAt Момент отправки (UTC).
 * @param {string} step.offsetLabel Ярлык ступени ('client'|'fallback_master').
 * @returns {Promise<object>} Созданная строка ступени.
 */
export async function insertStep(db, { slotId, channel, scheduledAt, offsetLabel }) {
  const { rows } = await db.query(
    `INSERT INTO core.notification (slot_id, channel, scheduled_at, offset_label, status)
     VALUES ($1, $2, $3, $4, 'pending')
     RETURNING *`,
    [slotId, channel, scheduledAt, offsetLabel],
  );
  return rows[0];
}

/**
 * Атомарно захватывает ступени для обработки: pending→processing, attempts+1.
 * FOR UPDATE SKIP LOCKED исключает повторный/конкурентный захват — параллельный
 * тик крона не возьмёт ту же ступень. Захватываются:
 *  (1) созревшие pending (scheduled_at <= now);
 *  (2) «зависшие» processing, не финализированные дольше lease (упавший воркер):
 *      активную отправку держит её транзакция (FOR UPDATE) — SKIP LOCKED её
 *      пропустит, поэтому реклейм затронет только реально брошенные строки.
 * Должен вызываться внутри транзакции.
 *
 * @param {import('pg').ClientBase} db Клиент в транзакции.
 * @param {Date} now Текущий момент (UTC).
 * @param {number} limit Размер батча.
 * @param {number} leaseSeconds Срок lease для зависших processing.
 * @returns {Promise<Array<string>>} Идентификаторы захваченных ступеней.
 */
export async function captureDue(db, now, limit, leaseSeconds) {
  const staleBefore = new Date(now.getTime() - leaseSeconds * 1000);
  const { rows } = await db.query(
    `UPDATE core.notification
        SET status = 'processing', attempts = attempts + 1, updated_at = now()
      WHERE id IN (
        SELECT id FROM core.notification
         WHERE (status = 'pending' AND scheduled_at <= $1)
            OR (status = 'processing' AND updated_at <= $2)
         ORDER BY scheduled_at
         FOR UPDATE SKIP LOCKED
         LIMIT $3
      )
      RETURNING id`,
    [now, staleBefore, limit],
  );
  return rows.map((r) => r.id);
}

/**
 * Блокирует слот, затем ступень и возвращает полный контекст отправки (слот,
 * клиент, мастер, процедура). Блокировка слота держится до конца транзакции
 * отправки — это сериализует отправку с ответом клиента (recordClientResponse
 * тоже берёт SELECT slot FOR UPDATE), исключая отправку уже отвечённой записи.
 *
 * Порядок блокировок строго «слот → ступень», как и во всех прочих путях
 * (recordClientResponse, scheduleForSlot, eraseClient блокируют слот раньше
 * ступеней) — это исключает deadlock из-за обратного порядка. Канал берётся из
 * самой ступени (материализован при планировании), не из текущих настроек.
 *
 * @param {import('pg').ClientBase} db Клиент в транзакции.
 * @param {string} id Идентификатор ступени.
 * @returns {Promise<object|null>} Строка контекста либо null.
 */
export async function lockContext(db, id) {
  // Шаг 1: узнаём слот ступени (без блокировки).
  const head = await db.query('SELECT slot_id FROM core.notification WHERE id = $1', [id]);
  if (head.rowCount === 0) return null;
  const slotId = head.rows[0].slot_id;

  // Шаг 2: блокируем СЛОТ первым (единый порядок блокировок во всех путях).
  await db.query('SELECT 1 FROM core.slot WHERE id = $1 FOR UPDATE', [slotId]);

  // Шаг 3: блокируем ступень и читаем полный контекст.
  const { rows } = await db.query(
    `SELECT n.id, n.slot_id, n.channel, n.scheduled_at, n.offset_label,
            n.status, n.attempts,
            s.master_id, s.starts_at, s.status AS slot_status, s.client_response,
            c.name AS client_name, c.email AS client_email,
            c.telegram_chat_id AS client_chat_id,
            p.name AS procedure_name,
            m.email AS master_email, m.telegram_chat_id AS master_chat_id,
            m.timezone AS master_timezone
       FROM core.notification n
       JOIN core.slot s ON s.id = n.slot_id
       JOIN core.client c ON c.id = s.client_id
       JOIN core.master m ON m.id = s.master_id
       LEFT JOIN core.procedure p ON p.id = s.procedure_id
      WHERE n.id = $1
      FOR UPDATE OF n`,
    [id],
  );
  return rows[0] ?? null;
}

/**
 * CAS-переход статуса ступени: меняет только если текущий статус совпал.
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса.
 * @param {string} id Идентификатор ступени.
 * @param {string} fromStatus Ожидаемый текущий статус.
 * @param {string} toStatus Новый статус.
 * @returns {Promise<boolean>} true — переход выполнен (1 строка).
 */
export async function casStatus(db, id, fromStatus, toStatus) {
  const { rowCount } = await db.query(
    `UPDATE core.notification
        SET status = $3, updated_at = now()
      WHERE id = $1 AND status = $2`,
    [id, fromStatus, toStatus],
  );
  return rowCount === 1;
}

/**
 * Возвращает ступень из processing в pending с новым временем (ретрай).
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса.
 * @param {string} id Идентификатор ступени.
 * @param {Date} scheduledAt Момент следующей попытки (UTC).
 * @returns {Promise<boolean>} true — переход выполнен.
 */
export async function requeue(db, id, scheduledAt) {
  const { rowCount } = await db.query(
    `UPDATE core.notification
        SET status = 'pending', scheduled_at = $2, updated_at = now()
      WHERE id = $1 AND status = 'processing'`,
    [id, scheduledAt],
  );
  return rowCount === 1;
}

/**
 * Переводит ещё не отправленные ступени слота в заданный статус.
 * Активными считаются pending и processing — sent/failed не трогаем.
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса.
 * @param {string} slotId Идентификатор слота.
 * @param {'cancelled'|'skipped'} status Целевой статус.
 * @returns {Promise<number>} Число затронутых ступеней.
 */
export async function transitionActiveBySlot(db, slotId, status) {
  const { rowCount } = await db.query(
    `UPDATE core.notification
        SET status = $2, updated_at = now()
      WHERE slot_id = $1 AND status = ANY($3::core.notification_status[])`,
    [slotId, status, ACTIVE_STATUSES],
  );
  return rowCount;
}

/**
 * Возвращает все ступени слота, отсортированные по времени отправки.
 *
 * @param {string} slotId Идентификатор слота.
 * @param {import('pg').ClientBase} [db] Исполнитель запроса (по умолчанию пул).
 * @returns {Promise<Array<object>>} Ступени слота.
 */
export async function listBySlot(slotId, db = pool) {
  const { rows } = await db.query(
    'SELECT * FROM core.notification WHERE slot_id = $1 ORDER BY scheduled_at, created_at',
    [slotId],
  );
  return rows;
}
