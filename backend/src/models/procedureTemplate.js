import { query } from '../db/pool.js';

/**
 * Доступ к глобальному справочнику услуг (core.procedure_template, §5.7).
 * Не per-master: источник дефолтов для префилла процедур мастера.
 */

/**
 * Приводит строку шаблона к публичному виду.
 *
 * @param {object|null} row Строка core.procedure_template.
 * @returns {object|null} Публичный вид либо null.
 */
export function toPublic(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    duration_minutes: row.duration_minutes,
    category: row.category,
  };
}

/**
 * Возвращает активные шаблоны услуг, сгруппированные по категориям.
 *
 * @returns {Promise<Array<object>>} Список активных шаблонов.
 */
export async function listActive() {
  const { rows } = await query(
    'SELECT * FROM core.procedure_template WHERE is_active ORDER BY category NULLS LAST, name',
  );
  return rows;
}
