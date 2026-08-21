/**
 * Инициализирующая миграция схемы БД ne_zabyl.
 *
 * Создаёт расширение pgcrypto, схемы core (бизнес-сущности) и logs (детальный
 * лог отправок), enum-типы, таблицы, индексы и триггеры обновления updated_at.
 */

export const shorthands = undefined;

/**
 * Накатывает схему: расширение, схемы, типы, таблицы, индексы, триггеры.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function up(pgm) {
  // Расширение для gen_random_uuid().
  pgm.createExtension('pgcrypto', { ifNotExists: true });

  // Схемы: бизнес-сущности и отдельное хранилище детального лога.
  pgm.createSchema('core', { ifNotExists: true });
  pgm.createSchema('logs', { ifNotExists: true });

  // Разрешаем ссылки на схемно-квалифицированные типы без префикса схемы:
  // node-pg-migrate экранирует строку 'core.channel' как единый идентификатор
  // "core.channel", поэтому типы в колонках указываем без схемы и полагаемся
  // на search_path для их разрешения.
  pgm.sql('SET search_path TO core, logs, public;');

  // ENUM-типы (объектная форма имени, чтобы тип создавался в нужной схеме).
  pgm.createType({ schema: 'core', name: 'channel' }, ['telegram', 'email', 'sms']);
  pgm.createType({ schema: 'core', name: 'slot_status' }, [
    'scheduled',
    'confirmed',
    'completed',
    'cancelled',
    'no_show',
  ]);
  pgm.createType({ schema: 'core', name: 'notification_status' }, [
    'pending',
    'sent',
    'failed',
    'cancelled',
    'skipped',
  ]);
  pgm.createType({ schema: 'logs', name: 'message_status' }, [
    'queued',
    'sent',
    'delivered',
    'failed',
    'bounced',
  ]);

  // Функция-триггер для автообновления updated_at.
  pgm.sql(`
    CREATE OR REPLACE FUNCTION core.set_updated_at() RETURNS trigger AS $$
    BEGIN
      NEW.updated_at = now();
      RETURN NEW;
    END;
    $$ LANGUAGE plpgsql;
  `);

  const uuidPk = {
    type: 'uuid',
    primaryKey: true,
    default: pgm.func('gen_random_uuid()'),
  };
  const createdAt = { type: 'timestamptz', notNull: true, default: pgm.func('now()') };
  const updatedAt = { type: 'timestamptz', notNull: true, default: pgm.func('now()') };

  // core.master — мастер (владелец аккаунта).
  pgm.createTable(
    { schema: 'core', name: 'master' },
    {
      id: uuidPk,
      salon_id: { type: 'uuid' }, // ЗАДЕЛ на мульти-мастер/салон (v2)
      is_owner: { type: 'boolean', notNull: true, default: true }, // ЗАДЕЛ v2
      name: { type: 'text', notNull: true },
      phone: { type: 'text' },
      email: { type: 'text' },
      telegram_chat_id: { type: 'text' },
      timezone: { type: 'text', notNull: true, default: 'Europe/Moscow' },
      created_at: createdAt,
      updated_at: updatedAt,
    },
  );

  // core.client — клиент мастера.
  pgm.createTable(
    { schema: 'core', name: 'client' },
    {
      id: uuidPk,
      master_id: {
        type: 'uuid',
        notNull: true,
        references: 'core.master(id)',
        onDelete: 'CASCADE',
      },
      name: { type: 'text', notNull: true },
      phone: { type: 'text' },
      email: { type: 'text' },
      telegram_chat_id: { type: 'text' },
      preferred_channel: { type: 'channel' },
      created_at: createdAt,
      updated_at: updatedAt,
    },
  );
  pgm.createIndex({ schema: 'core', name: 'client' }, 'master_id');

  // core.procedure — услуга/процедура.
  pgm.createTable(
    { schema: 'core', name: 'procedure' },
    {
      id: uuidPk,
      master_id: {
        type: 'uuid',
        notNull: true,
        references: 'core.master(id)',
        onDelete: 'CASCADE',
      },
      name: { type: 'text', notNull: true },
      duration_minutes: { type: 'integer', notNull: true, default: 60 },
      price: { type: 'numeric(10,2)' },
      created_at: createdAt,
      updated_at: updatedAt,
    },
  );
  pgm.createIndex({ schema: 'core', name: 'procedure' }, 'master_id');

  // core.slot — запись клиента.
  pgm.createTable(
    { schema: 'core', name: 'slot' },
    {
      id: uuidPk,
      master_id: {
        type: 'uuid',
        notNull: true,
        references: 'core.master(id)',
        onDelete: 'CASCADE',
      },
      client_id: {
        type: 'uuid',
        notNull: true,
        references: 'core.client(id)',
        onDelete: 'RESTRICT',
      },
      procedure_id: {
        type: 'uuid',
        references: 'core.procedure(id)',
        onDelete: 'SET NULL',
      },
      starts_at: { type: 'timestamptz', notNull: true },
      ends_at: { type: 'timestamptz', notNull: true },
      status: { type: 'slot_status', notNull: true, default: 'scheduled' },
      notes: { type: 'text' },
      created_at: createdAt,
      updated_at: updatedAt,
    },
  );
  pgm.createIndex({ schema: 'core', name: 'slot' }, ['master_id', 'starts_at']);

  // core.notification — ступень каскада напоминаний по слоту.
  pgm.createTable(
    { schema: 'core', name: 'notification' },
    {
      id: uuidPk,
      slot_id: {
        type: 'uuid',
        notNull: true,
        references: 'core.slot(id)',
        onDelete: 'CASCADE',
      },
      channel: { type: 'channel', notNull: true },
      scheduled_at: { type: 'timestamptz', notNull: true },
      offset_label: { type: 'text' }, // ярлык ступени ('24h','2h','after')
      status: { type: 'notification_status', notNull: true, default: 'pending' },
      attempts: { type: 'integer', notNull: true, default: 0 },
      created_at: createdAt,
      updated_at: updatedAt,
    },
  );
  pgm.createIndex({ schema: 'core', name: 'notification' }, ['status', 'scheduled_at']);
  pgm.createIndex({ schema: 'core', name: 'notification' }, 'slot_id');

  // logs.message_log — детальный лог каждой отправки (отдельное хранилище).
  pgm.createTable(
    { schema: 'logs', name: 'message_log' },
    {
      id: { type: 'bigserial', primaryKey: true },
      notification_id: {
        type: 'uuid',
        references: 'core.notification(id)',
        onDelete: 'SET NULL',
      },
      slot_id: { type: 'uuid' }, // денормализовано для выборок
      channel: { type: 'channel', notNull: true },
      recipient: { type: 'text', notNull: true },
      status: { type: 'message_status', notNull: true },
      provider_message_id: { type: 'text' },
      error: { type: 'text' },
      payload: { type: 'jsonb' }, // снимок отправленного
      created_at: createdAt,
    },
  );
  pgm.createIndex({ schema: 'logs', name: 'message_log' }, 'notification_id');
  pgm.createIndex({ schema: 'logs', name: 'message_log' }, 'created_at');

  // Триггеры автообновления updated_at на таблицах core с этим полем.
  for (const table of ['master', 'client', 'procedure', 'slot', 'notification']) {
    pgm.createTrigger(
      { schema: 'core', name: table },
      `${table}_set_updated_at`,
      {
        when: 'BEFORE',
        operation: 'UPDATE',
        level: 'ROW',
        function: { schema: 'core', name: 'set_updated_at' },
      },
    );
  }
}

/**
 * Откатывает схему целиком: каскадно сносит схемы logs и core со всеми
 * объектами (таблицы, типы, функция-триггер).
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function down(pgm) {
  pgm.dropSchema('logs', { cascade: true, ifExists: true });
  pgm.dropSchema('core', { cascade: true, ifExists: true });
}
