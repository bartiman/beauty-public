import { apiClient } from './client.js';

/**
 * API процедур/услуг кабинета (/api/procedures).
 *
 * Изоляция по сессии мастера (cookie nz_session, withCredentials включён
 * глобально в apiClient). Длительность процедуры используется формой нового
 * визита для автоподстановки длительности слота.
 */

/**
 * Возвращает процедуры мастера (отсортированы по названию).
 *
 * @returns {Promise<Array<{id: string, name: string, duration_minutes: number, price: (number|null)}>>} Процедуры.
 */
export async function fetchProcedures() {
  const { data } = await apiClient.get('/api/procedures');
  return data.procedures;
}
