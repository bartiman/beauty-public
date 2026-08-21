import { query } from '../db/pool.js';

/**
 * Доступ к данным слотов-записей (core.slot). Все операции изолированы по
 * master_id. Создание/перенос с проверкой пересечений — в slotService (§7).
 */

/**
 * Приводит строку БД к публичному виду слота. Поля client_name/procedure_name
 * присутствуют только в выборках с JOIN.
 *
 * @param {object|null} row Строка core.slot (возможно с join-полями).
 * @returns {object|null} Публичный вид либо null.
 */
export function toPublic(row) {
  if (!row) return null;
  const out = {
    id: row.id,
    client_id: row.client_id,
    procedure_id: row.procedure_id,
    starts_at: row.starts_at,
    ends_at: row.ends_at,
    status: row.status,
    notes: row.notes,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (row.client_name !== undefined) out.client_name = row.client_name;
  if (row.procedure_name !== undefined) out.procedure_name = row.procedure_name;
  return out;
}

/**
 * Возвращает слоты мастера, пересекающиеся с диапазоном [fromUtc, toUtc).
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {Date} fromUtc Начало диапазона (UTC).
 * @param {Date} toUtc Конец диапазона (UTC).
 * @returns {Promise<Array<object>>} Слоты с именами клиента и процедуры.
 */
export async function listByMasterRange(masterId, fromUtc, toUtc) {
  const { rows } = await query(
    `SELECT s.*, c.name AS client_name, p.name AS procedure_name
       FROM core.slot s
       JOIN core.client c ON c.id = s.client_id
       LEFT JOIN core.procedure p ON p.id = s.procedure_id
      WHERE s.master_id = $1 AND s.starts_at < $3 AND s.ends_at > $2
      ORDER BY s.starts_at`,
    [masterId, fromUtc, toUtc],
  );
  return rows;
}

/**
 * Возвращает слоты клиента у мастера (для карточки), с именем процедуры.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {string} clientId Идентификатор клиента.
 * @returns {Promise<Array<object>>} Слоты клиента (новые сверху) с procedure_name.
 */
export async function listByClient(masterId, clientId) {
  const { rows } = await query(
    `SELECT s.*, p.name AS procedure_name
       FROM core.slot s
       LEFT JOIN core.procedure p ON p.id = s.procedure_id
      WHERE s.master_id = $1 AND s.client_id = $2
      ORDER BY s.starts_at DESC`,
    [masterId, clientId],
  );
  return rows;
}

/**
 * Возвращает слот мастера по идентификатору.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {string} id Идентификатор слота.
 * @returns {Promise<object|null>} Строка слота либо null.
 */
export async function findByIdForMaster(masterId, id) {
  const { rows } = await query(
    'SELECT * FROM core.slot WHERE id = $1 AND master_id = $2',
    [id, masterId],
  );
  return rows[0] ?? null;
}

/**
 * Устанавливает статус слота мастера (отмена/исход). Если задан allowedFrom,
 * переход применяется атомарно только когда текущий статус входит в список
 * допустимых — это закрывает гонку «прочитали статус → обновили» без отдельной
 * транзакции. Возврат null означает либо «слот не найден», либо «недопустимый
 * переход»; разрешает эту неоднозначность вызывающий код (см. routes/slots.js).
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {string} id Идентификатор слота.
 * @param {string} status Новый статус (core.slot_status).
 * @param {Array<string>} [allowedFrom] Допустимые исходные статусы; без него
 *   переход безусловный (обратная совместимость).
 * @param {object} [opts] Дополнительные условия перехода.
 * @param {boolean} [opts.requireFinished] Если true — переход применяется только
 *   к завершившемуся визиту (ends_at <= серверный now()). Используется для
 *   ручного исхода (completed/no_show): нельзя погасить каскад напоминаний
 *   будущему, ещё не наступившему визиту. Сравнение через SQL now() делает
 *   проверку атомарной частью UPDATE (без TOCTOU) и на серверном времени.
 * @returns {Promise<object|null>} Обновлённая строка либо null (не найден,
 *   переход не разрешён или визит ещё не завершился).
 */
export async function setStatus(masterId, id, status, allowedFrom, opts = {}) {
  const params = [id, masterId, status];
  let statusGuard = '';
  if (allowedFrom && allowedFrom.length > 0) {
    params.push(allowedFrom);
    statusGuard = ` AND status = ANY($${params.length}::core.slot_status[])`;
  }
  const timeGuard = opts.requireFinished ? ' AND ends_at <= now()' : '';
  const { rows } = await query(
    `UPDATE core.slot
        SET status = $3
      WHERE id = $1 AND master_id = $2${statusGuard}${timeGuard}
      RETURNING *`,
    params,
  );
  return rows[0] ?? null;
}

/**
 * Атомарный CAS-переход confirmed→completed для слотов, чей визит закончился
 * раньше cutoff (C3, §10). Безопасный дефолт: подтверждённый клиентом и
 * состоявшийся по времени визит без ручного исхода считается посещённым
 * («пришёл»). Cutoff = (now - grace) вычисляется в сервисе — здесь это просто
 * граница времени; grace-окно даёт мастеру время на ручной исход (no_show).
 *
 * Guard client_response='confirmed' защищает от рассогласованных/legacy строк
 * (status=confirmed при другом client_response): авто-вывод срабатывает строго
 * «из подтверждения клиента», единственный штатный путь к которому —
 * cascadeService.recordClientResponse.
 *
 * Корректность под конкуренцией: целевые строки выбираются FOR UPDATE SKIP
 * LOCKED, поэтому тик не ждёт и не конфликтует со строкой, которую в этот
 * момент держит мастер (проставляет ручной no_show/completed). Guard
 * status='confirmed' в подзапросе гарантирует идемпотентность (повторный тик
 * не найдёт уже переведённые) и то, что ручной no_show не будет перезатёрт.
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса (клиент транзакции).
 * @param {Date} cutoff Граница времени (UTC): слоты с ends_at <= cutoff созрели.
 * @param {number} limit Размер батча (верхняя граница числа переходов за вызов).
 * @returns {Promise<Array<{id: string, master_id: string}>>} Переведённые слоты.
 */
export async function deriveConfirmedToCompleted(db, cutoff, limit) {
  const { rows } = await db.query(
    `UPDATE core.slot SET status = 'completed'
      WHERE id IN (
        SELECT id FROM core.slot
         WHERE status = 'confirmed' AND client_response = 'confirmed' AND ends_at <= $1
         ORDER BY ends_at LIMIT $2
         FOR UPDATE SKIP LOCKED
      )
      RETURNING id, master_id`,
    [cutoff, limit],
  );
  return rows;
}
