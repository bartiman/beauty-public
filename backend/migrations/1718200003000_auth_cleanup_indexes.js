/**
 * Индексы под фоновую очистку auth-данных (maintenance.purgeExpiredAuth).
 *
 * Очистка выполняет диапазонные DELETE по expires_at и точечный по used_at.
 * Без индексов это seq scan по всей таблице; на росте core.session /
 * core.auth_token это становится дорого. Индексы переводят выборку удаляемых
 * строк на index scan.
 */

export const shorthands = undefined;

/**
 * Создаёт индексы под очистку: по сроку жизни сессий и токенов и частичный
 * индекс по использованным токенам.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function up(pgm) {
  // Полагаемся на search_path (как в предыдущих миграциях core).
  pgm.sql('SET search_path TO core, logs, public;');

  pgm.createIndex({ schema: 'core', name: 'session' }, 'expires_at');
  pgm.createIndex({ schema: 'core', name: 'auth_token' }, 'expires_at');
  // Частичный индекс: используемые токены — узкое подмножество, индексируем
  // только их (used_at IS NOT NULL), экономя размер индекса.
  pgm.createIndex({ schema: 'core', name: 'auth_token' }, 'used_at', {
    name: 'auth_token_used_at_idx',
    where: 'used_at IS NOT NULL',
  });
}

/**
 * Откатывает индексы очистки ровно в обратном порядке.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function down(pgm) {
  pgm.dropIndex({ schema: 'core', name: 'auth_token' }, 'used_at', {
    name: 'auth_token_used_at_idx',
  });
  pgm.dropIndex({ schema: 'core', name: 'auth_token' }, 'expires_at');
  pgm.dropIndex({ schema: 'core', name: 'session' }, 'expires_at');
}
