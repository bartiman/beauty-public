/**
 * Транспорт Telegram Bot API на нативном fetch (Node 22) — без сторонних
 * зависимостей. Вынесен за интерфейс TelegramTransport, чтобы канал и бот
 * зависели от контракта, а в тестах подменялись фейком (без сети).
 *
 * Токен бота хранится приватно и НЕ логируется: он попадает только в URL
 * запроса к api.telegram.org и никуда не выводится.
 */

/**
 * @typedef {Object} TelegramTransport Контракт транспорта Telegram Bot API.
 * @property {(p: {chatId: string|number, text: string, replyMarkup?: object}) => Promise<object>} sendMessage
 *   Отправка сообщения (с опциональной inline-клавиатурой).
 * @property {(p: {callbackQueryId: string, text?: string, showAlert?: boolean}) => Promise<object>} answerCallbackQuery
 *   Ответ на нажатие inline-кнопки (всплывающее уведомление/алерт).
 * @property {(p: {chatId: string|number, messageId: number, replyMarkup?: object}) => Promise<object>} editMessageReplyMarkup
 *   Замена inline-клавиатуры сообщения (гашение кнопок — пустой inline_keyboard).
 * @property {(p: {offset?: number, timeoutSeconds?: number, allowedUpdates?: Array<string>}) => Promise<object>} getUpdates
 *   Получение апдейтов (long-polling).
 */

const API_BASE = 'https://api.telegram.org';

/**
 * Транспорт поверх HTTP к Telegram Bot API.
 */
export class HttpTelegramTransport {
  /**
   * @param {string} token Токен бота (из ENV TELEGRAM_BOT_TOKEN). Хранится
   *   приватно, не логируется.
   */
  constructor(token) {
    // Приватное поле: токен не выводится ни в логи, ни в ошибки.
    this.#token = token;
  }

  /** @type {string} */
  #token;

  /**
   * Выполняет вызов метода Bot API: POST JSON, разбор JSON-ответа. Сетевые
   * ошибки fetch пробрасываются вызывающему (канал/бот их обрабатывают).
   *
   * @param {string} method Имя метода Bot API (sendMessage, getUpdates, ...).
   * @param {object} params Тело запроса (snake_case-поля Bot API).
   * @returns {Promise<object>} Распарсенный ответ {ok, result|error_code, description}.
   */
  async #call(method, params) {
    const response = await fetch(`${API_BASE}/bot${this.#token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    return response.json();
  }

  /**
   * Отправляет текстовое сообщение, опционально с inline-клавиатурой.
   *
   * @param {object} p Параметры.
   * @param {string|number} p.chatId Идентификатор чата.
   * @param {string} p.text Текст сообщения.
   * @param {object} [p.replyMarkup] Разметка кнопок (inline_keyboard).
   * @returns {Promise<object>} Ответ Bot API.
   */
  async sendMessage({ chatId, text, replyMarkup }) {
    return this.#call('sendMessage', { chat_id: chatId, text, reply_markup: replyMarkup });
  }

  /**
   * Отвечает на нажатие inline-кнопки (всплывающее уведомление/алерт).
   *
   * @param {object} p Параметры.
   * @param {string} p.callbackQueryId Идентификатор callback_query.
   * @param {string} [p.text] Текст уведомления.
   * @param {boolean} [p.showAlert] Показать модальный alert вместо тоста.
   * @returns {Promise<object>} Ответ Bot API.
   */
  async answerCallbackQuery({ callbackQueryId, text, showAlert }) {
    return this.#call('answerCallbackQuery', {
      callback_query_id: callbackQueryId,
      text,
      show_alert: showAlert,
    });
  }

  /**
   * Заменяет inline-клавиатуру сообщения (для гашения кнопок — пустую).
   *
   * @param {object} p Параметры.
   * @param {string|number} p.chatId Идентификатор чата.
   * @param {number} p.messageId Идентификатор сообщения.
   * @param {object} [p.replyMarkup] Новая разметка (например {inline_keyboard:[]}).
   * @returns {Promise<object>} Ответ Bot API.
   */
  async editMessageReplyMarkup({ chatId, messageId, replyMarkup }) {
    return this.#call('editMessageReplyMarkup', {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: replyMarkup,
    });
  }

  /**
   * Получает апдейты (long-polling).
   *
   * @param {object} p Параметры.
   * @param {number} [p.offset] Идентификатор первого ожидаемого апдейта.
   * @param {number} [p.timeoutSeconds] Таймаут long-poll (сек).
   * @param {Array<string>} [p.allowedUpdates] Типы апдейтов (message, callback_query).
   * @returns {Promise<object>} Ответ Bot API {ok, result}.
   */
  async getUpdates({ offset, timeoutSeconds, allowedUpdates }) {
    return this.#call('getUpdates', {
      offset,
      timeout: timeoutSeconds,
      allowed_updates: allowedUpdates,
    });
  }
}
