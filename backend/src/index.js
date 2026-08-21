import { createApp } from './app.js';
import { config } from './config/env.js';
import { closePool } from './db/pool.js';
import { purgeExpiredAuth } from './auth/maintenance.js';
import { startCascadeQueue, stopCascadeQueue } from './cascade/queue.js';
import { maybeStartTelegramBot } from './cascade/channels/telegram/bot.js';

const app = createApp();

// Экземпляр Telegram-бота (long-polling); создаётся при наличии токена.
let telegramBot = null;

// Слушаем на HOST:PORT из ENV (по умолчанию 0.0.0.0:8000),
// чтобы сервис был доступен извне контейнера/среды.
const server = app.listen(config.port, config.host, () => {
  console.log(`«Не забыл» backend слушает http://${config.host}:${config.port}`);
  startAuthCleanup();
  startCascade();
  startTelegramBot();
});

/**
 * Запускает очередь+крон каскада (pg-boss). Сбой запуска логируется, но не валит
 * сервис: HTTP API остаётся рабочим, напоминания просто не будут тикать, пока
 * очередь недоступна. Отключается флагом CASCADE_CRON_ENABLED=0 (multi-instance:
 * крон выносится во внешний планировщик).
 *
 * @returns {void}
 */
function startCascade() {
  if (!config.cascade.cronEnabled) return;
  startCascadeQueue().catch((err) => {
    console.error('Не удалось запустить очередь каскада (pg-boss):', err);
  });
}

/**
 * Запускает Telegram-бота (long-polling) через maybeStartTelegramBot: при
 * валидном токене и не в тестовом окружении. Невалидный/незаданный токен мягко
 * деградирует (логируется внутри, без значения токена). Сохраняет экземпляр бота
 * для graceful shutdown.
 *
 * @returns {void}
 */
function startTelegramBot() {
  const { bot } = maybeStartTelegramBot();
  if (bot) telegramBot = bot;
}

/**
 * Интервал фоновой очистки протухших auth-данных (мс). Дефолт — 1 час.
 */
const CLEANUP_INTERVAL_MS = Number.parseInt(process.env.CLEANUP_INTERVAL_MS ?? '', 10) || 3600000;

/**
 * Выполняет один прогон очистки протухших сессий/токенов и логирует итог.
 * Ошибки логируются, но не валят процесс.
 *
 * @returns {Promise<void>}
 */
async function runAuthCleanup() {
  try {
    const { sessions, tokens } = await purgeExpiredAuth();
    if (sessions || tokens) {
      console.log(`Очистка auth: удалено сессий=${sessions}, токенов=${tokens}`);
    }
  } catch (err) {
    console.error('Ошибка очистки auth-данных:', err);
  }
}

/**
 * Запускает лёгкий in-process планировщик очистки: один прогон при старте
 * и далее по таймеру. Таймер unref'ится, чтобы не держать event loop.
 *
 * In-process планировщик можно отключить через AUTH_CLEANUP_ENABLED=0
 * (или "false"). Это нужно для мульти-инстанс деплоя, где иначе каждый
 * инстанс гонял бы свою очистку — там чистку выносят в крон, вызывающий
 * `npm run purge:auth` (scripts/purge-expired-auth.js).
 *
 * @returns {void}
 */
function startAuthCleanup() {
  // В тестовом окружении планировщик не нужен (тесты вызывают purge напрямую).
  if (process.env.NODE_ENV === 'test') return;
  // Явное отключение для multi-instance деплоя (чистит внешний крон).
  const flag = process.env.AUTH_CLEANUP_ENABLED;
  if (flag === '0' || flag === 'false') return;
  void runAuthCleanup();
  setInterval(runAuthCleanup, CLEANUP_INTERVAL_MS).unref();
}

/**
 * Корректно завершает работу сервиса: перестаёт принимать соединения
 * и закрывает пул БД.
 *
 * @param {string} signal Имя полученного системного сигнала.
 * @returns {Promise<void>}
 */
async function shutdown(signal) {
  console.log(`Получен сигнал ${signal}, завершаем работу...`);
  server.close(async () => {
    // Останавливаем long-polling бота, затем очередь каскада, затем пул БД.
    if (telegramBot) telegramBot.stop();
    await stopCascadeQueue().catch((err) =>
      console.error('Ошибка остановки очереди каскада:', err),
    );
    await closePool();
    process.exit(0);
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
