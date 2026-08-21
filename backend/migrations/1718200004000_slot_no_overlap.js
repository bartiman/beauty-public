/**
 * Анти-double-booking (§5.4, §7 — слой 3, гарантия БД).
 *
 * Добавляет EXCLUSION-ограничение на core.slot: два активных слота одного
 * мастера не могут пересекаться по времени. Проверка действует только для
 * статусов scheduled|confirmed — отменённые/завершённые слоты освобождают
 * время. Требует btree_gist для оператора равенства по master_id внутри gist.
 */

export const shorthands = undefined;

/**
 * Накатывает расширение btree_gist и EXCLUSION-ограничение пересечений.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function up(pgm) {
  pgm.createExtension('btree_gist', { ifNotExists: true });
  pgm.sql(
    "ALTER TABLE core.slot ADD CONSTRAINT slot_no_overlap " +
      "EXCLUDE USING gist (master_id WITH =, tstzrange(starts_at, ends_at) WITH &&) " +
      "WHERE (status IN ('scheduled','confirmed'));",
  );
}

/**
 * Откатывает EXCLUSION-ограничение (расширение btree_gist не удаляем —
 * оно может использоваться другими объектами).
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function down(pgm) {
  pgm.sql('ALTER TABLE core.slot DROP CONSTRAINT IF EXISTS slot_no_overlap;');
}
