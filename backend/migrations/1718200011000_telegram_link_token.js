/**
 * Привязка Telegram (§5.5): таблица core.telegram_link_token.
 *
 * Привязка клиента к боту — двухфазный процесс: мастер выдаёт персональный код
 * (deep-link t.me/<bot>?start=<code>), клиент жмёт Start → бот находит токен и
 * пишет telegram_chat_id в core.client, помечая токен linked. Идемпотентность —
 * на уровне сервиса (повторный Start тем же кодом не плодит привязок).
 */

export const shorthands = undefined;

/**
 * Создаёт таблицу токенов привязки с ограничениями, индексами и триггером.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function up(pgm) {
  pgm.createTable(
    { schema: 'core', name: 'telegram_link_token' },
    {
      id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
      client_id: {
        type: 'uuid',
        notNull: true,
        references: 'core.client(id)',
        onDelete: 'CASCADE',
      },
      master_id: {
        type: 'uuid',
        notNull: true,
        references: 'core.master(id)',
        onDelete: 'CASCADE',
      },
      // payload для deep-link t.me/<bot>?start=<code>; короткий, URL-safe.
      code: { type: 'text', notNull: true, unique: true },
      status: { type: 'text', notNull: true, default: 'pending' },
      linked_chat_id: { type: 'text' },
      expires_at: { type: 'timestamptz' },
      created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
      updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    },
  );
  pgm.addConstraint(
    { schema: 'core', name: 'telegram_link_token' },
    'telegram_link_token_status_chk',
    "CHECK (status IN ('pending', 'linked', 'expired'))",
  );
  // unique по code уже даёт индекс — отдельный по code не дублируем.
  pgm.createIndex({ schema: 'core', name: 'telegram_link_token' }, 'client_id');

  // Триггер автообновления updated_at (функция core.set_updated_at из init).
  pgm.createTrigger(
    { schema: 'core', name: 'telegram_link_token' },
    'telegram_link_token_set_updated_at',
    {
      when: 'BEFORE',
      operation: 'UPDATE',
      level: 'ROW',
      function: { schema: 'core', name: 'set_updated_at' },
    },
  );
}

/**
 * Удаляет таблицу токенов привязки (триггер/ограничения уходят с ней).
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function down(pgm) {
  pgm.dropTable({ schema: 'core', name: 'telegram_link_token' });
}
