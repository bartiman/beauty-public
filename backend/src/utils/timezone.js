/**
 * Перевод локального «настенного» времени мастера в UTC без внешних библиотек.
 *
 * Мастер задаёт время визита в своей IANA-таймзоне («14:00»), сервер хранит
 * timestamptz в UTC. Перевод DST-safe: смещение таймзоны вычисляется через
 * Intl.DateTimeFormat на конкретный момент, переходы летнего времени
 * разрешаются двойной аппроксимацией.
 */

/** Локальное время не существует в таймзоне (DST-gap) или календарно невалидно. */
export class InvalidLocalTimeError extends Error {
  /**
   * @param {string} wall Исходная строка настенного времени.
   * @param {string} timeZone IANA-таймзона мастера.
   */
  constructor(wall, timeZone) {
    super(`Локальное время «${wall}» не существует в таймзоне ${timeZone}`);
    this.name = 'InvalidLocalTimeError';
  }
}

/**
 * Компоненты настенного времени момента в заданной зоне.
 *
 * @param {Date} date Момент времени.
 * @param {string} timeZone IANA-имя таймзоны.
 * @returns {{ y: number, mo: number, d: number, hh: number, mm: number, ss: number }}
 *   Год, месяц (1..12), день, часы (0..23), минуты, секунды.
 */
function wallPartsInZone(date, timeZone) {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const p = {};
  for (const part of dtf.formatToParts(date)) p[part.type] = part.value;
  return {
    y: Number(p.year),
    mo: Number(p.month),
    d: Number(p.day),
    hh: Number(p.hour),
    mm: Number(p.minute),
    ss: Number(p.second),
  };
}

/**
 * Смещение IANA-таймзоны (в миллисекундах) в момент utcMs: насколько локальные
 * настенные часы опережают UTC.
 *
 * @param {number} utcMs Момент времени (Unix-время в мс).
 * @param {string} timeZone IANA-имя таймзоны (напр. 'Europe/Moscow').
 * @returns {number} Смещение в миллисекундах (локальное время − UTC).
 */
export function tzOffsetMs(utcMs, timeZone) {
  const { y, mo, d, hh, mm, ss } = wallPartsInZone(new Date(utcMs), timeZone);
  const asUtc = Date.UTC(y, mo - 1, d, hh, mm, ss);
  return asUtc - utcMs;
}

/**
 * Преобразует строку настенного времени мастера в Date (UTC).
 *
 * @param {string} wall Время в формате 'YYYY-MM-DDTHH:mm' или
 *   'YYYY-MM-DDTHH:mm:ss' (локальное время мастера, без оффсета).
 * @param {string} timeZone IANA-имя таймзоны мастера.
 * @returns {Date} Момент в UTC.
 * @throws {Error} Если формат строки некорректен.
 * @throws {InvalidLocalTimeError} Если время календарно невалидно или не
 *   существует в зоне (DST-gap).
 */
export function wallTimeToUtc(wall, timeZone) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(wall);
  if (!m) throw new Error(`Некорректный формат даты-времени: ${wall}`);
  const y = +m[1];
  const mo = +m[2];
  const d = +m[3];
  const hh = +m[4];
  const mm = +m[5];
  const ss = m[6] ? +m[6] : 0;

  // Календарная валидация диапазонов: отсекает заведомо невозможные значения
  // (напр. месяц 13, час 24) до аппроксимации.
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) {
    throw new InvalidLocalTimeError(wall, timeZone);
  }

  const asUtc = Date.UTC(y, mo - 1, d, hh, mm, ss);
  // Первая аппроксимация по смещению в наивный момент, вторая — по уточнённому:
  // корректно разрешает переходы DST.
  let ts = asUtc - tzOffsetMs(asUtc, timeZone);
  const off2 = tzOffsetMs(ts, timeZone);
  ts = asUtc - off2;
  const date = new Date(ts);

  // Round-trip: настенное время полученного момента в зоне обязано совпасть с
  // входным. Расхождение означает либо календарную нормализацию (31 февраля →
  // март), либо несуществующее в DST-gap время — отклоняем.
  const back = wallPartsInZone(date, timeZone);
  if (back.y !== y || back.mo !== mo || back.d !== d || back.hh !== hh || back.mm !== mm || back.ss !== ss) {
    throw new InvalidLocalTimeError(wall, timeZone);
  }

  return date;
}

/**
 * Нормализует значение from/to к настенному времени: date-only 'YYYY-MM-DD'
 * трактуется как начало суток 'YYYY-MM-DDT00:00'.
 *
 * @param {string} value Дата или дата-время.
 * @returns {string} Строка в формате, пригодном для wallTimeToUtc.
 */
export function normalizeWall(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00` : value;
}
