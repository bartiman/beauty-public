import { apiClient } from './client.js';

/**
 * API конфигурации каскада напоминаний (/api/cascade).
 *
 * ВАЖНО про контракт (асимметрия GET/PUT):
 *  - GET отдаёт ВЛОЖЕННО: `{ settings: {fallback_*}, steps: [...] }`.
 *  - PUT ждёт ПЛОСКИЙ payload: `{ fallback_enabled, fallback_offset_minutes,
 *    fallback_channel, steps: [...] }`.
 * Чтобы экран работал с единой вложенной формой, saveCascade принимает тот же
 * вложенный вид, что отдаёт fetchCascade, и сам разворачивает settings в плоские
 * поля перед отправкой.
 */

/**
 * Загружает текущую конфигурацию каскада мастера.
 *
 * @returns {Promise<{settings: object, steps: Array<object>}>} Настройки fallback и ступени по порядку.
 */
export async function fetchCascade() {
  const { data } = await apiClient.get('/api/cascade');
  return data;
}

/**
 * Сохраняет конфигурацию каскада. Принимает вложенный вид `{settings, steps}`
 * и разворачивает settings в плоские fallback-поля под контракт PUT.
 *
 * @param {{settings: {fallback_enabled: boolean, fallback_offset_minutes: number, fallback_channel: string}, steps: Array<object>}} config Конфигурация.
 * @returns {Promise<{settings: object, steps: Array<object>}>} Применённая конфигурация (как её вернул backend).
 */
export async function saveCascade({ settings, steps }) {
  const payload = {
    fallback_enabled: settings.fallback_enabled,
    fallback_offset_minutes: settings.fallback_offset_minutes,
    fallback_channel: settings.fallback_channel,
    steps,
  };
  const { data } = await apiClient.put('/api/cascade', payload);
  return data;
}
