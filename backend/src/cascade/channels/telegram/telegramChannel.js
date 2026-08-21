/**
 * Канал доставки Telegram — реальный драйвер (§9).
 *
 * Реализует контракт Channel: строит inline-кнопки Подтвердить/Отменить с
 * callback_data вида confirm:<slotId>/cancel:<slotId> (их разбирает бот) и шлёт
 * сообщение через инъецированный транспорт. Движок каскада не меняется — канал
 * подключается в реестре. Ошибки Bot API маппятся в DeliveryResult: блокировка
 * бота / недоступный чат — перманентно (без ретрая), прочее — транзиентно.
 */

import { Channel } from '../channel.js';

// Тексты кнопок действий клиента.
const ACTION_LABELS = { confirm: 'Подтвердить', cancel: 'Отменить' };

/**
 * Признак перманентной ошибки Bot API (ретрай бесполезен): бот заблокирован
 * (403) либо чат недоступен/деактивирован (400 с соответствующим описанием).
 *
 * @param {number} errorCode Код ошибки Bot API (error_code).
 * @param {string} description Текст ошибки (description).
 * @returns {boolean} true — ошибка перманентна.
 */
function isPermanent(errorCode, description) {
  if (errorCode === 403) return true;
  if (errorCode === 400 && /chat not found|deactivated|blocked/i.test(description ?? '')) return true;
  return false;
}

/**
 * Канал Telegram поверх транспорта Bot API.
 */
export class TelegramChannel extends Channel {
  /**
   * @param {import('./transport.js').TelegramTransport} transport Транспорт Bot API.
   */
  constructor(transport) {
    super();
    this.transport = transport;
  }

  /**
   * Получатель пригоден, если задан непустой chat_id.
   *
   * @param {string|null|undefined} recipient Идентификатор чата.
   * @returns {boolean} true — есть валидный получатель.
   */
  canDeliver(recipient) {
    return typeof recipient === 'string' && recipient.trim().length > 0;
  }

  /**
   * Отправляет сообщение клиенту/мастеру. Для клиентских напоминаний строит
   * inline-клавиатуру из message.actions; для информирования мастера (actions
   * пуст) — без кнопок.
   *
   * @param {import('../channel.js').OutboundMessage} message Сообщение.
   * @returns {Promise<import('../channel.js').DeliveryResult>} Результат доставки.
   */
  async send(message) {
    const actions = message.actions ?? [];
    let replyMarkup;
    if (actions.length > 0) {
      const buttons = actions.map((a) => ({
        text: ACTION_LABELS[a.action] ?? a.action,
        callback_data: `${a.action}:${message.meta.slotId}`,
      }));
      replyMarkup = { inline_keyboard: [buttons] };
    }

    let result;
    try {
      result = await this.transport.sendMessage({
        chatId: message.recipient,
        text: message.body,
        replyMarkup,
      });
    } catch (err) {
      // Сетевой сбой — транзиентно, движок ретраит по бюджету попыток.
      return { status: 'failed', error: err.message };
    }

    if (result.ok) {
      return { status: 'sent', providerMessageId: String(result.result.message_id) };
    }

    const failure = { status: 'failed', error: result.description };
    if (isPermanent(result.error_code, result.description)) failure.permanent = true;
    return failure;
  }
}
