/**
 * Ответ клиента и привязка канала ответа на слоте (§5.3).
 *
 * Движок каскада останавливается при ответе клиента: confirmed переводит слот
 * scheduled→confirmed, cancelled→cancelled, оба гасят оставшиеся ступени.
 * Кнопки Telegram/ссылки Email (задачи yut/iid) пишут client_response через
 * движок (cascadeService.recordClientResponse).
 */

export const shorthands = undefined;

/**
 * Добавляет колонки ответа клиента на core.slot.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function up(pgm) {
  // Тип channel указываем без префикса схемы, полагаясь на search_path.
  pgm.sql('SET search_path TO core, logs, public;');

  pgm.addColumns(
    { schema: 'core', name: 'slot' },
    {
      client_response: { type: 'text', notNull: true, default: 'none' },
      client_responded_at: { type: 'timestamptz' },
      responded_via: { type: 'channel' },
    },
  );
  pgm.addConstraint(
    { schema: 'core', name: 'slot' },
    'slot_client_response_chk',
    "CHECK (client_response IN ('none', 'confirmed', 'cancelled'))",
  );
}

/**
 * Откатывает колонки ответа клиента (CHECK уходит вместе с колонкой).
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function down(pgm) {
  pgm.dropColumns({ schema: 'core', name: 'slot' }, [
    'client_response',
    'client_responded_at',
    'responded_via',
  ]);
}
