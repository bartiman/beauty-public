/**
 * Миграция аутентификации: расширяет core.master полями логина/пароля и
 * добавляет таблицы серверных сессий (core.session) и одноразовых токенов
 * (core.auth_token) для сброса пароля и верификации email.
 *
 * На стадии v1 таблица core.master пустая, поэтому перевод email в NOT NULL и
 * добавление password_hash NOT NULL безопасны без backfill.
 */

export const shorthands = undefined;

/**
 * Накатывает поля аутентификации и таблицы сессий/токенов.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function up(pgm) {
  // Типы в колонках указываем без префикса схемы, полагаясь на search_path
  // (как в исходной init-миграции).
  pgm.sql('SET search_path TO core, logs, public;');

  // core.master: email обязателен и уникален (логин), хэш пароля, отметка
  // подтверждения email.
  pgm.alterColumn({ schema: 'core', name: 'master' }, 'email', { notNull: true });
  pgm.addColumns(
    { schema: 'core', name: 'master' },
    {
      password_hash: { type: 'text', notNull: true },
      email_verified_at: { type: 'timestamptz' },
    },
  );
  // Уникальность без учёта регистра — через функциональный индекс.
  pgm.sql(
    'CREATE UNIQUE INDEX master_email_lower_uq ON core.master (lower(email));',
  );

  const uuidPk = {
    type: 'uuid',
    primaryKey: true,
    default: pgm.func('gen_random_uuid()'),
  };
  const createdAt = { type: 'timestamptz', notNull: true, default: pgm.func('now()') };
  const masterFk = {
    type: 'uuid',
    notNull: true,
    references: 'core.master(id)',
    onDelete: 'CASCADE',
  };

  // core.auth_token — одноразовые токены (reset|verify), хранится только sha256-хэш.
  pgm.createTable(
    { schema: 'core', name: 'auth_token' },
    {
      id: uuidPk,
      master_id: masterFk,
      purpose: { type: 'text', notNull: true },
      token_hash: { type: 'text', notNull: true },
      expires_at: { type: 'timestamptz', notNull: true },
      used_at: { type: 'timestamptz' },
      created_at: createdAt,
    },
  );
  pgm.addConstraint(
    { schema: 'core', name: 'auth_token' },
    'auth_token_purpose_chk',
    "CHECK (purpose IN ('reset', 'verify'))",
  );
  pgm.createIndex({ schema: 'core', name: 'auth_token' }, 'token_hash', { unique: true });
  pgm.createIndex({ schema: 'core', name: 'auth_token' }, ['master_id', 'purpose']);

  // core.session — серверные сессии (httpOnly cookie несёт raw-токен, в БД sha256).
  pgm.createTable(
    { schema: 'core', name: 'session' },
    {
      id: uuidPk,
      master_id: masterFk,
      token_hash: { type: 'text', notNull: true, unique: true },
      expires_at: { type: 'timestamptz', notNull: true },
      user_agent: { type: 'text' },
      ip: { type: 'text' },
      created_at: createdAt,
    },
  );
  pgm.createIndex({ schema: 'core', name: 'session' }, 'master_id');
}

/**
 * Откатывает изменения аутентификации ровно в обратном порядке.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function down(pgm) {
  pgm.dropTable({ schema: 'core', name: 'session' });
  pgm.dropTable({ schema: 'core', name: 'auth_token' });
  pgm.sql('DROP INDEX IF EXISTS core.master_email_lower_uq;');
  pgm.dropColumns({ schema: 'core', name: 'master' }, ['password_hash', 'email_verified_at']);
  pgm.alterColumn({ schema: 'core', name: 'master' }, 'email', { notNull: false });
}
