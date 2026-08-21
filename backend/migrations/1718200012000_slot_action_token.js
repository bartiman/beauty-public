/**
 * Одноразовые ссылки подтверждения/отмены визита для email-канала (§5.6):
 * таблица core.slot_action_token.
 *
 * При отправке клиентской ступени email-канал минтит по токену на действие
 * (confirm + cancel). В письме уходит сырой токен в ссылке /r/<token>; в БД
 * хранится только его sha-256-хэш (152-ФЗ, §12). Гашение — разовый used_at
 * (одноразовость). Срок жизни — до момента визита (expires_at = slot.starts_at).
 * Строка иммутабельна, кроме разового used_at, поэтому updated_at/триггер не
 * нужны. on delete cascade согласован с erasure (§12) и отменой слота.
 */

export const shorthands = undefined;

/**
 * Создаёт таблицу одноразовых токенов действий с ограничениями и индексом.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function up(pgm) {
  pgm.createTable(
    { schema: 'core', name: 'slot_action_token' },
    {
      id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
      slot_id: {
        type: 'uuid',
        notNull: true,
        references: 'core.slot(id)',
        onDelete: 'CASCADE',
      },
      action: { type: 'text', notNull: true },
      // sha-256(raw) в hex; сырой токен НЕ храним (152-ФЗ).
      token_hash: { type: 'text', notNull: true, unique: true },
      // = slot.starts_at: ссылка действительна до момента визита.
      expires_at: { type: 'timestamptz', notNull: true },
      // Одноразовость: проставляется разово при применении действия.
      used_at: { type: 'timestamptz' },
      created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    },
  );
  pgm.addConstraint(
    { schema: 'core', name: 'slot_action_token' },
    'slot_action_token_action_chk',
    "CHECK (action IN ('confirm', 'cancel'))",
  );
  // unique по token_hash уже даёт индекс для lookup; индекс по slot_id — для
  // erasure (DELETE по слотам клиента) и выборок по слоту.
  pgm.createIndex({ schema: 'core', name: 'slot_action_token' }, 'slot_id');
}

/**
 * Удаляет таблицу одноразовых токенов действий (ограничения уходят с ней).
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function down(pgm) {
  pgm.dropTable({ schema: 'core', name: 'slot_action_token' });
}
