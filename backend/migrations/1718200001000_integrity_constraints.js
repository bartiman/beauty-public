/**
 * Integrity-миграция: добавляет составные уникальные ключи на client и procedure
 * (нужны для composite FK из slot), составные FK в slot для защиты от
 * межмастерного смешивания данных, и CHECK-ограничения на доменные значения.
 *
 * Без этих ограничений БД позволяла создать слот мастера A с клиентом/
 * процедурой мастера B — нарушение целостности и потенциальная утечка данных.
 */

export const shorthands = undefined;

/**
 * Накатывает ограничения целостности.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function up(pgm) {
  // Составные уникальные ключи (id, master_id) — необходимы для composite FK.
  pgm.addConstraint(
    { schema: 'core', name: 'client' },
    'client_id_master_id_uq',
    'UNIQUE (id, master_id)',
  );
  pgm.addConstraint(
    { schema: 'core', name: 'procedure' },
    'procedure_id_master_id_uq',
    'UNIQUE (id, master_id)',
  );

  // Составные FK из slot: гарантируют, что client и procedure принадлежат тому
  // же мастеру, что и сам слот. procedure_id nullable — NULL пропускается PG.
  pgm.addConstraint(
    { schema: 'core', name: 'slot' },
    'slot_client_master_fk',
    'FOREIGN KEY (client_id, master_id) REFERENCES core.client (id, master_id)',
  );
  pgm.addConstraint(
    { schema: 'core', name: 'slot' },
    'slot_procedure_master_fk',
    'FOREIGN KEY (procedure_id, master_id) REFERENCES core.procedure (id, master_id)',
  );

  // CHECK-ограничения на доменные значения.
  pgm.addConstraint(
    { schema: 'core', name: 'procedure' },
    'procedure_duration_positive',
    'CHECK (duration_minutes > 0)',
  );
  pgm.addConstraint(
    { schema: 'core', name: 'slot' },
    'slot_ends_after_starts',
    'CHECK (ends_at > starts_at)',
  );
  pgm.addConstraint(
    { schema: 'core', name: 'notification' },
    'notification_attempts_nonneg',
    'CHECK (attempts >= 0)',
  );
}

/**
 * Откатывает ограничения целостности.
 *
 * @param {import('node-pg-migrate').MigrationBuilder} pgm Билдер миграции.
 * @returns {void}
 */
export function down(pgm) {
  pgm.dropConstraint({ schema: 'core', name: 'notification' }, 'notification_attempts_nonneg');
  pgm.dropConstraint({ schema: 'core', name: 'slot' }, 'slot_ends_after_starts');
  pgm.dropConstraint({ schema: 'core', name: 'procedure' }, 'procedure_duration_positive');
  pgm.dropConstraint({ schema: 'core', name: 'slot' }, 'slot_procedure_master_fk');
  pgm.dropConstraint({ schema: 'core', name: 'slot' }, 'slot_client_master_fk');
  pgm.dropConstraint({ schema: 'core', name: 'procedure' }, 'procedure_id_master_id_uq');
  pgm.dropConstraint({ schema: 'core', name: 'client' }, 'client_id_master_id_uq');
}
