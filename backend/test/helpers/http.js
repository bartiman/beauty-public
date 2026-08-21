/**
 * HTTP-помощники для тестов аутентификации поверх supertest.
 *
 * Каждому тест-кейсу выдаётся уникальный IP (через X-Forwarded-For), чтобы
 * rate-limit по IP не «протекал» между независимыми кейсами. Приложение в
 * тестах доверяет X-Forwarded-For (TRUST_PROXY=1).
 */

import request from 'supertest';

let ipCounter = 0;

/**
 * Возвращает уникальный тестовый IP-адрес для изоляции rate-limit.
 *
 * @returns {string} IP вида 10.<a>.<b>.<c>.
 */
export function nextIp() {
  ipCounter += 1;
  const a = Math.floor(ipCounter / 65536) % 256;
  const b = Math.floor(ipCounter / 256) % 256;
  const c = ipCounter % 256;
  return `10.${a}.${b}.${c}`;
}

/**
 * Создаёт supertest-запрос с зафиксированным исходным IP.
 *
 * @param {import('express').Express} app Экземпляр приложения.
 * @param {string} method HTTP-метод (post/get/patch/...).
 * @param {string} path Путь запроса.
 * @param {string} [ip] IP-адрес (по умолчанию — новый уникальный).
 * @returns {import('supertest').Test} Настроенный запрос supertest.
 */
export function call(app, method, path, ip = nextIp()) {
  return request(app)[method](path).set('X-Forwarded-For', ip);
}

/**
 * Извлекает значение cookie сессии (nz_session) из заголовков ответа.
 *
 * @param {import('supertest').Response} res Ответ supertest.
 * @returns {string|null} Строка cookie для повторной отправки либо null.
 */
export function sessionCookie(res) {
  const setCookie = res.headers['set-cookie'];
  if (!setCookie) return null;
  const cookie = setCookie.find((c) => c.startsWith('nz_session='));
  if (!cookie) return null;
  return cookie.split(';')[0];
}
