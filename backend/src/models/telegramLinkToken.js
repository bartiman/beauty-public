/**
 * Доступ к токенам привязки Telegram (core.telegram_link_token).
 *
 * Транзакционные операции принимают первым аргументом executor (клиент pg или
 * пул) — сервис привязки (telegramLinkService) управляет транзакциями и сам
 * берёт блокировку (SELECT ... FOR UPDATE); модель её не навязывает.
 */

/**
 * Вставляет токен привязки.
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса (клиент/пул).
 * @param {object} token Поля токена.
 * @param {string} token.masterId Идентификатор мастера-владельца.
 * @param {string} token.clientId Идентификатор клиента.
 * @param {string} token.code Код привязки (payload deep-link).
 * @param {Date|null} token.expiresAt Момент истечения (UTC) либо null.
 * @returns {Promise<object>} Созданная строка токена.
 */
export async function insert(db, { masterId, clientId, code, expiresAt }) {
  const { rows } = await db.query(
    `INSERT INTO core.telegram_link_token (master_id, client_id, code, expires_at)
     VALUES ($1, $2, $3, $4)
     RETURNING *`,
    [masterId, clientId, code, expiresAt ?? null],
  );
  return rows[0];
}

/**
 * Помечает токен привязанным к chat_id (status='linked').
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса (клиент/пул).
 * @param {string} id Идентификатор токена.
 * @param {string} chatId Идентификатор Telegram-чата (text).
 * @returns {Promise<object|null>} Обновлённая строка либо null.
 */
export async function markLinked(db, id, chatId) {
  const { rows } = await db.query(
    `UPDATE core.telegram_link_token
        SET status = 'linked', linked_chat_id = $2
      WHERE id = $1
      RETURNING *`,
    [id, chatId],
  );
  return rows[0] ?? null;
}

/**
 * Помечает токен истёкшим (status='expired').
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса (клиент/пул).
 * @param {string} id Идентификатор токена.
 * @returns {Promise<object|null>} Обновлённая строка либо null.
 */
export async function markExpired(db, id) {
  const { rows } = await db.query(
    `UPDATE core.telegram_link_token
        SET status = 'expired'
      WHERE id = $1
      RETURNING *`,
    [id],
  );
  return rows[0] ?? null;
}
