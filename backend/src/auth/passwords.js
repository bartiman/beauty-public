/**
 * Хэширование и проверка паролей (Argon2id).
 *
 * Содержит фиксированный dummy-хэш для защиты от timing-атак: при входе с
 * несуществующим email всё равно выполняется verify против dummy, чтобы время
 * ответа не зависело от наличия пользователя.
 */

import argon2 from 'argon2';

/**
 * Предвычисленный argon2id-хэш случайной строки. Используется как заглушка
 * при verify для несуществующих пользователей (выравнивание времени ответа).
 */
const DUMMY_HASH =
  '$argon2id$v=19$m=65536,t=3,p=4$7Rujt3H68vxnHx5ZJ1RleA$nuYoOLk+KYigabcP3VD1KL3NiHyAaCBLCQsNwaOssjY';

/**
 * Хэширует пароль алгоритмом Argon2id.
 *
 * @param {string} plain Пароль в открытом виде.
 * @returns {Promise<string>} Argon2id-хэш.
 */
export function hashPassword(plain) {
  return argon2.hash(plain, { type: argon2.argon2id });
}

/**
 * Проверяет пароль против хэша. Безопасна к null-хэшу (вернёт false, но
 * сначала прогонит dummy-verify для постоянного времени).
 *
 * @param {string|null} hash Сохранённый хэш или null (пользователь не найден).
 * @param {string} plain Введённый пароль.
 * @returns {Promise<boolean>} true — пароль верный.
 */
export async function verifyPassword(hash, plain) {
  const target = hash ?? DUMMY_HASH;
  try {
    const ok = await argon2.verify(target, plain);
    return hash ? ok : false;
  } catch {
    return false;
  }
}
