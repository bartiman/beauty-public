/**
 * HTTP-помощники для тестов кабинета (клиенты, процедуры, слоты).
 *
 * Каждый мастер регистрируется с уникальным email и на свежем IP, чтобы не
 * упираться в rate-limit register. Поверх supertest-хелперов из http.js.
 */

import { call, sessionCookie } from './http.js';

let seq = 0;

/**
 * Регистрирует нового мастера и возвращает его cookie и профиль.
 *
 * @param {import('express').Express} app Экземпляр приложения.
 * @param {object} [opts] Параметры.
 * @param {string} [opts.timezone] IANA-таймзона мастера.
 * @returns {Promise<{cookie: string, master: object}>} Cookie сессии и профиль.
 */
export async function registerMaster(app, { timezone = 'Europe/Moscow' } = {}) {
  seq += 1;
  const res = await call(app, 'post', '/api/auth/register').send({
    name: `Мастер ${seq}`,
    email: `master-${seq}@example.com`,
    password: 'Sup3rSecret!',
    timezone,
  });
  if (res.status !== 201) {
    throw new Error(`registerMaster: ожидался 201, получено ${res.status}`);
  }
  return { cookie: sessionCookie(res), master: res.body.master };
}

/**
 * Создаёт клиента мастера и возвращает его карточку.
 *
 * @param {import('express').Express} app Экземпляр приложения.
 * @param {string} cookie Cookie сессии мастера.
 * @param {object} [overrides] Переопределения полей.
 * @returns {Promise<object>} Карточка созданного клиента.
 */
export async function createClient(app, cookie, overrides = {}) {
  const res = await call(app, 'post', '/api/clients')
    .set('Cookie', cookie)
    .send({ name: 'Клиент Тестовый', ...overrides });
  if (res.status !== 201) {
    throw new Error(`createClient: ожидался 201, получено ${res.status}`);
  }
  return res.body.client;
}

/**
 * Базовый payload создания слота.
 *
 * @param {object} [overrides] Переопределения полей.
 * @returns {object} Тело запроса POST /api/slots.
 */
export function slotPayload(overrides = {}) {
  return { starts_at: '2026-06-20T14:00', duration_minutes: 60, ...overrides };
}
