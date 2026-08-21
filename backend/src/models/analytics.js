import { query } from '../db/pool.js';

/**
 * Доступ к агрегатам аналитики кабинета (§6.6, §11). Все выборки изолированы по
 * master_id и ограничены полуоткрытым интервалом [fromUtc, toUtc) по starts_at.
 * Производные показатели (confirmed_rate) считаются в роуте, модель отдаёт сырые
 * счётчики.
 */

/**
 * Сводные счётчики по слотам мастера за период (фильтр по starts_at).
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {Date} fromUtc Начало периода (UTC, включительно).
 * @param {Date} toUtc Конец периода (UTC, исключительно).
 * @returns {Promise<object>} Строка со счётчиками total/completed/no_show/
 *   cancelled/confirmed/scheduled/client_confirmed.
 */
export async function slotSummary(masterId, fromUtc, toUtc) {
  const { rows } = await query(
    `SELECT count(*)::int AS total,
        count(*) FILTER (WHERE status='completed')::int  AS completed,
        count(*) FILTER (WHERE status='no_show')::int    AS no_show,
        count(*) FILTER (WHERE status='cancelled')::int  AS cancelled,
        count(*) FILTER (WHERE status='confirmed')::int  AS confirmed,
        count(*) FILTER (WHERE status='scheduled')::int  AS scheduled,
        count(*) FILTER (WHERE client_response='confirmed')::int AS client_confirmed
       FROM core.slot
      WHERE master_id=$1 AND starts_at >= $2 AND starts_at < $3`,
    [masterId, fromUtc, toUtc],
  );
  return rows[0];
}

/**
 * Временной ряд по слотам мастера: число посещённых/неявок/всего по дням или
 * неделям в таймзоне мастера. Группировка ведётся по локальной дате (starts_at
 * AT TIME ZONE tz), поэтому сутки/недели совпадают с настенным календарём мастера.
 *
 * @param {string} masterId Идентификатор мастера-владельца.
 * @param {Date} fromUtc Начало периода (UTC, включительно).
 * @param {Date} toUtc Конец периода (UTC, исключительно).
 * @param {string} tz IANA-таймзона мастера.
 * @param {'day'|'week'} granularity Шаг группировки.
 * @returns {Promise<Array<object>>} Точки ряда {day, completed, no_show, total}.
 */
export async function slotTimeseries(masterId, fromUtc, toUtc, tz, granularity) {
  const { rows } = await query(
    `SELECT to_char(date_trunc($5, (starts_at AT TIME ZONE $4))::date, 'YYYY-MM-DD') AS day,
        count(*) FILTER (WHERE status='completed')::int AS completed,
        count(*) FILTER (WHERE status='no_show')::int   AS no_show,
        count(*)::int AS total
       FROM core.slot
      WHERE master_id=$1 AND starts_at >= $2 AND starts_at < $3
      GROUP BY day ORDER BY day`,
    [masterId, fromUtc, toUtc, tz, granularity],
  );
  return rows;
}
