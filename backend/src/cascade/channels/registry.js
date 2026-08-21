/**
 * Реестр каналов доставки по значению enum core.channel.
 *
 * Движок получает канал через registry.get(name). Реальные драйверы
 * (TelegramChannel — yut, EmailChannel — iid) подключаются при наличии рабочей
 * конфигурации; иначе канал замещается UnavailableChannel — честной деградацией
 * (send → failed, без фиктивного sent), а не имитацией доставки. Каждый канал
 * реализует интерфейс Channel; движок при этом не меняется.
 *
 * Реестр инъецируется в движок (cascadeService), что позволяет в тестах
 * подменять каналы фейками и проверять отправку/сбои детерминированно.
 */

import { config } from '../../config/env.js';
import { UnavailableChannel } from './unavailableChannel.js';
import { TelegramChannel } from './telegram/telegramChannel.js';
import { HttpTelegramTransport } from './telegram/transport.js';
import { isValidTelegramToken } from './telegram/bot.js';
import { EmailChannel } from './email/emailChannel.js';
import { buildEmailProvider } from './email/provider.js';
import * as slotActionTokenModel from '../../models/slotActionToken.js';

/**
 * @typedef {Object} ChannelRegistry
 * @property {(name: string) => (import('./channel.js').Channel|undefined)} get
 *   Возвращает канал по имени (telegram|email|sms) либо undefined.
 */

/**
 * Строит реестр каналов из карты {имя: Channel}.
 *
 * @param {Record<string, import('./channel.js').Channel>} channels Карта каналов.
 * @returns {ChannelRegistry} Реестр с методом get.
 */
export function buildRegistry(channels) {
  return {
    get(name) {
      return channels[name];
    },
  };
}

/**
 * Реестр по умолчанию. Telegram подключается реальным драйвером только при
 * ВАЛИДНОМ токене бота (формат isValidTelegramToken, не просто непустая строка —
 * та же проверка, что и при запуске бота): канал на нативном fetch-транспорте.
 * Иначе (пусто, плейсхолдер вроде your-bot-token-here, неверный формат) —
 * UnavailableChannel, без боевых fetch с заведомым 401 и без фиктивного sent
 * (напоминание не теряется молча — ступень/лог получают failed). Email
 * подключается реальным EmailChannel при наличии конфигурации провайдера
 * (SMTP_HOST непустой либо EMAIL_PROVIDER=api); иначе — UnavailableChannel. SMS
 * — задел v2, ступени sms в v1 не создаются (см. §13.1).
 *
 * Сигнатура — объект с дефолтами: cascadeService вызывает без аргументов, тесты
 * движка инжектят свой реестр и сюда не заходят.
 *
 * @param {object} [opts] Параметры.
 * @param {string} [opts.telegramToken] Токен бота (дефолт — config).
 * @param {import('./telegram/transport.js').TelegramTransport} [opts.telegramTransport]
 *   Готовый транспорт (для тестов); иначе создаётся HttpTelegramTransport.
 * @returns {ChannelRegistry} Реестр каналов.
 */
export function buildDefaultRegistry({ telegramToken = config.telegramBotToken, telegramTransport } = {}) {
  const telegram = isValidTelegramToken(telegramToken)
    ? new TelegramChannel(telegramTransport ?? new HttpTelegramTransport(telegramToken))
    : new UnavailableChannel('telegram');

  // Email подключается реальным каналом при наличии конфигурации провайдера:
  // задан SMTP-хост (провайдер smtp) либо явно выбран EMAIL_PROVIDER=api. Выбор
  // api — задел v2: канал строится с ApiEmailProvider, чья отправка бросает, и
  // движок честно помечает ступень failed (видимый отказ конфигурации, а не
  // тихий skip напоминаний). Иначе (smtp без хоста) — UnavailableChannel, как у
  // telegram: деградация даёт честный failed, а не фиктивный sent.
  const emailConfigured = Boolean(config.smtp.host) || config.emailProvider === 'api';
  const email = emailConfigured
    ? new EmailChannel({
        provider: buildEmailProvider(config),
        tokens: slotActionTokenModel,
        linkBaseUrl: config.publicLinkBaseUrl,
      })
    : new UnavailableChannel('email');

  return buildRegistry({
    telegram,
    email,
    sms: new UnavailableChannel('sms'),
  });
}
