/**
 * Глобальная преднастройка тестового окружения.
 *
 * Загружается через `node --test --import ./test/setup.js` ДО графа модулей
 * приложения, поэтому переменные окружения здесь выставляются раньше, чем
 * `src/db/pool.js` создаст пул соединений. Это гарантирует, что весь код
 * тестов работает с отдельной тестовой БД, а не с dev/prod.
 *
 * Секреты не хардкодятся: значения берутся из ENV, дефолты — безопасные
 * локальные заглушки исключительно для тестового прогона.
 */

process.env.NODE_ENV = 'test';

// Тестовая БД (по умолчанию — отдельная база ne_zabyl_test на dev-хосте).
const testDbUrl =
  process.env.TEST_DATABASE_URL ?? 'postgres://dev:dev@db:5432/ne_zabyl_test';
process.env.DATABASE_URL = testDbUrl;

// Секрет сессий и базовый URL — тестовые заглушки (не для прода).
process.env.SESSION_SECRET ??= 'test-session-secret-not-for-production';
process.env.APP_BASE_URL ??= 'http://localhost:5173';

// Доверяем X-Forwarded-For в тестах: позволяет изолировать rate-limit по IP
// между независимыми тест-кейсами (каждый кейс шлёт свой IP).
process.env.TRUST_PROXY = '1';

// Низкие лимиты, чтобы тест на rate-limit срабатывал детерминированно.
// Остальные тесты используют уникальные IP и не превышают лимит.
process.env.RATE_LIMIT_LOGIN_MAX ??= '5';
process.env.RATE_LIMIT_LOGIN_WINDOW_MS ??= '900000';
process.env.RATE_LIMIT_FORGOT_MAX ??= '5';
process.env.RATE_LIMIT_FORGOT_WINDOW_MS ??= '900000';
process.env.RATE_LIMIT_REGISTER_MAX ??= '5';
process.env.RATE_LIMIT_REGISTER_WINDOW_MS ??= '900000';
process.env.RATE_LIMIT_RESET_MAX ??= '5';
process.env.RATE_LIMIT_RESET_WINDOW_MS ??= '900000';
