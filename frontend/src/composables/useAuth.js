import { reactive } from 'vue';
import * as authApi from '../api/auth.js';

/**
 * Глобальное состояние авторизации мастера (модульный singleton).
 *
 * `master` — публичный профиль текущего мастера (id, name, email, timezone,
 * email_verified) либо null, если сессии нет. Состояние реактивно и общее для
 * всех компонентов, которые вызывают useAuth(): гейт в App.vue, шапка кабинета,
 * модалка настроек.
 */
const state = reactive({
  /** Профиль текущего мастера либо null. */
  master: null,
});

/**
 * Доступ к состоянию авторизации и действиям над сессией.
 *
 * @returns {{state: object, setMaster: Function, loadSession: Function, logout: Function}} Состояние и действия.
 */
export function useAuth() {
  /**
   * Устанавливает текущего мастера (после login/register/обновления профиля).
   *
   * @param {object|null} master Профиль мастера либо null.
   * @returns {void}
   */
  function setMaster(master) {
    state.master = master;
  }

  /**
   * Восстанавливает сессию при загрузке SPA: запрашивает профиль по cookie.
   *
   * @returns {Promise<object|null>} Профиль мастера либо null (нет сессии).
   */
  async function loadSession() {
    const master = await authApi.fetchMe();
    state.master = master;
    return master;
  }

  /**
   * Завершает сессию на сервере и очищает состояние локально. Локальная очистка
   * выполняется даже при сетевом сбое logout — пользователь должен выйти из UI.
   *
   * @returns {Promise<void>}
   */
  async function logout() {
    try {
      await authApi.logout();
    } finally {
      state.master = null;
    }
  }

  return { state, setMaster, loadSession, logout };
}
