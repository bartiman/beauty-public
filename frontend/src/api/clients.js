import { apiClient } from './client.js';

/**
 * API карточек клиентов кабинета (/api/clients).
 *
 * Все запросы изолированы по сессии мастера. Карточка клиента (GET по id)
 * возвращает клиента вместе с историей его слотов в поле `slots`.
 */

/**
 * Возвращает список клиентов мастера (отсортирован по имени).
 *
 * @returns {Promise<Array<object>>} Клиенты мастера.
 */
export async function fetchClients() {
  const { data } = await apiClient.get('/api/clients');
  return data.clients;
}

/**
 * Возвращает карточку клиента с историей визитов.
 *
 * @param {string} id Идентификатор клиента.
 * @returns {Promise<object>} Клиент с полем slots (история визитов).
 */
export async function fetchClient(id) {
  const { data } = await apiClient.get(`/api/clients/${id}`);
  return data.client;
}

/**
 * Создаёт клиента мастера.
 *
 * @param {{name: string, phone?: string, email?: string, telegram_username?: string, preferred_channel?: string}} payload Данные клиента.
 * @returns {Promise<object>} Созданный клиент.
 */
export async function createClient(payload) {
  const { data } = await apiClient.post('/api/clients', payload);
  return data.client;
}

/**
 * Обновляет карточку клиента. Явный null в PII-полях затирает значение (152-ФЗ).
 *
 * @param {string} id Идентификатор клиента.
 * @param {object} patch Изменяемые поля (передаются только присутствующие).
 * @returns {Promise<object>} Обновлённый клиент.
 */
export async function updateClient(id, patch) {
  const { data } = await apiClient.patch(`/api/clients/${id}`, patch);
  return data.client;
}
