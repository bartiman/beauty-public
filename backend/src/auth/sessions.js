/**
 * Серверные сессии: создание/проверка/отзыв и работа с cookie.
 *
 * В cookie nz_session уходит сырой токен (base64url, 32 байта), в core.session
 * хранится только его sha256-хэш. Проверка сессии — поиск живой записи
 * (expires_at > now()) по хэшу токена из cookie.
 */

import { query } from '../db/pool.js';
import { generateToken, hashToken } from './tokens.js';
import { SESSION_COOKIE, sessionTtlMs, isProduction } from './authEnv.js';

/**
 * Опции cookie сессии. Secure включается только в production.
 *
 * @returns {object} Объект опций для res.cookie/res.clearCookie.
 */
function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction,
    path: '/',
    maxAge: sessionTtlMs,
  };
}

/**
 * Создаёт сессию для мастера и выставляет cookie на ответе.
 *
 * @param {import('express').Response} res Ответ Express.
 * @param {string} masterId Идентификатор мастера.
 * @param {import('express').Request} req Запрос (для user_agent/ip).
 * @returns {Promise<void>}
 */
export async function startSession(res, masterId, req) {
  const token = generateToken();
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + sessionTtlMs);
  await query(
    `INSERT INTO core.session (master_id, token_hash, expires_at, user_agent, ip)
     VALUES ($1, $2, $3, $4, $5)`,
    [masterId, tokenHash, expiresAt, req.get('user-agent') ?? null, req.ip ?? null],
  );
  res.cookie(SESSION_COOKIE, token, cookieOptions());
}

/**
 * Находит мастера по живой сессии из cookie запроса.
 *
 * @param {import('express').Request} req Запрос Express.
 * @returns {Promise<object|null>} Строка мастера либо null.
 */
export async function masterFromRequest(req) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return null;
  const tokenHash = hashToken(token);
  const { rows } = await query(
    `SELECT m.*
       FROM core.session s
       JOIN core.master m ON m.id = s.master_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [tokenHash],
  );
  return rows[0] ?? null;
}

/**
 * Гасит текущую сессию (из cookie) и очищает cookie.
 *
 * @param {import('express').Request} req Запрос Express.
 * @param {import('express').Response} res Ответ Express.
 * @returns {Promise<void>}
 */
export async function endCurrentSession(req, res) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (token) {
    await query('DELETE FROM core.session WHERE token_hash = $1', [hashToken(token)]);
  }
  res.clearCookie(SESSION_COOKIE, { ...cookieOptions(), maxAge: undefined });
}

/**
 * Удаляет все сессии мастера (например, после сброса пароля).
 *
 * @param {string} masterId Идентификатор мастера.
 * @returns {Promise<void>}
 */
export async function endAllSessions(masterId) {
  await query('DELETE FROM core.session WHERE master_id = $1', [masterId]);
}
