import { apiClient } from './client.js';

/**
 * API слотов-записей кабинета (/api/slots).
 *
 * Время визита мастер задаёт в своей таймзоне как настенное (YYYY-MM-DDTHH:mm) —
 * backend сам переводит в UTC и вычисляет окончание по длительности. Выборка
 * диапазона полуоткрытая [from, to): для одного дня D передавайте from=D, to=D+1.
 */

/**
 * Возвращает слоты мастера, пересекающие диапазон [from, to).
 *
 * @param {string} from Начало диапазона (YYYY-MM-DD, настенная дата мастера).
 * @param {string} to   Конец диапазона (YYYY-MM-DD, исключительно).
 * @returns {Promise<Array<object>>} Слоты с полями client_name/procedure_name.
 */
export async function fetchSlots(from, to) {
  const { data } = await apiClient.get('/api/slots', { params: { from, to } });
  return data.slots;
}

/**
 * Создаёт слот-запись. Длительность задаётся duration_minutes ИЛИ процедурой.
 *
 * @param {{client_id: string, starts_at: string, duration_minutes?: number, procedure_id?: string}} payload Данные записи.
 * @returns {Promise<object>} Созданный слот.
 */
export async function createSlot(payload) {
  const { data } = await apiClient.post('/api/slots', payload);
  return data.slot;
}

/**
 * Переносит/изменяет слот (время и/или длительность/процедуру).
 *
 * @param {string} id Идентификатор слота.
 * @param {{starts_at?: string, duration_minutes?: number, procedure_id?: (string|null)}} patch Изменения.
 * @returns {Promise<object>} Обновлённый слот.
 */
export async function updateSlot(id, patch) {
  const { data } = await apiClient.patch(`/api/slots/${id}`, patch);
  return data.slot;
}

/**
 * Отменяет запись (освобождает время, гасит каскад напоминаний).
 *
 * @param {string} id Идентификатор слота.
 * @returns {Promise<object>} Слот в статусе cancelled.
 */
export async function cancelSlot(id) {
  const { data } = await apiClient.post(`/api/slots/${id}/cancel`);
  return data.slot;
}

/**
 * Проставляет ручной исход визита мастером.
 *
 * @param {string} id Идентификатор слота.
 * @param {'completed'|'no_show'} outcome Исход.
 * @returns {Promise<object>} Слот в терминальном статусе.
 */
export async function setSlotOutcome(id, outcome) {
  const { data } = await apiClient.post(`/api/slots/${id}/outcome`, { outcome });
  return data.slot;
}
