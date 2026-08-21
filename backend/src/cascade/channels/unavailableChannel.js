/**
 * Канал недоступной/несконфигурированной доставки.
 *
 * Представляет канал, для которого в текущей конфигурации нет рабочего драйвера:
 * Telegram без валидного токена, Email без провайдера, SMS (задел v2). В отличие
 * от имитации доставки этот канал НЕ возвращает фиктивный sent — его send честно
 * даёт failed, чтобы движок (cascadeService.dispatchNotification) зафиксировал
 * видимый отказ конфигурации в logs.message_log и НЕ засчитал доставку.
 *
 * Это закрывает молчаливую потерю напоминаний: ранее заглушка несконфигурированного
 * канала подтверждала «доставку», клиент ничего не получал, а ступень, лог и
 * аналитика показывали успешную отправку. Деградация теперь honest-fail —
 * симметрично мягкой деградации inbound-бота (канал=skipped/неактивен) и
 * задокументированному поведению email без провайдера.
 */

import { Channel } from './channel.js';

/**
 * Канал, доставка которым невозможна из-за отсутствия драйвера/конфигурации.
 */
export class UnavailableChannel extends Channel {
  /**
   * @param {'telegram'|'email'|'sms'} channelName Имя замещаемого канала.
   */
  constructor(channelName) {
    super();
    this.channelName = channelName;
  }

  /**
   * Недоступность канала не зависит от получателя. Возвращает true намеренно:
   * так движок дойдёт до send и зафиксирует точную причину channel_unavailable,
   * а не подменит её на recipient_unavailable (получатель здесь ни при чём).
   *
   * @returns {boolean} Всегда true — причину отказа даёт send.
   */
  canDeliver() {
    return true;
  }

  /**
   * Честный отказ доставки: канал не сконфигурирован. permanent — ретрай
   * бессмыслен (токен/провайдер не появятся в рамках жизни процесса), движок
   * сразу финализирует ступень как failed.
   *
   * @returns {Promise<import('./channel.js').DeliveryResult>} Результат (failed, permanent).
   */
  async send() {
    return { status: 'failed', error: 'channel_unavailable', permanent: true };
  }
}
