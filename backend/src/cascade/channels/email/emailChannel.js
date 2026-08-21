/**
 * Канал доставки Email — реальный драйвер (§4, §9).
 *
 * Реализует контракт Channel.send(message, context). Для клиентского напоминания
 * минтит по одному одноразовому токену на действие (confirm/cancel) В ТОЙ ЖЕ
 * транзакции dispatch (context.db) — это исключает взаимоблокировку с slot-локом,
 * который держит dispatchNotification (анти-deadlock §3). Сырой токен уходит в
 * ссылку /r/<token>, в БД — только sha-256-хэш. Для fallback мастеру письмо без
 * ссылок. Провайдер и репозиторий токенов инъецируются — канал не зависит от
 * nodemailer и тестируется детерминированно без сети.
 */

import { Channel } from '../channel.js';
import { generateToken, hashToken } from '../../../auth/tokens.js';
import { renderClientReminder, renderMasterFallback } from './template.js';

// Простая, но осмысленная проверка формата email (без избыточной строгости).
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Маппит результат провайдера в DeliveryResult движка (§1.2).
 *
 * @param {import('./provider.js').EmailSendResult} result Результат провайдера.
 * @returns {import('../channel.js').DeliveryResult} Результат доставки.
 */
function toDeliveryResult(result) {
  if (result.ok) {
    return { status: 'sent', providerMessageId: result.providerMessageId };
  }
  const failure = { status: 'failed', error: result.error ?? 'send_failed' };
  if (result.permanent === true) failure.permanent = true;
  return failure;
}

/**
 * Канал Email поверх абстракции провайдера и репозитория одноразовых токенов.
 */
export class EmailChannel extends Channel {
  /**
   * @param {object} deps Зависимости.
   * @param {{send: (msg: object) => Promise<object>}} deps.provider Провайдер отправки.
   * @param {import('../../../models/slotActionToken.js')} deps.tokens Репозиторий токенов.
   * @param {string} deps.linkBaseUrl Базовый URL backend для ссылок /r/<token>.
   */
  constructor({ provider, tokens, linkBaseUrl }) {
    super();
    this.provider = provider;
    this.tokens = tokens;
    // Убираем завершающий слэш, чтобы `${linkBaseUrl}/r/<token>` не давал двойной слэш.
    this.linkBaseUrl = linkBaseUrl.replace(/\/+$/, '');
  }

  /**
   * Получатель пригоден, если задан непустой валидный email.
   *
   * @param {string|null|undefined} recipient Адрес получателя.
   * @returns {boolean} true — есть валидный получатель.
   */
  canDeliver(recipient) {
    return typeof recipient === 'string' && EMAIL_RE.test(recipient.trim());
  }

  /**
   * Минтит одноразовый токен действия и собирает URL ссылки.
   *
   * @param {import('pg').ClientBase} db Клиент транзакции (минт в той же tx).
   * @param {string} slotId Идентификатор слота.
   * @param {'confirm'|'cancel'} action Действие ссылки.
   * @param {Date} expiresAt Срок жизни токена (время визита).
   * @returns {Promise<string>} URL ссылки /r/<raw>.
   */
  async mintLink(db, slotId, action, expiresAt) {
    const raw = generateToken();
    const tokenHash = hashToken(raw);
    await this.tokens.insert(db, { slotId, action, tokenHash, expiresAt });
    return `${this.linkBaseUrl}/r/${raw}`;
  }

  /**
   * Отправляет письмо клиенту (напоминание с ссылками) или мастеру (fallback).
   * Клиентская ветка требует context.db: минт токенов идёт строго в транзакции
   * dispatch (анти-deadlock §3).
   *
   * @param {import('../channel.js').OutboundMessage} message Сообщение.
   * @param {{db?: import('pg').ClientBase}} [context] Контекст (tx-executor).
   * @returns {Promise<import('../channel.js').DeliveryResult>} Результат доставки.
   * @throws {Error} Если для клиентской ветки не передан context.db.
   */
  async send(message, context = {}) {
    const actions = message.actions ?? [];

    // Fallback мастеру: письмо без ссылок, минт не нужен.
    if (actions.length === 0) {
      const rendered = renderMasterFallback({ subject: message.subject, body: message.body });
      const result = await this.provider.send({ to: message.recipient, ...rendered });
      return toDeliveryResult(result);
    }

    // Клиентское напоминание: минт токенов строго в транзакции dispatch.
    if (!context.db) {
      throw new Error('EmailChannel.send: для клиентского напоминания требуется context.db');
    }

    const expiresAt = new Date(message.payload.starts_at);
    const links = {};
    for (const a of actions) {
      links[a.action] = await this.mintLink(context.db, message.meta.slotId, a.action, expiresAt);
    }

    const rendered = renderClientReminder({ subject: message.subject, body: message.body, links });
    const result = await this.provider.send({ to: message.recipient, ...rendered });
    return toDeliveryResult(result);
  }
}
