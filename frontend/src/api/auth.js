import { apiClient } from './client.js';

/**
 * API аутентификации мастера (/api/auth).
 *
 * Сессия — в httpOnly-cookie `nz_session` (выставляется backend на
 * register/login, гасится на logout). withCredentials включён глобально в
 * apiClient, поэтому отдельные запросы cookie не настраивают. Все ответы с
 * профилем мастера приходят в форме `{ master }`.
 */

/**
 * Регистрирует нового мастера и открывает сессию (cookie ставит backend).
 *
 * @param {{name: string, email: string, password: string, timezone?: string}} payload Данные регистрации.
 * @returns {Promise<object>} Публичный профиль мастера.
 */
export async function register(payload) {
  const { data } = await apiClient.post('/api/auth/register', payload);
  return data.master;
}

/**
 * Выполняет вход по email/паролю и открывает сессию.
 *
 * @param {{email: string, password: string}} payload Учётные данные.
 * @returns {Promise<object>} Публичный профиль мастера.
 */
export async function login(payload) {
  const { data } = await apiClient.post('/api/auth/login', payload);
  return data.master;
}

/**
 * Завершает текущую сессию мастера (гасит cookie на сервере).
 *
 * @returns {Promise<void>}
 */
export async function logout() {
  await apiClient.post('/api/auth/logout');
}

/**
 * Возвращает профиль текущего мастера по живой сессии или null, если сессии нет.
 * Используется при загрузке SPA для восстановления состояния входа.
 *
 * @returns {Promise<object|null>} Профиль мастера либо null (401 — не авторизован).
 */
export async function fetchMe() {
  try {
    const { data } = await apiClient.get('/api/auth/me');
    return data.master;
  } catch (err) {
    if (err?.response?.status === 401) {
      return null;
    }
    throw err;
  }
}

/**
 * Запрашивает письмо со ссылкой на сброс пароля (anti-enumeration: ответ всегда
 * одинаковый, существование email не раскрывается).
 *
 * @param {string} email Адрес для отправки ссылки.
 * @returns {Promise<void>}
 */
export async function forgotPassword(email) {
  await apiClient.post('/api/auth/password/forgot', { email });
}

/**
 * Устанавливает новый пароль по одноразовому токену из письма.
 *
 * @param {{token: string, password: string}} payload Токен и новый пароль.
 * @returns {Promise<void>}
 */
export async function resetPassword(payload) {
  await apiClient.post('/api/auth/password/reset', payload);
}

/**
 * Подтверждает email мастера по одноразовому токену из письма верификации.
 *
 * @param {string} token Токен подтверждения из ссылки `/verify?token=…`.
 * @returns {Promise<void>}
 */
export async function verifyEmail(token) {
  await apiClient.post('/api/auth/email/verify', { token });
}

/**
 * Обновляет профиль мастера (имя и/или таймзона).
 *
 * @param {{name?: string, timezone?: string}} patch Изменяемые поля.
 * @returns {Promise<object>} Обновлённый профиль мастера.
 */
export async function updateSettings(patch) {
  const { data } = await apiClient.patch('/api/auth/settings', patch);
  return data.master;
}
