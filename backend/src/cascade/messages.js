/**
 * Сборка исходящих сообщений каскада с минимизацией ПД (§12).
 *
 * В тело и payload попадает только необходимый минимум: название услуги и
 * время визита в таймзоне мастера с явным указанием зоны (TZ клиента в v1 нет).
 * Телефоны/адреса/прочие ПД в сообщения и снимок payload не выносятся.
 */

const MONTHS_RU = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

/**
 * Форматирует момент визита в человекочитаемое время в таймзоне мастера.
 *
 * @param {Date} startsAt Начало визита (UTC).
 * @param {string} timeZone IANA-таймзона мастера.
 * @returns {string} Строка вида «20 июня в 14:00 (Europe/Moscow)».
 */
export function formatVisitTime(startsAt, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const p = {};
  for (const part of dtf.formatToParts(startsAt)) p[part.type] = part.value;
  const month = MONTHS_RU[Number(p.month) - 1];
  return `${Number(p.day)} ${month} в ${p.hour}:${p.minute} (${timeZone})`;
}

/**
 * Собирает напоминание клиенту с кнопками Подтвердить/Отменить.
 *
 * @param {object} params Параметры.
 * @param {string} params.channel Канал доставки (telegram|email).
 * @param {string} params.recipient Получатель (chat_id|email).
 * @param {string|null} params.procedureName Название услуги (может отсутствовать).
 * @param {Date} params.startsAt Начало визита (UTC).
 * @param {string} params.timeZone Таймзона мастера.
 * @param {{slotId:string, notificationId:string, masterId:string}} params.meta Идентификаторы.
 * @returns {import('./channels/channel.js').OutboundMessage} Сообщение.
 */
export function buildClientReminder({ channel, recipient, procedureName, startsAt, timeZone, meta }) {
  const when = formatVisitTime(startsAt, timeZone);
  const service = procedureName ? `: ${procedureName}` : '';
  return {
    channel,
    recipient,
    subject: 'Напоминание о записи',
    body: `Напоминание о записи${service} ${when}. Пожалуйста, подтвердите или отмените визит.`,
    actions: [{ action: 'confirm' }, { action: 'cancel' }],
    meta,
    payload: { kind: 'reminder', procedure: procedureName ?? null, starts_at: startsAt.toISOString() },
  };
}

/**
 * Собирает информационное уведомление мастеру (fallback): клиент не подтвердил.
 * Без кнопок — только информирование.
 *
 * @param {object} params Параметры.
 * @param {string} params.channel Канал доставки мастеру (из cascade_settings).
 * @param {string} params.recipient Получатель мастера (telegram_chat_id|email).
 * @param {string} params.clientName Имя клиента (мастер — владелец данных).
 * @param {string|null} params.procedureName Название услуги.
 * @param {Date} params.startsAt Начало визита (UTC).
 * @param {string} params.timeZone Таймзона мастера.
 * @param {{slotId:string, notificationId:string, masterId:string}} params.meta Идентификаторы.
 * @returns {import('./channels/channel.js').OutboundMessage} Сообщение.
 */
export function buildMasterFallback({ channel, recipient, clientName, procedureName, startsAt, timeZone, meta }) {
  const when = formatVisitTime(startsAt, timeZone);
  const service = procedureName ? ` (${procedureName})` : '';
  return {
    channel,
    recipient,
    subject: 'Клиент не подтвердил визит',
    body: `Клиент ${clientName} не подтвердил визит ${when}${service}.`,
    actions: [],
    meta,
    payload: { kind: 'fallback', procedure: procedureName ?? null, starts_at: startsAt.toISOString() },
  };
}
