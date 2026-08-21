/**
 * Доступ к одноразовым токенам действий слота (core.slot_action_token).
 *
 * Транзакционные операции принимают первым аргументом executor (клиент pg или
 * пул): минт идёт в той же транзакции dispatch (анти-deadlock §3), а применение
 * ответа — в транзакции публичного роута с явным порядком блокировок
 * слот → токен. Модель блокировки не навязывает, кроме методов с FOR UPDATE.
 */

/**
 * Вставляет токен действия (одна строка на действие confirm/cancel).
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса (клиент/пул).
 * @param {object} token Поля токена.
 * @param {string} token.slotId Идентификатор слота.
 * @param {'confirm'|'cancel'} token.action Действие, закодированное в ссылке.
 * @param {string} token.tokenHash sha-256-хэш сырого токена (hex).
 * @param {Date} token.expiresAt Момент истечения (UTC) — время визита.
 * @returns {Promise<object>} Созданная строка токена.
 */
export async function insert(db, { slotId, action, tokenHash, expiresAt }) {
  const { rows } = await db.query(
    `INSERT INTO core.slot_action_token (slot_id, action, token_hash, expires_at)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [slotId, action, tokenHash, expiresAt],
  );
  return rows[0];
}

/**
 * Читает токен по хэшу без блокировки (резолв slot_id и состояния для GET).
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса (клиент/пул).
 * @param {string} tokenHash sha-256-хэш сырого токена (hex).
 * @returns {Promise<object|null>} Строка токена либо null.
 */
export async function findByHash(db, tokenHash) {
  const { rows } = await db.query(
    'SELECT * FROM core.slot_action_token WHERE token_hash = $1',
    [tokenHash],
  );
  return rows[0] ?? null;
}

/**
 * Читает токен по хэшу с блокировкой строки (SELECT ... FOR UPDATE).
 * Применяется в транзакции после блокировки слота (порядок слот → токен).
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса (клиент транзакции).
 * @param {string} tokenHash sha-256-хэш сырого токена (hex).
 * @returns {Promise<object|null>} Заблокированная строка токена либо null.
 */
export async function findByHashForUpdate(db, tokenHash) {
  const { rows } = await db.query(
    'SELECT * FROM core.slot_action_token WHERE token_hash = $1 FOR UPDATE',
    [tokenHash],
  );
  return rows[0] ?? null;
}

/**
 * Атомарно гасит токен (CAS одноразовости): проставляет used_at только если он
 * ещё не использован. Защищает от двойного применения при гонке/двойном клике.
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса (клиент транзакции).
 * @param {string} id Идентификатор токена.
 * @param {Date} usedAt Момент гашения (UTC).
 * @returns {Promise<object|null>} Обновлённая строка либо null, если уже погашен.
 */
export async function markUsed(db, id, usedAt) {
  const { rows } = await db.query(
    `UPDATE core.slot_action_token
        SET used_at = $2
      WHERE id = $1 AND used_at IS NULL
      RETURNING *`,
    [id, usedAt],
  );
  return rows[0] ?? null;
}
