import { query, pool } from '../db/pool.js';

/**
 * Доступ к данным мастеров (core.master).
 *
 * Хранит логин (email, уникальный без учёта регистра), Argon2id-хэш пароля и
 * отметку подтверждения email. Бизнес-логика — в роутерах/сервисах.
 */

/**
 * Приводит строку БД к публичному виду профиля мастера.
 *
 * @param {object|null} row Строка core.master.
 * @returns {object|null} Публичный профиль либо null.
 */
export function toPublic(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    timezone: row.timezone,
    email_verified: row.email_verified_at !== null,
  };
}

/**
 * Возвращает мастера по идентификатору.
 *
 * @param {string} id Идентификатор мастера.
 * @returns {Promise<object|null>} Строка мастера либо null.
 */
export async function findById(id) {
  const { rows } = await query('SELECT * FROM core.master WHERE id = $1', [id]);
  return rows[0] ?? null;
}

/**
 * Возвращает мастера по email без учёта регистра.
 *
 * @param {string} email Email для поиска.
 * @returns {Promise<object|null>} Строка мастера либо null.
 */
export async function findByEmail(email) {
  const { rows } = await query(
    'SELECT * FROM core.master WHERE lower(email) = lower($1)',
    [email],
  );
  return rows[0] ?? null;
}

/**
 * Создаёт мастера.
 *
 * @param {object} data Данные мастера.
 * @param {string} data.name Имя.
 * @param {string} data.email Email.
 * @param {string} data.passwordHash Argon2id-хэш пароля.
 * @param {string} data.timezone IANA-таймзона.
 * @param {import('pg').ClientBase} [db] Исполнитель запроса (клиент транзакции/пул). По умолчанию пул.
 * @returns {Promise<object>} Созданная строка мастера.
 */
export async function create({ name, email, passwordHash, timezone }, db = pool) {
  const { rows } = await db.query(
    `INSERT INTO core.master (name, email, password_hash, timezone)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [name, email, passwordHash, timezone],
  );
  return rows[0];
}

/**
 * Обновляет хэш пароля мастера.
 *
 * @param {string} id Идентификатор мастера.
 * @param {string} passwordHash Новый Argon2id-хэш.
 * @returns {Promise<void>}
 */
export async function updatePasswordHash(id, passwordHash) {
  await query('UPDATE core.master SET password_hash = $2 WHERE id = $1', [id, passwordHash]);
}

/**
 * Помечает email мастера подтверждённым (идемпотентно — не сбрасывает дату).
 *
 * @param {string} id Идентификатор мастера.
 * @returns {Promise<void>}
 */
export async function markEmailVerified(id) {
  await query(
    'UPDATE core.master SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1',
    [id],
  );
}

/**
 * Обновляет профиль мастера (имя и/или таймзона). Обновляются только
 * переданные поля.
 *
 * @param {string} id Идентификатор мастера.
 * @param {object} patch Изменяемые поля.
 * @param {string} [patch.name] Новое имя.
 * @param {string} [patch.timezone] Новая IANA-таймзона.
 * @returns {Promise<object>} Обновлённая строка мастера.
 */
export async function updateProfile(id, { name, timezone }) {
  const { rows } = await query(
    `UPDATE core.master
        SET name = COALESCE($2, name),
            timezone = COALESCE($3, timezone)
      WHERE id = $1
      RETURNING *`,
    [id, name ?? null, timezone ?? null],
  );
  return rows[0];
}
