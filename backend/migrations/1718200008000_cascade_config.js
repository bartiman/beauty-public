/**
 * Конфигурация каскада на уровне мастера (§5.2) — ядро движка.
 *
 * core.cascade_settings — одна строка на мастера: финальный fallback мастеру
 * (вкл/выкл, за сколько минут до визита, каким каналом).
 * core.cascade_step — упорядоченные ступени клиентских напоминаний
 * (drag-and-drop порядок, вкл/выкл, тайминги per-master). Один канал — одна
 * ступень в v1 (unique master_id+channel); порядок уникален (unique
 * master_id+position). Тайминги полностью переопределяются мастером; дефолты
 * создаются при регистрации (см. cascadeSettings.createDefaults).
 */

export const shorthands = undefined;

/**
 * Создаёт таблицы конфигурации каскада с ограничениями, индексами и триггерами.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function up(pgm) {
  // Типы указываем без префикса схемы, полагаясь на search_path (как в init).
  pgm.sql('SET search_path TO core, logs, public;');

  const createdAt = { type: 'timestamptz', notNull: true, default: pgm.func('now()') };
  const updatedAt = { type: 'timestamptz', notNull: true, default: pgm.func('now()') };

  // core.cascade_settings — настройки fallback мастеру (1 строка на мастера).
  pgm.createTable(
    { schema: 'core', name: 'cascade_settings' },
    {
      master_id: {
        type: 'uuid',
        primaryKey: true,
        references: 'core.master(id)',
        onDelete: 'CASCADE',
      },
      fallback_enabled: { type: 'boolean', notNull: true, default: true },
      fallback_offset_minutes: { type: 'integer', notNull: true, default: 120 },
      fallback_channel: { type: 'channel', notNull: true, default: 'email' },
      created_at: createdAt,
      updated_at: updatedAt,
    },
  );
  pgm.addConstraint(
    { schema: 'core', name: 'cascade_settings' },
    'cascade_settings_fallback_offset_nonneg',
    'CHECK (fallback_offset_minutes >= 0)',
  );

  // core.cascade_step — упорядоченные ступени клиентских напоминаний.
  pgm.createTable(
    { schema: 'core', name: 'cascade_step' },
    {
      id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
      master_id: {
        type: 'uuid',
        notNull: true,
        references: 'core.master(id)',
        onDelete: 'CASCADE',
      },
      channel: { type: 'channel', notNull: true },
      position: { type: 'integer', notNull: true },
      enabled: { type: 'boolean', notNull: true, default: true },
      offset_minutes: { type: 'integer', notNull: true },
      gap_minutes: { type: 'integer' },
      created_at: createdAt,
      updated_at: updatedAt,
    },
  );
  pgm.addConstraint(
    { schema: 'core', name: 'cascade_step' },
    'cascade_step_offset_nonneg',
    'CHECK (offset_minutes >= 0)',
  );
  pgm.addConstraint(
    { schema: 'core', name: 'cascade_step' },
    'cascade_step_gap_nonneg',
    'CHECK (gap_minutes IS NULL OR gap_minutes >= 0)',
  );
  pgm.addConstraint(
    { schema: 'core', name: 'cascade_step' },
    'cascade_step_master_position_uq',
    { unique: ['master_id', 'position'] },
  );
  pgm.addConstraint(
    { schema: 'core', name: 'cascade_step' },
    'cascade_step_master_channel_uq',
    { unique: ['master_id', 'channel'] },
  );
  pgm.createIndex({ schema: 'core', name: 'cascade_step' }, 'master_id');

  // Триггеры автообновления updated_at (функция core.set_updated_at из init).
  for (const table of ['cascade_settings', 'cascade_step']) {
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
 * Удаляет таблицы конфигурации каскада (триггеры/ограничения уходят с ними).
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function down(pgm) {
  pgm.dropTable({ schema: 'core', name: 'cascade_step' });
  pgm.dropTable({ schema: 'core', name: 'cascade_settings' });
}
