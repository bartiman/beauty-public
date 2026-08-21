/**
 * Настройки аутентификации из переменных окружения.
 *
 * Читает process.env напрямую с безопасными дефолтами. Секреты не хранятся в
 * коде — только в ENV. Cookie помечается Secure только в production.
 */

/**
 * Парсит целое из ENV с дефолтом.
 *
 * @param {string|undefined} value Значение переменной окружения.
 * @param {number} fallback Значение по умолчанию.
 * @returns {number} Целое число.
 */
function intEnv(value, fallback) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Признак production-окружения (для флага Secure у cookie). */
export const isProduction = process.env.NODE_ENV === 'production';

/** Имя cookie серверной сессии. */
export const SESSION_COOKIE = 'nz_session';

/** TTL сессии в миллисекундах (дефолт — 30 дней). */
export const sessionTtlMs = intEnv(process.env.SESSION_TTL_DAYS, 30) * DAY_MS;

/** TTL reset-токена в миллисекундах (дефолт — 1 час). */
export const resetTokenTtlMs = intEnv(process.env.RESET_TOKEN_TTL_MINUTES, 60) * MINUTE_MS;

/** TTL verify-токена в миллисекундах (дефолт — 24 часа). */
export const verifyTokenTtlMs = intEnv(process.env.VERIFY_TOKEN_TTL_MINUTES, 24 * 60) * MINUTE_MS;

/** Базовый URL фронтенда для ссылок в письмах. */
export const appBaseUrl = process.env.APP_BASE_URL ?? 'http://localhost:5173';

/** Параметры rate-limit для входа. */
export const loginRateLimit = {
  windowMs: intEnv(process.env.RATE_LIMIT_LOGIN_WINDOW_MS, 15 * MINUTE_MS),
  max: intEnv(process.env.RATE_LIMIT_LOGIN_MAX, 10),
};

/** Параметры rate-limit для запроса сброса пароля. */
export const forgotRateLimit = {
  windowMs: intEnv(process.env.RATE_LIMIT_FORGOT_WINDOW_MS, 15 * MINUTE_MS),
  max: intEnv(process.env.RATE_LIMIT_FORGOT_MAX, 5),
};

/**
 * Параметры rate-limit для регистрации. Лимит строгий: каждый запрос
 * прогоняет дорогой Argon2id-хэш, что делает endpoint вектором DoS.
 */
export const registerRateLimit = {
  windowMs: intEnv(process.env.RATE_LIMIT_REGISTER_WINDOW_MS, 15 * MINUTE_MS),
  max: intEnv(process.env.RATE_LIMIT_REGISTER_MAX, 10),
};

/** Параметры rate-limit для установки нового пароля по токену. */
export const resetRateLimit = {
  windowMs: intEnv(process.env.RATE_LIMIT_RESET_WINDOW_MS, 15 * MINUTE_MS),
  max: intEnv(process.env.RATE_LIMIT_RESET_MAX, 10),
};

/** Доверять заголовку X-Forwarded-For (за обратным прокси). */
export const trustProxy = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';
