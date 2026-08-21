/**
 * Telegram-бот: разбор апдейтов и long-polling (§5.5, §10).
 *
 * Обрабатывает два сценария: deep-link привязку (/start <code> → linkByCode) и
 * ответы клиента по inline-кнопкам (callback confirm:/cancel: → recordResponse
 * движка каскада). Подлинность callback проверяется по владельцу слота, чтобы
 * чужой chat не мог подтвердить/отменить визит. Зависимости инъецируются —
 * в тестах подменяются фейками (транспорт без сети, реальная БД).
 *
 * Токен бота нигде не логируется: бот работает только через транспорт, который
 * хранит токен приватно.
 */

import { config } from '../../../config/env.js';
import * as defaultLinkService from '../../../services/telegramLinkService.js';
import { recordClientResponse } from '../../../services/cascadeService.js';
import { HttpTelegramTransport } from './transport.js';

// Разбор callback_data: confirm:<slotId> / cancel:<slotId>.
const CALLBACK_RE = /^(confirm|cancel):(.+)$/;

// Коды Bot API, означающие невалидный токен: ретрай бесполезен, бот останавливается.
const FATAL_API_CODES = new Set([401, 404]);

// Формат токена бота: <id из 6+ цифр>:<auth-часть 30+ символов [A-Za-z0-9_-]>.
const TELEGRAM_TOKEN_RE = /^\d{6,}:[A-Za-z0-9_-]{30,}$/;

// Тексты ответов пользователю по итогу привязки.
const LINK_REPLIES = {
  linked: 'Готово, вы привязаны к напоминаниям.',
  already: 'Готово, вы привязаны к напоминаниям.',
  expired: 'Ссылка устарела, попросите мастера новую.',
  unknown: 'Ссылка недействительна.',
  used: 'Ссылка недействительна.',
};

const GREETING =
  'Здравствуйте! Чтобы получать напоминания о записи, откройте персональную ' +
  'ссылку, которую дал вам мастер.';

/**
 * Создаёт бота с инъецированными зависимостями.
 *
 * @param {object} deps Зависимости.
 * @param {import('./transport.js').TelegramTransport} deps.transport Транспорт Bot API.
 * @param {object} [deps.linkService] Сервис привязки (telegramLinkService).
 * @param {Function} [deps.recordResponse] Запись ответа клиента (cascadeService).
 * @param {number} [deps.pollTimeoutSeconds] Таймаут long-poll (сек).
 * @param {Function} [deps.sleep] Пауза (мс) — инъектируется в тестах.
 * @param {number} [deps.maxConsecutiveFailures] Порог подряд идущих сбоев до остановки.
 *   Нечисловое/неположительное значение (например, из битого ENV) нормализуется в дефолт 10.
 * @param {number} [deps.backoffBaseMs] База экспоненциального бэкоффа (мс).
 * @param {number} [deps.backoffMaxMs] Потолок бэкоффа (мс).
 * @returns {{processUpdate: Function, startPolling: Function, stop: Function}} Бот.
 */
export function createTelegramBot({
  transport,
  linkService = defaultLinkService,
  recordResponse = recordClientResponse,
  pollTimeoutSeconds = config.telegram.pollTimeoutSeconds,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  maxConsecutiveFailures = config.telegram.maxPollFailures,
  backoffBaseMs = 1000,
  backoffMaxMs = 30000,
}) {
  let running = false;

  // Нормализуем порог: NaN/<=0 (битый ENV TELEGRAM_MAX_POLL_FAILURES) -> безопасный
  // дефолт 10, иначе failures > maxConsecutiveFailures всегда false -> бесконечный луп.
  const failureLimit =
    Number.isInteger(maxConsecutiveFailures) && maxConsecutiveFailures > 0 ? maxConsecutiveFailures : 10;

  /**
   * Обрабатывает апдейт /start: привязка по коду либо приветствие.
   *
   * @param {object} message Объект message апдейта.
   * @returns {Promise<void>}
   */
  async function handleStart(message) {
    const chatId = message.chat.id;
    const payload = message.text.slice('/start'.length).trim();
    if (!payload) {
      await transport.sendMessage({ chatId, text: GREETING });
      return;
    }
    const res = await linkService.linkByCode(payload, String(chatId));
    const text = LINK_REPLIES[res.status] ?? LINK_REPLIES.unknown;
    await transport.sendMessage({ chatId, text });
  }

  /**
   * Обрабатывает нажатие inline-кнопки: проверяет владельца слота и фиксирует
   * ответ клиента, затем гасит кнопки. Чужой chat получает alert без эффекта.
   *
   * @param {object} cq Объект callback_query апдейта.
   * @returns {Promise<void>}
   */
  async function handleCallback(cq) {
    const m = CALLBACK_RE.exec(cq.data ?? '');
    if (!m) {
      // Неизвестный формат — просто закрываем «часики» на кнопке.
      await transport.answerCallbackQuery({ callbackQueryId: cq.id });
      return;
    }
    const action = m[1];
    const slotId = m[2];

    // У старых callback_query Telegram опускает message. Без guard чтение
    // cq.message.* бросает, и кнопка остаётся неотвеченной — отвечаем явно.
    if (!cq.message) {
      await transport.answerCallbackQuery({
        callbackQueryId: cq.id,
        text: 'Сообщение устарело, откройте новое напоминание',
        showAlert: true,
      });
      return;
    }

    const chatId = cq.message.chat.id;
    const messageId = cq.message.message_id;

    let owns;
    try {
      owns = await linkService.verifyChatOwnsSlot(slotId, String(chatId));
    } catch {
      // Транзиентный сбой БД: не выдаём ложный «не для вас» и не фиксируем ответ,
      // но отвечаем на callback, иначе кнопка «крутится» до таймаута Telegram.
      // Причина уже залогирована в verifyChatOwnsSlot (без PII).
      await transport.answerCallbackQuery({
        callbackQueryId: cq.id,
        text: 'Временная ошибка, попробуйте позже',
        showAlert: true,
      });
      return;
    }
    if (!owns) {
      await transport.answerCallbackQuery({
        callbackQueryId: cq.id,
        text: 'Это напоминание не для вас',
        showAlert: true,
      });
      return;
    }

    const requested = action === 'confirm' ? 'confirmed' : 'cancelled';
    // recordClientResponse — first-answer-wins: при повторном/гоночном callback
    // он НЕ перезаписывает зафиксированный ответ и возвращает слот как есть.
    // Отвечаем по фактически сохранённому client_response, а не по нажатой
    // кнопке: иначе второй клик «Отменить» по уже подтверждённому слоту показал
    // бы клиенту «Визит отменён», хотя визит остаётся подтверждённым.
    const slot = await recordResponse(slotId, { response: requested, channel: 'telegram' });
    const effective = slot?.client_response === 'confirmed' || slot?.client_response === 'cancelled'
      ? slot.client_response
      : requested;
    await transport.answerCallbackQuery({
      callbackQueryId: cq.id,
      text: effective === 'confirmed' ? 'Визит подтверждён' : 'Визит отменён',
    });
    // Гасим кнопки; сбой редактирования не критичен (ответ уже зафиксирован).
    try {
      await transport.editMessageReplyMarkup({ chatId, messageId, replyMarkup: { inline_keyboard: [] } });
    } catch (err) {
      console.error('Telegram: не удалось погасить кнопки:', err.message);
    }
  }

  /**
   * Разбирает один апдейт. Любые исключения перехватываются и логируются
   * кратко (без токена), чтобы один битый апдейт не ронял поллинг.
   *
   * @param {object} update Апдейт Telegram (message | callback_query).
   * @returns {Promise<void>}
   */
  async function processUpdate(update) {
    try {
      if (update.message && typeof update.message.text === 'string' && update.message.text.startsWith('/start')) {
        await handleStart(update.message);
      } else if (update.callback_query) {
        await handleCallback(update.callback_query);
      }
    } catch (err) {
      console.error('Telegram: ошибка обработки апдейта:', err.message);
    }
  }

  /**
   * Экспоненциальный бэкофф для n-го подряд сбоя (n>=1), ограниченный потолком.
   *
   * @param {number} n Номер подряд идущего сбоя.
   * @returns {number} Пауза в миллисекундах.
   */
  function backoff(n) {
    return Math.min(backoffMaxMs, backoffBaseMs * 2 ** (n - 1));
  }

  /**
   * Запускает цикл long-polling с мягкой деградацией. Невалидный токен (Bot API
   * 401/404) останавливает бота сразу — ретрай бесполезен. Сетевые сбои и прочие
   * ошибки API копят счётчик подряд идущих неудач: пауза по экспоненциальному
   * бэкоффу (или parameters.retry_after для 429), а после исчерпания лимита
   * попыток цикл останавливается — без бесконечного fetch-лупа, держащего процесс.
   *
   * @returns {Promise<void>}
   */
  async function startPolling() {
    running = true;
    let offset;
    let failures = 0;
    while (running) {
      try {
        const res = await transport.getUpdates({
          offset,
          timeoutSeconds: pollTimeoutSeconds,
          allowedUpdates: ['message', 'callback_query'],
        });
        if (res && res.ok && Array.isArray(res.result)) {
          failures = 0;
          for (const upd of res.result) {
            await processUpdate(upd);
            offset = upd.update_id + 1;
          }
          continue;
        }
        // res.ok === false: ошибка уровня Bot API (JSON, не throw).
        if (FATAL_API_CODES.has(res.error_code)) {
          console.warn(`telegram-бот остановлен: невалидный токен (Bot API ${res.error_code})`);
          running = false;
          break;
        }
        failures += 1;
        if (failures > failureLimit) {
          console.warn(
            `telegram-бот остановлен: long-polling недоступен после ${failureLimit} попыток`,
          );
          running = false;
          break;
        }
        await sleep(res?.parameters?.retry_after ? res.parameters.retry_after * 1000 : backoff(failures));
      } catch (err) {
        console.error('Telegram: сбой long-polling:', err.message);
        failures += 1;
        if (failures > failureLimit) {
          console.warn(
            `telegram-бот остановлен: long-polling недоступен после ${failureLimit} попыток`,
          );
          running = false;
          break;
        }
        await sleep(backoff(failures));
      }
    }
  }

  /**
   * Останавливает цикл long-polling (после текущей итерации).
   *
   * @returns {void}
   */
  function stop() {
    running = false;
  }

  return { processUpdate, startPolling, stop };
}

/**
 * Проверяет, что строка похожа на валидный токен Telegram-бота
 * (<id из 6+ цифр>:<auth 30+ символов [A-Za-z0-9_-]>). Отсекает пустые значения,
 * плейсхолдеры и заведомо короткие токены, чтобы не запускать бесполезный polling.
 *
 * @param {string} token Кандидат в токены (значение TELEGRAM_BOT_TOKEN).
 * @returns {boolean} true, если формат корректен.
 */
export function isValidTelegramToken(token) {
  if (typeof token !== 'string') return false;
  return TELEGRAM_TOKEN_RE.test(token.trim());
}

/**
 * Запускает Telegram-бота только при валидном токене и не в тестовом окружении.
 * Иначе мягко деградирует: логирует причину (без значения токена) и не создаёт
 * транспорт. Так невалидный/плейсхолдерный токен не запускает бесконечный polling.
 *
 * @param {object} [opts] Опции (инъектируются в тестах).
 * @param {string} [opts.token] Токен бота (по умолчанию из config).
 * @param {string} [opts.nodeEnv] Окружение (по умолчанию из config).
 * @param {Function} [opts.createTransport] Фабрика транспорта по токену.
 * @param {object} [opts.logger] Логгер (по умолчанию console).
 * @returns {{started: boolean, reason?: string, bot?: object}} Итог запуска.
 */
export function maybeStartTelegramBot({
  token = config.telegramBotToken,
  nodeEnv = config.nodeEnv,
  createTransport = (t) => new HttpTelegramTransport(t),
  logger = console,
} = {}) {
  if (nodeEnv === 'test') {
    return { started: false, reason: 'test-env' };
  }
  if (!isValidTelegramToken(token)) {
    if (typeof token !== 'string' || token.trim() === '') {
      logger.warn('telegram-бот отключён: токен не задан');
    } else {
      logger.warn('telegram-бот отключён: некорректный TELEGRAM_BOT_TOKEN');
    }
    return { started: false, reason: 'invalid-token' };
  }
  const bot = createTelegramBot({ transport: createTransport(token) });
  bot.startPolling().catch((err) => logger.error('Сбой Telegram long-polling:', err.message));
  return { started: true, bot };
}
