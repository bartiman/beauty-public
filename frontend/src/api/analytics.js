import { apiClient } from './client.js';

/**
 * API аналитики кабинета мастера.
 *
 * Все запросы идут с `withCredentials: true`, потому что сессия мастера
 * хранится в cookie `nz_session`. Диапазон периода — настенные даты в
 * таймзоне мастера, интервал полуоткрытый [from, to).
 */

/**
 * Запрашивает сводку по визитам за период.
 *
 * @param {string} from Начало периода 'YYYY-MM-DD' (включительно).
 * @param {string} to   Конец периода 'YYYY-MM-DD' (исключительно).
 * @returns {Promise<{total: number, completed: number, no_show: number, cancelled: number, confirmed: number, scheduled: number, confirmed_rate: (number|null)}>} Сводка.
 */
export async function fetchSummary(from, to) {
  const { data } = await apiClient.get('/api/analytics/summary', {
    params: { from, to },
    withCredentials: true,
  });
  return data;
}

/**
 * Запрашивает временной ряд доходимости за период.
 *
 * @param {string} from        Начало периода 'YYYY-MM-DD' (включительно).
 * @param {string} to          Конец периода 'YYYY-MM-DD' (исключительно).
 * @param {string} granularity Гранулярность агрегации (по умолчанию 'day').
 * @returns {Promise<{granularity: string, points: Array<{day: string, completed: number, no_show: number, total: number}>}>} Ряд точек.
 */
export async function fetchTimeseries(from, to, granularity = 'day') {
  const { data } = await apiClient.get('/api/analytics/timeseries', {
    params: { from, to, granularity },
    withCredentials: true,
  });
  return data;
}

/**
 * Запрашивает лог отправок напоминаний за период.
 *
 * @param {string} from Начало периода 'YYYY-MM-DD' (включительно).
 * @param {string} to   Конец периода 'YYYY-MM-DD' (исключительно).
 * @param {{channel?: string, limit?: number, offset?: number}} [opts] Фильтр канала и пагинация.
 * @returns {Promise<{messages: Array<object>, total: number, limit: number, offset: number, counts: {total: number, byChannel: {telegram: number, email: number, sms: number}}}>} Лог и счётчики.
 */
export async function fetchMessages(from, to, { channel, limit = 50, offset = 0 } = {}) {
  const params = { from, to, limit, offset };
  if (channel) {
    params.channel = channel;
  }
  const { data } = await apiClient.get('/api/analytics/messages', {
    params,
    withCredentials: true,
  });
  return data;
}
