/**
 * Абстракция email-провайдера (§1) — сменяемый транспорт письма.
 *
 * Канал зависит от интерфейса EmailProvider (инъекция), а не от nodemailer:
 * замена транспорта (SMTP ↔ внешний HTTP-API РФ-провайдера) — это новая
 * реализация в фабрике, без изменений канала и движка. Провайдер НЕ бросает на
 * сетевых сбоях — возвращает {ok:false}; перманентные отказы (5xx, невалидный
 * адрес) помечает permanent:true, чтобы движок не ретраил их впустую.
 */

import nodemailer from 'nodemailer';

/**
 * @typedef {Object} EmailMessage Письмо к отправке.
 * @property {string} to Адрес получателя.
 * @property {string} subject Тема письма.
 * @property {string} text Текстовая версия тела.
 * @property {string} html HTML-версия тела.
 */

/**
 * @typedef {Object} EmailSendResult Результат отправки письма.
 * @property {boolean} ok Успех отправки.
 * @property {string} [providerMessageId] Идентификатор письма у провайдера.
 * @property {string} [error] Текст ошибки (при ok:false).
 * @property {boolean} [permanent] Перманентный отказ (ретрай бесполезен).
 */

/**
 * Признак перманентного отказа SMTP: ответ сервера 5xx (например 550 — нет
 * адресата) либо отклонённый конверт (невалидный адрес). Сеть/таймаут/4xx —
 * транзиентны (движок ретраит по бюджету попыток).
 *
 * @param {Error & {responseCode?: number, code?: string}} err Ошибка nodemailer.
 * @returns {boolean} true — отказ перманентный.
 */
function isPermanentSmtpError(err) {
  if (typeof err.responseCode === 'number' && err.responseCode >= 500 && err.responseCode < 600) {
    return true;
  }
  // EENVELOPE — отклонён конверт (как правило, невалидный адрес получателя).
  return err.code === 'EENVELOPE';
}

/**
 * SMTP-провайдер на nodemailer (обязательная реализация v1).
 *
 * Транспорт создаётся лениво. В тестах или без сконфигурированного SMTP-хоста
 * используется jsonTransport — письма наружу не уходят, ошибок нет. Таймауты
 * соединения/сокета ограничивают зависание (анти-залипание slot-лока, §3).
 */
export class SmtpEmailProvider {
  /**
   * @param {object} [opts] Параметры.
   * @param {object} [opts.smtp] Конфигурация SMTP (config.smtp).
   * @param {boolean} [opts.useJsonTransport] Принудительно jsonTransport (тесты).
   */
  constructor({ smtp = {}, useJsonTransport = false } = {}) {
    this.smtp = smtp;
    this.useJsonTransport = useJsonTransport || !smtp.host;
    this.transportInstance = null;
    this.fromAddress = smtp.from || 'Не забыл <no-reply@nezabyl.local>';
  }

  /**
   * Лениво создаёт транспорт nodemailer (jsonTransport-деградация без SMTP).
   *
   * @returns {import('nodemailer').Transporter} Транспорт nodemailer.
   */
  transport() {
    if (this.transportInstance) return this.transportInstance;
    if (this.useJsonTransport) {
      this.transportInstance = nodemailer.createTransport({ jsonTransport: true });
    } else {
      const timeoutMs = this.smtp.timeoutMs ?? 10000;
      this.transportInstance = nodemailer.createTransport({
        host: this.smtp.host,
        // Пустой SMTP_PORT (config отдаёт '') -> дефолт 587; `??` не ловит '',
        // поэтому используем `||`, иначе parseInt('') = NaN ломает транспорт.
        port: Number.parseInt(String(this.smtp.port || '587'), 10),
        secure: this.smtp.secure === true,
        auth: this.smtp.user ? { user: this.smtp.user, pass: this.smtp.password } : undefined,
        connectionTimeout: timeoutMs,
        greetingTimeout: timeoutMs,
        socketTimeout: timeoutMs,
      });
    }
    return this.transportInstance;
  }

  /**
   * Отправляет письмо best-effort. Не бросает на сбоях — возвращает результат.
   *
   * @param {EmailMessage} msg Письмо к отправке.
   * @returns {Promise<EmailSendResult>} Результат отправки.
   */
  async send(msg) {
    try {
      const info = await this.transport().sendMail({
        from: this.fromAddress,
        to: msg.to,
        subject: msg.subject,
        text: msg.text,
        html: msg.html,
      });
      return { ok: true, providerMessageId: info.messageId };
    } catch (err) {
      const result = { ok: false, error: err.message };
      if (isPermanentSmtpError(err)) result.permanent = true;
      return result;
    }
  }
}

/**
 * Провайдер поверх внешнего HTTP-API российского email-провайдера — ЗАДЕЛ (v2).
 * Точка подключения зафиксирована; реализация появится при выборе провайдера.
 */
export class ApiEmailProvider {
  /**
   * @param {object} [config] Конфигурация провайдера (ключ API и т.п.).
   */
  constructor(config = {}) {
    this.config = config;
  }

  /**
   * Отправка через внешний API — не реализована в v1. Возвращает перманентный
   * отказ (не бросает — контракт EmailProvider §1.1): для детерминированно
   * нереализованного провайдера ретрай бесполезен, поэтому permanent:true —
   * движок помечает ступень failed сразу, без повторных попыток и лишнего минта
   * токенов. Это даёт видимый отказ конфигурации вместо тихого зацикливания.
   *
   * @param {EmailMessage} _msg Письмо к отправке.
   * @returns {Promise<EmailSendResult>} Перманентный отказ {ok:false, permanent:true}.
   */
  // eslint-disable-next-line no-unused-vars
  async send(_msg) {
    return { ok: false, error: 'ApiEmailProvider не реализован (v2)', permanent: true };
  }
}

/**
 * Фабрика провайдера по конфигурации (ENV EMAIL_PROVIDER, дефолт smtp).
 *
 * @param {object} config Конфигурация приложения (config из env.js).
 * @returns {SmtpEmailProvider|ApiEmailProvider} Провайдер выбранного транспорта.
 */
export function buildEmailProvider(config) {
  const provider = config.emailProvider || 'smtp';
  if (provider === 'api') {
    // Внешний API — задел v2; точка подключения РФ-провайдера.
    return new ApiEmailProvider({ smsApiKey: config.smsApiKey });
  }
  return new SmtpEmailProvider({
    smtp: config.smtp,
    useJsonTransport: config.nodeEnv === 'test',
  });
}
