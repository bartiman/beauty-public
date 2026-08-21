import axios from 'axios';

/**
 * HTTP-клиент для запросов к backend API.
 * baseURL берётся из ENV сборки (VITE_API_BASE_URL), чтобы адрес API не был
 * захардкожен и настраивался под среду.
 */
export const apiClient = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8000',
  timeout: 5000,
  // Сессия мастера хранится в httpOnly-cookie `nz_session`. Чтобы браузер слал
  // её на кросс-origin запросы к API (фронт и backend на разных портовых
  // origin), нужен withCredentials. Backend отвечает CORS credentials=true.
  withCredentials: true,
});

/**
 * Обработчик потери авторизации (401 на защищённом запросе). Регистрируется
 * корнем SPA (App.vue), который очищает состояние входа и переключает экран на
 * форму входа. До регистрации — no-op.
 *
 * @type {() => void}
 */
let unauthorizedHandler = () => {};

/**
 * Регистрирует обработчик истёкшей сессии (401 на защищённом запросе кабинета).
 *
 * @param {() => void} handler Колбэк выхода/возврата на экран входа.
 * @returns {void}
 */
export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = typeof handler === 'function' ? handler : () => {};
}

/**
 * Пред-авторизационные маршруты, для которых 401 — штатный ответ и НЕ означает
 * истёкшую сессию: вход (неверный пароль), регистрация, проверка сессии при
 * загрузке, запрос/сброс пароля, верификация email. Их 401 обрабатывают сами
 * экраны входа — запускать на нём редирект нельзя, иначе зацикливание.
 *
 * Прочие /api/auth/* (settings, logout) выполняются ПОД сессией: их 401 — это
 * протухшая сессия, и редирект на вход для них корректен, поэтому в список
 * исключений они не входят.
 */
const PREAUTH_PATHS = [
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/me',
  '/api/auth/password/forgot',
  '/api/auth/password/reset',
  '/api/auth/email/verify',
];

// Глобальный перехват 401: истёкшая cookie-сессия на защищённом запросе кабинета
// приводит к выходу и возврату на экран входа, а не к россыпи ошибок в UI.
// Пред-авторизационные запросы исключены (их 401 штатный). Ошибка пробрасывается
// дальше, чтобы вызывающий код (try/catch экранов) отработал как прежде.
apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const url = error?.config?.url ?? '';
    const isPreAuth = PREAUTH_PATHS.some((path) => url.includes(path));
    if (status === 401 && !isPreAuth) {
      unauthorizedHandler();
    }
    return Promise.reject(error);
  },
);

/**
 * Запрашивает у backend статус сервиса и соединения с БД.
 *
 * @returns {Promise<{status: string, db: string}>} Ответ эндпоинта /health.
 */
export async function fetchHealth() {
  const { data } = await apiClient.get('/health');
  return data;
}
