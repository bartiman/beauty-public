/**
 * Изоляция детального лога по мастеру (security-ревью 2b5).
 *
 * Добавляет logs.message_log.master_id: до этой миграции лог не писался и не
 * имел владельца (FK только notification_id ON DELETE SET NULL — строки могли
 * осиротеть). master_id обязателен для всех новых записей: изоляция выборок
 * per-master и 152-ФЗ (стирание/обезличивание данных клиента и мастера).
 *
 * ON DELETE CASCADE: при стирании аккаунта мастера его лог уходит вместе с ним
 * (152-ФЗ). Узкий случай удаления ступени (notification) по-прежнему
 * сохраняет строку лога (notification_id SET NULL), пока жив мастер.
 *
 * Таблица на этой стадии пустая (лог-заготовка без записи), поэтому NOT NULL
 * без backfill безопасен.
 */

export const shorthands = undefined;

/**
 * Добавляет master_id (NOT NULL, FK CASCADE) и индексы изоляции/аналитики.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function up(pgm) {
  pgm.addColumns(
    { schema: 'logs', name: 'message_log' },
    {
      master_id: {
        type: 'uuid',
        notNull: true,
        references: 'core.master(id)',
        onDelete: 'CASCADE',
      },
    },
  );
  // Изоляция per-master и выборки аналитики §6.6 (master_id + время).
  pgm.createIndex({ schema: 'logs', name: 'message_log' }, ['master_id', 'created_at']);
  // Обезличивание следов слота при стирании клиента (eraseClient).
  pgm.createIndex({ schema: 'logs', name: 'message_log' }, ['master_id', 'slot_id']);
}

/**
 * Откатывает добавление master_id (индексы уходят вместе с колонкой).
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function down(pgm) {
  pgm.dropColumns({ schema: 'logs', name: 'message_log' }, ['master_id']);
}
