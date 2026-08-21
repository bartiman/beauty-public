/**
 * Частичный индекс под авто-вывод attendance (C3, ARCHITECTURE §10).
 *
 * Крон-тик авто-вывода (attendanceService.deriveAttendance) регулярно выбирает
 * «созревшие» слоты — те, что в статусе confirmed и чей визит уже прошёл
 * (ends_at <= now) — чтобы перевести их в completed. Частичный индекс по ends_at
 * с предикатом status = 'confirmed' делает эту выборку точечной: планировщик
 * сканирует только подтверждённые слоты, не трогая остальную массу записей.
 * По мере перевода в completed строки выпадают из индекса — он остаётся узким.
 */

export const shorthands = undefined;

/**
 * Создаёт частичный индекс slot_confirmed_ends_at_idx по core.slot(ends_at)
 * с предикатом status = 'confirmed'.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function up(pgm) {
  pgm.createIndex({ schema: 'core', name: 'slot' }, 'ends_at', {
    name: 'slot_confirmed_ends_at_idx',
    where: "status = 'confirmed'",
  });
}

/**
 * Откатывает частичный индекс авто-вывода attendance.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function down(pgm) {
  pgm.dropIndex({ schema: 'core', name: 'slot' }, 'ends_at', { name: 'slot_confirmed_ends_at_idx' });
}
