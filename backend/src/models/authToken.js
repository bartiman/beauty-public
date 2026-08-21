import { query } from '../db/pool.js';

/**
 * Доступ к одноразовым токенам аутентификации (core.auth_token).
 *
 * Токены reset/verify хранятся только в виде sha256-хэша. Валидны, пока
 * used_at IS NULL и expires_at в будущем.
 */

/**
 * Создаёт токен.
 *
 * @param {object} data Данные токена.
 * @param {string} data.masterId Идентификатор мастера.
 * @param {'reset'|'verify'} data.purpose Назначение токена.
 * @param {string} data.tokenHash sha256-хэш токена (hex).
 * @param {Date} data.expiresAt Момент истечения.
 * @returns {Promise<object>} Созданная строка токена.
 */
export async function create({ masterId, purpose, tokenHash, expiresAt }) {
  const { rows } = await query(
    `INSERT INTO core.auth_token (master_id, purpose, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [masterId, purpose, tokenHash, expiresAt],
  );
  return rows[0];
}

/**
 * Гасит все неиспользованные токены мастера заданного назначения
 * (например, прежние reset-токены при новом запросе сброса).
 *
 * @param {string} masterId Идентификатор мастера.
 * @param {'reset'|'verify'} purpose Назначение токенов.
 * @returns {Promise<void>}
 */
export async function invalidateUnused(masterId, purpose) {
  await query(
    `UPDATE core.auth_token
        SET used_at = now()
      WHERE master_id = $1 AND purpose = $2 AND used_at IS NULL`,
    [masterId, purpose],
  );
}

/**
 * Атомарно потребляет действующий токен: одним UPDATE проставляет used_at
 * и возвращает строку, если токен был не использован и не истёк.
 *
 * Закрывает TOCTOU-гонку одноразовости: два параллельных запроса с одним
 * токеном не могут оба пройти проверку — used_at IS NULL отсекается на уровне
 * условия UPDATE, ровно одна транзакция получит строку, остальные — null.
 *
 * @param {string} tokenHash sha256-хэш токена.
 * @param {'reset'|'verify'} purpose Ожидаемое назначение.
 * @returns {Promise<object|null>} Погашенная строка токена либо null.
 */
export async function consume(tokenHash, purpose) {
  const { rows } = await query(
    `UPDATE core.auth_token
        SET used_at = now()
      WHERE token_hash = $1 AND purpose = $2
        AND used_at IS NULL AND expires_at > now()
      RETURNING *`,
    [tokenHash, purpose],
  );
  return rows[0] ?? null;
}
