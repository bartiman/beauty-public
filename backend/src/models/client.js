import { query } from '../db/pool.js';

/**
 * Доступ к данным клиентов (core.client). Все выборки/мутации изолированы по
 * master_id — клиент мастера A недоступен мастеру B.
 */

/**
 * Приводит строку БД к публичной карточке клиента.
 *
 * @param {object|null} row Строка core.client.
 * @returns {object|null} Публичная карточка либо null.
 */
export function toPublic(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    telegram_username: row.telegram_username,
    preferred_channel: row.preferred_channel,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Возвращает клиентов мастера, отсортированных по имени.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @returns {Promise<Array<object>>} Список клиентов.
 */
export async function listByMaster(masterId) {
  const { rows } = await query(
    'SELECT * FROM core.client WHERE master_id = $1 ORDER BY name',
    [masterId],
  );
  return rows;
}

/**
 * Возвращает клиента мастера по идентификатору.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {string} id Идентификатор клиента.
 * @returns {Promise<object|null>} Строка клиента либо null.
 */
export async function findByIdForMaster(masterId, id) {
  const { rows } = await query(
    'SELECT * FROM core.client WHERE id = $1 AND master_id = $2',
    [id, masterId],
  );
  return rows[0] ?? null;
}

/**
 * Создаёт клиента мастера.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {object} data Данные клиента.
 * @param {string} data.name Имя.
 * @param {string} [data.phone] Телефон.
 * @param {string} [data.email] Email.
 * @param {string} [data.telegram_username] Telegram-ник.
 * @param {string} [data.preferred_channel] Предпочитаемый канал связи.
 * @returns {Promise<object>} Созданная строка клиента.
 */
export async function create(masterId, data) {
  const { rows } = await query(
    `INSERT INTO core.client (master_id, name, phone, email, telegram_username, preferred_channel)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [
      masterId,
      data.name,
      data.phone ?? null,
      data.email ?? null,
      data.telegram_username ?? null,
      data.preferred_channel ?? null,
    ],
  );
  return rows[0];
}

/** Колонки клиента, доступные для частичного обновления (белый список). */
const UPDATABLE_COLUMNS = ['name', 'phone', 'email', 'telegram_username', 'preferred_channel'];

/**
 * Обновляет переданные поля клиента мастера. SET строится динамически только из
 * фактически присутствующих в patch ключей: непереданное поле остаётся прежним,
 * а явный null затирает значение в NULL (152-ФЗ — право на исправление PII).
 * Поэтому COALESCE не используется (он не отличает «не передано» от «передан
 * null»). Имена колонок берутся из белого списка — подстановки ключей в SQL нет.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {string} id Идентификатор клиента.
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
    `UPDATE core.client
        SET ${sets.join(', ')}
      WHERE id = $1 AND master_id = $2
      RETURNING *`,
    values,
  );
  return rows[0] ?? null;
}
