/**
 * Абстракция канала доставки (§9).
 *
 * Движок каскада не знает реализаций каналов — он работает только через этот
 * контракт. Конкретные драйверы (Telegram через grammY — задача yut, Email
 * через nodemailer — задача iid, SMS — задел v2) подключаются к реестру
 * каналов, реализуя тот же интерфейс, без изменений в движке.
 */

/**
 * @typedef {Object} OutboundMessage Снимок сообщения к отправке.
 * @property {'telegram'|'email'|'sms'} channel Канал доставки.
 * @property {string} recipient Получатель: chat_id | email | phone.
 * @property {string} [subject] Тема (email).
 * @property {string} body Текст сообщения.
 * @property {Array<{action:'confirm'|'cancel', url?:string, callbackData?:string}>} [actions]
 *   Действия Подтвердить/Отменить (кнопки/ссылки). Для информационных
 *   сообщений мастеру — пустой массив.
 * @property {{slotId:string, notificationId:string, masterId:string}} meta
 *   Служебные идентификаторы (не отправляются клиенту).
 */

/**
 * @typedef {Object} DeliveryResult Результат попытки доставки.
 * @property {'sent'|'failed'} status Итог: отправлено или ошибка.
 * @property {string} [providerMessageId] Идентификатор сообщения у провайдера.
 * @property {string} [error] Текст ошибки (при status='failed').
 * @property {boolean} [permanent] Перманентная ошибка (не ретраить).
 */

/**
 * Базовый интерфейс канала доставки. Реализации обязаны переопределить методы.
 */
export class Channel {
  /**
   * Доступен ли канал для получателя (есть ли валидный адрес/идентификатор).
   *
   * @param {string|null|undefined} recipient Получатель.
   * @returns {boolean} true — каналом можно доставить этому получателю.
   */
  // eslint-disable-next-line no-unused-vars
  canDeliver(recipient) {
    throw new Error('Channel.canDeliver не реализован');
  }

  /**
   * Отправляет сообщение через канал.
   *
   * Второй аргумент context передаётся движком (dispatchNotification) и несёт
   * tx-executor (context.db) — клиент той же транзакции dispatch. Он нужен
   * каналам, которым требуется писать в БД в момент отправки в той же
   * транзакции (EmailChannel минтит одноразовые токены под slot-локом —
   * анти-deadlock §3). Каналы, которым tx не нужен (Telegram/Stub), второй
   * аргумент игнорируют.
   *
   * @param {OutboundMessage} message Сообщение к отправке.
   * @param {{db?: import('pg').ClientBase}} [context] Контекст отправки (tx-executor).
   * @returns {Promise<DeliveryResult>} Результат доставки.
   */
  // eslint-disable-next-line no-unused-vars
  async send(message, context) {
    throw new Error('Channel.send не реализован');
  }
}
