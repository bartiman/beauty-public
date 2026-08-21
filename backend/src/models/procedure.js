import { query } from '../db/pool.js';

/**
 * Доступ к данным процедур/услуг (core.procedure). Все операции изолированы по
 * master_id.
 */

/**
 * Приводит строку БД к публичному виду процедуры.
 *
 * @param {object|null} row Строка core.procedure.
 * @returns {object|null} Публичный вид либо null.
 */
export function toPublic(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    duration_minutes: row.duration_minutes,
    price: row.price,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Возвращает процедуры мастера, отсортированные по названию.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @returns {Promise<Array<object>>} Список процедур.
 */
export async function listByMaster(masterId) {
  const { rows } = await query(
    'SELECT * FROM core.procedure WHERE master_id = $1 ORDER BY name',
    [masterId],
  );
  return rows;
}

/**
 * Возвращает процедуру мастера по идентификатору.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {string} id Идентификатор процедуры.
 * @returns {Promise<object|null>} Строка процедуры либо null.
 */
export async function findByIdForMaster(masterId, id) {
  const { rows } = await query(
    'SELECT * FROM core.procedure WHERE id = $1 AND master_id = $2',
    [id, masterId],
  );
  return rows[0] ?? null;
}

/**
 * Создаёт процедуру мастера.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {object} data Данные процедуры.
 * @param {string} data.name Название.
 * @param {number} data.duration_minutes Длительность в минутах.
 * @param {number} [data.price] Цена.
 * @returns {Promise<object>} Созданная строка процедуры.
 */
export async function create(masterId, { name, duration_minutes, price }) {
  const { rows } = await query(
    `INSERT INTO core.procedure (master_id, name, duration_minutes, price)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [masterId, name, duration_minutes, price ?? null],
  );
  return rows[0];
}

/** Колонки процедуры, доступные для частичного обновления (белый список). */
const UPDATABLE_COLUMNS = ['name', 'duration_minutes', 'price'];

/**
 * Обновляет переданные поля процедуры мастера. SET строится динамически только
 * из присутствующих в patch ключей: непереданное поле остаётся прежним, а явный
 * null затирает значение в NULL (например, сброс цены). COALESCE не используется
 * — он не отличает «не передано» от «передан null». Имена колонок берутся из
 * белого списка, подстановки ключей в SQL нет.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {string} id Идентификатор процедуры.
 * @param {object} patch Изменяемые поля (только присутствующие ключи применяются).
 * @returns {Promise<object|null>} Обновлённая строка либо null, если не найдено.
 */
export async function update(masterId, id, patch) {
  const sets = [];
  const values = [id, masterId];
  for (const col of UPDATABLE_COLUMNS) {
    if (Object.prototype.hasOwnProperty.call(patch, col)) {
      values.push(patch[col]);
      sets.push(`${col} = $${values.length}`);
    }
  }
  // Схема валидации гарантирует непустой patch; перестраховка от пустого SET.
  if (sets.length === 0) {
    return findByIdForMaster(masterId, id);
  }
  const { rows } = await query(
    `UPDATE core.procedure
        SET ${sets.join(', ')}
      WHERE id = $1 AND master_id = $2
      RETURNING *`,
    values,
  );
  return rows[0] ?? null;
}

/**
 * Удаляет процедуру мастера. У слотов procedure_id = ON DELETE SET NULL,
 * поэтому удаление безопасно.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {string} id Идентификатор процедуры.
 * @returns {Promise<boolean>} true — строка удалена, false — не найдена.
 */
export async function remove(masterId, id) {
  const { rowCount } = await query(
    'DELETE FROM core.procedure WHERE id = $1 AND master_id = $2',
    [id, masterId],
  );
  return rowCount > 0;
}
