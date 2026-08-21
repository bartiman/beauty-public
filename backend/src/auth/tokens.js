/**
 * Генерация и хэширование одноразовых токенов (reset/verify) и токенов сессий.
 *
 * Наружу (в cookie/ссылку) уходит сырой токен (base64url, 32 байта энтропии),
 * в БД хранится только его sha256-хэш (hex). Это исключает компрометацию при
 * утечке БД и не требует обратимого шифрования.
 */

import { randomBytes, createHash } from 'node:crypto';

/**
 * Генерирует криптостойкий сырой токен.
 *
 * @returns {string} Токен в кодировке base64url (32 байта энтропии).
 */
export function generateToken() {
  return randomBytes(32).toString('base64url');
}

/**
 * Вычисляет sha256-хэш токена (hex) для хранения/поиска в БД.
 *
 * @param {string} token Сырой токен.
 * @returns {string} Hex-строка sha256-хэша.
 */
export function hashToken(token) {
  return createHash('sha256').update(token).digest('hex');
}
