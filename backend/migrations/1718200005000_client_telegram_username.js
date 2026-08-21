/**
 * Карточка клиента (§6.2): добавляет core.client.telegram_username.
 *
 * Важно различать два поля: telegram_chat_id резолвится автоматически при
 * привязке через бота (§5.5, задача каскада), а telegram_username — это ник,
 * который вводит мастер в карточке клиента вручную.
 */

export const shorthands = undefined;

/**
 * Добавляет колонку telegram_username в core.client.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function up(pgm) {
  pgm.addColumns({ schema: 'core', name: 'client' }, { telegram_username: { type: 'text' } });
}

/**
 * Удаляет колонку telegram_username из core.client.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function down(pgm) {
  pgm.dropColumns({ schema: 'core', name: 'client' }, ['telegram_username']);
}
