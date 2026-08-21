/**
 * Сервис привязки Telegram (§5.5): выдача персональных кодов (deep-link) и
 * привязка telegram_chat_id клиента по нажатию Start. Привязка двухфазна и
 * идемпотентна — повторный Start тем же кодом не плодит привязок.
 *
 * Изоляция строго по master_id: токен выдаётся только для клиента мастера, а
 * привязка пишет chat_id только в клиента того же мастера. Целостность операций
 * обеспечивается транзакцией и блокировкой токена (SELECT ... FOR UPDATE).
 */

import { randomBytes } from 'node:crypto';

import { pool, withTransaction } from '../db/pool.js';
import { config } from '../config/env.js';
import * as tokenModel from '../models/telegramLinkToken.js';

const MS_PER_MINUTE = 60000;

/**
 * Выдаёт код привязки для клиента мастера и собирает deep-link.
 *
 * Проверяет принадлежность клиента мастеру; для чужого/несуществующего клиента
 * возвращает null (роутер отвечает 404). Код — 16 случайных байт в base64url.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {string} clientId Идентификатор клиента.
 * @param {object} [opts] Параметры.
 * @param {number} [opts.ttlMinutes] Срок жизни кода (мин); дефолт из config.
 * @returns {Promise<{code: string, deepLink: string|null}|null>} Код и deep-link
 *   либо null, если клиент не принадлежит мастеру.
 */
export async function issueLinkToken(masterId, clientId, { ttlMinutes = config.telegram.linkTtlMinutes } = {}) {
  return withTransaction(async (db) => {
    const { rows } = await db.query(
      'SELECT id FROM core.client WHERE id = $1 AND master_id = $2',
      [clientId, masterId],
    );
    if (rows.length === 0) return null;

    const code = randomBytes(16).toString('base64url');
    const expiresAt = new Date(Date.now() + ttlMinutes * MS_PER_MINUTE);
    await tokenModel.insert(db, { masterId, clientId, code, expiresAt });

    const username = config.telegram.botUsername;
    const deepLink = username ? `https://t.me/${username}?start=${code}` : null;
    return { code, deepLink };
  });
}

/**
 * Привязывает chat_id клиента по коду (нажатие Start). Идемпотентна: повторный
 * вызов тем же кодом и chat_id возвращает status='already'; другой chat_id к
 * уже привязанному коду — status='used' (повторно не привязываем).
 *
 * @param {string} code Код из payload deep-link.
 * @param {string|number} chatId Идентификатор Telegram-чата (приводится к text).
 * @returns {Promise<{status: string, clientId?: string}>} Итог привязки:
 *   linked|already|used|expired|unknown.
 */
export async function linkByCode(code, chatId) {
  const chat = String(chatId);
  return withTransaction(async (db) => {
    const { rows } = await db.query(
      'SELECT * FROM core.telegram_link_token WHERE code = $1 FOR UPDATE',
      [code],
    );
    const token = rows[0];
    if (!token) return { status: 'unknown' };

    if (token.status === 'linked') {
      return token.linked_chat_id === chat
        ? { status: 'already', clientId: token.client_id }
        : { status: 'used' };
    }

    if (token.expires_at && token.expires_at.getTime() < Date.now()) {
      await tokenModel.markExpired(db, token.id);
      return { status: 'expired' };
    }

    await db.query(
      'UPDATE core.client SET telegram_chat_id = $3 WHERE id = $1 AND master_id = $2',
      [token.client_id, token.master_id, chat],
    );
    await tokenModel.markLinked(db, token.id, chat);
    return { status: 'linked', clientId: token.client_id };
  });
}

/**
 * Проверяет, что chat_id принадлежит клиенту слота — подлинность callback
 * Подтвердить/Отменить. Мусорный (не-uuid) slotId не роняет бота: ошибка
 * приведения uuid (22P02) трактуется как «не владелец». Прочие ошибки БД
 * (например транзиентный сбой соединения) пробрасываются — иначе блип БД дал бы
 * легитимному владельцу ложный отказ в авторизации без следа в логе.
 *
 * @param {string} slotId Идентификатор слота.
 * @param {string|number} chatId Идентификатор Telegram-чата (приводится к text).
 * @returns {Promise<boolean>} true — chat_id владеет слотом.
 * @throws {Error} Ошибка БД, отличная от 22P02 (invalid uuid).
 */
export async function verifyChatOwnsSlot(slotId, chatId) {
  const chat = String(chatId);
  try {
    const { rows } = await pool.query(
      `SELECT c.telegram_chat_id
         FROM core.slot s
         JOIN core.client c ON c.id = s.client_id
        WHERE s.id = $1`,
      [slotId],
    );
    return rows.length > 0 && rows[0].telegram_chat_id === chat;
  } catch (err) {
    // Невалидный uuid — не владелец. Прочее — логируем (без PII) и пробрасываем,
    // чтобы транзиентный сбой БД не выдавал ложный отказ авторизации.
    if (err.code === '22P02') return false;
    console.error('Telegram: ошибка проверки владельца слота:', err.code ?? err.message);
    throw err;
  }
}
