/**
 * Расширение статусной машины ступени каскада (§8.3).
 *
 * Добавляет значение 'processing' в enum core.notification_status — переходное
 * состояние захвата ступени tick-воркером (pending→processing через
 * FOR UPDATE SKIP LOCKED), исключающее повторный захват и двойную отправку.
 * Значение ставится перед 'sent', чтобы порядок enum отражал жизненный цикл.
 *
 * PostgreSQL 12+ допускает ADD VALUE внутри транзакции, если новое значение не
 * используется в той же транзакции (здесь только добавляем, не используем).
 */

export const shorthands = undefined;

/**
 * Добавляет значение 'processing' в enum статусов ступени (идемпотентно).
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function up(pgm) {
  pgm.sql(
    "ALTER TYPE core.notification_status ADD VALUE IF NOT EXISTS 'processing' BEFORE 'sent';",
  );
}

/**
 * Откат не выполняется: PostgreSQL не поддерживает удаление значения enum без
 * пересоздания типа. Значение безвредно при откате вышестоящих миграций.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function down(pgm) {
  void pgm;
}
