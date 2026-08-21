import dotenv from 'dotenv';

// Загружаем переменные из .env (если файл есть). В docker/prod переменные
// приходят из окружения напрямую — dotenv их не перетирает.
dotenv.config();

/**
 * Возвращает обязательную переменную окружения.
 * Падает с понятной ошибкой, если переменная не задана.
 *
 * @param {string} name Имя переменной окружения.
 * @returns {string} Значение переменной.
 * @throws {Error} Если переменная отсутствует или пуста.
 */
function required(name) {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `Отсутствует обязательная переменная окружения ${name}. ` +
        'Скопируйте .env.example в .env и заполните значения.',
    );
  }
  return value;
}

/**
 * Возвращает необязательную переменную окружения со значением по умолчанию.
 *
 * @param {string} name Имя переменной окружения.
 * @param {string} fallback Значение по умолчанию.
 * @returns {string} Значение переменной либо fallback.
 */
function optional(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

/**
 * Валидированная конфигурация приложения, собранная из ENV.
 * Все секреты читаются исключительно из окружения, ничего не хардкодим.
 */
export const config = {
  // Подключение к отдельной БД ne_zabyl (НЕ к базе dev).
  databaseUrl: required('DATABASE_URL'),
  // HTTP-сервер backend.
  port: Number.parseInt(optional('PORT', '8000'), 10),
  host: optional('HOST', '0.0.0.0'),
  nodeEnv: optional('NODE_ENV', 'development'),
  // Каналы доставки (задел; бизнес-логика в каркасе не реализуется).
  telegramBotToken: optional('TELEGRAM_BOT_TOKEN', ''),
  // Telegram-канал каскада: имя бота для deep-link, таймаут long-poll, срок
  // жизни кода привязки. Сам токен бота — отдельно (telegramBotToken).
  telegram: {
    botUsername: optional('TELEGRAM_BOT_USERNAME', ''),
    pollTimeoutSeconds: Number.parseInt(optional('TELEGRAM_POLL_TIMEOUT_SECONDS', '30'), 10),
    linkTtlMinutes: Number.parseInt(optional('TELEGRAM_LINK_TTL_MINUTES', '10080'), 10),
    // Сколько подряд сбоев long-polling допускаем до остановки бота (мягкая
    // деградация: не держим процесс живым бесконечным fetch-лупом).
    maxPollFailures: Number.parseInt(optional('TELEGRAM_MAX_POLL_FAILURES', '10'), 10),
  },
  // Провайдер email-канала: smtp (дефолт) | api (внешний HTTP-API РФ, задел v2).
  emailProvider: optional('EMAIL_PROVIDER', 'smtp'),
  smtp: {
    host: optional('SMTP_HOST', ''),
    port: optional('SMTP_PORT', ''),
    user: optional('SMTP_USER', ''),
    password: optional('SMTP_PASSWORD', ''),
    from: optional('SMTP_FROM', ''),
    secure: optional('SMTP_SECURE', '') === 'true',
    // Таймаут отправки (мс) — анти-залипание slot-лока под отправкой (§3).
    timeoutMs: Number.parseInt(optional('SMTP_TIMEOUT_MS', '10000'), 10),
  },
  smsApiKey: optional('SMS_API_KEY', ''),
  // Домен backend для одноразовых ссылок /r/<token> (НЕ appBaseUrl — тот ведёт
  // на фронт; здесь нужен публичный URL backend, обслуживающего /r/*).
  publicLinkBaseUrl: optional('PUBLIC_LINK_BASE_URL', 'http://localhost:8000'),
  // Движок каскада: батч тика, бюджет ретраев и задержка, расписание крона.
  cascade: {
    batchSize: Number.parseInt(optional('CASCADE_BATCH_SIZE', '100'), 10),
    maxAttempts: Number.parseInt(optional('CASCADE_MAX_ATTEMPTS', '3'), 10),
    retryDelaySeconds: Number.parseInt(optional('CASCADE_RETRY_DELAY_SECONDS', '60'), 10),
    // Lease для зависших ступеней: processing, не финализированный дольше этого
    // срока (упавший/убитый воркер), возвращается в обработку следующим тиком.
    leaseSeconds: Number.parseInt(optional('CASCADE_LEASE_SECONDS', '300'), 10),
    // Крон-тик каскада (pg-boss schedule). Раз в минуту по умолчанию.
    tickCron: optional('CASCADE_TICK_CRON', '* * * * *'),
    // Фоновый крон можно отключить (multi-instance: вынести во внешний крон).
    cronEnabled:
      optional('CASCADE_CRON_ENABLED', '1') !== '0' &&
      optional('CASCADE_CRON_ENABLED', '1') !== 'false',
  },
  // Авто-вывод attendance (C3, §10). Безопасный дефолт §10 — оставить мастеру
  // время на ручной исход: confirmed-слот авто-засчитывается «пришёл» только
  // если визит закончился раньше чем (now - grace). 24ч по умолчанию.
  attendance: {
    autoCompleteGraceHours: Number.parseInt(
      optional('ATTENDANCE_AUTO_COMPLETE_GRACE_HOURS', '24'),
      10,
    ),
  },
  // Разрешённые origin для CORS (фронт). Список через запятую -> массив.
  corsOrigin: optional('CORS_ORIGIN', 'http://localhost:8001')
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0),
};
