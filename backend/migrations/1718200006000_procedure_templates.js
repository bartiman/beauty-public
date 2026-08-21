/**
 * Реестр услуг — отраслевой справочник-шаблон (§5.7).
 *
 * Создаёт глобальную (не per-master) таблицу core.procedure_template и
 * наполняет её типовым бьюти-набором. Шаблон — источник дефолтов для префилла
 * core.procedure при регистрации мастера, не связь: правки мастера от него
 * не зависят. Дефолтные минуты — ориентир, подлежат отраслевой ревизии.
 */

export const shorthands = undefined;

/**
 * Создаёт таблицу procedure_template, CHECK, триггер updated_at и сид.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function up(pgm) {
  // Типы указываем без префикса схемы, полагаясь на search_path (как в init).
  pgm.sql('SET search_path TO core, logs, public;');

  pgm.createTable(
    { schema: 'core', name: 'procedure_template' },
    {
      id: { type: 'uuid', primaryKey: true, default: pgm.func('gen_random_uuid()') },
      name: { type: 'text', notNull: true },
      duration_minutes: { type: 'integer', notNull: true, default: 60 },
      category: { type: 'text' },
      is_active: { type: 'boolean', notNull: true, default: true },
      created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
      updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    },
  );

  pgm.addConstraint(
    { schema: 'core', name: 'procedure_template' },
    'procedure_template_duration_positive',
    'CHECK (duration_minutes > 0)',
  );

  pgm.createTrigger(
    { schema: 'core', name: 'procedure_template' },
    'procedure_template_set_updated_at',
    {
      when: 'BEFORE',
      operation: 'UPDATE',
      level: 'ROW',
      function: { schema: 'core', name: 'set_updated_at' },
    },
  );

  pgm.sql(`
    INSERT INTO core.procedure_template (name, duration_minutes, category) VALUES
      ('Стрижка женская', 60, 'Волосы'),
      ('Стрижка мужская', 40, 'Волосы'),
      ('Стрижка детская', 30, 'Волосы'),
      ('Укладка', 45, 'Волосы'),
      ('Окрашивание в один тон', 120, 'Волосы'),
      ('Сложное окрашивание (балаяж/шатуш)', 180, 'Волосы'),
      ('Мелирование', 150, 'Волосы'),
      ('Тонирование', 90, 'Волосы'),
      ('Уход/ботокс для волос', 90, 'Волосы'),
      ('Маникюр классический', 60, 'Ногти'),
      ('Маникюр с гель-лаком', 90, 'Ногти'),
      ('Педикюр', 90, 'Ногти'),
      ('Наращивание ногтей', 150, 'Ногти'),
      ('Снятие покрытия', 30, 'Ногти'),
      ('Дизайн ногтей', 30, 'Ногти'),
      ('Коррекция бровей', 30, 'Брови и ресницы'),
      ('Окрашивание бровей', 30, 'Брови и ресницы'),
      ('Ламинирование бровей', 60, 'Брови и ресницы'),
      ('Наращивание ресниц классика', 120, 'Брови и ресницы'),
      ('Наращивание ресниц 2D-3D', 150, 'Брови и ресницы'),
      ('Ламинирование ресниц', 75, 'Брови и ресницы'),
      ('Макияж дневной', 60, 'Макияж'),
      ('Макияж вечерний', 90, 'Макияж'),
      ('Чистка лица', 90, 'Косметология'),
      ('Пилинг', 60, 'Косметология'),
      ('Массаж лица', 45, 'Косметология'),
      ('Депиляция ног (воск/шугаринг)', 60, 'Депиляция'),
      ('Депиляция зоны бикини', 45, 'Депиляция'),
      ('Депиляция подмышек', 20, 'Депиляция');
  `);
}

/**
 * Удаляет таблицу procedure_template (триггер и CHECK уходят вместе с ней).
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function down(pgm) {
  pgm.dropTable({ schema: 'core', name: 'procedure_template' });
}
