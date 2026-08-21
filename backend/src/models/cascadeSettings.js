import { pool } from '../db/pool.js';

/**
 * Доступ к конфигурации каскада мастера (core.cascade_settings + core.cascade_step).
 *
 * Все операции изолированы по master_id. Дефолты создаются при регистрации
 * (createDefaults); мастер далее переопределяет порядок/тайминги/каналы через
 * PUT /api/cascade (replaceConfig).
 */

/**
 * Дефолтные ступени клиентских напоминаний (C1, §5.2): Telegram за 24ч,
 * Email за 20ч с эскалацией через 4ч при отсутствии ответа.
 */
const DEFAULT_STEPS = [
  { channel: 'telegram', position: 1, offset_minutes: 1440, gap_minutes: 240 },
  { channel: 'email', position: 2, offset_minutes: 1200, gap_minutes: 240 },
];

/**
 * Создаёт дефолтную конфигурацию каскада мастера (идемпотентно).
 * Настройки fallback: включён, за 2ч до визита, канал email (безопасный дефолт,
 * §5.2 — привязка Telegram мастера в v1 не предусмотрена).
 *
 * @param {import('pg').ClientBase} db Исполнитель запроса (клиент/пул).
 * @param {string} masterId Идентификатор мастера.
 * @returns {Promise<void>}
 */
export async function createDefaults(db, masterId) {
  await db.query(
    `INSERT INTO core.cascade_settings (master_id)
     VALUES ($1)
     ON CONFLICT (master_id) DO NOTHING`,
    [masterId],
  );
  for (const step of DEFAULT_STEPS) {
    await db.query(
      `INSERT INTO core.cascade_step (master_id, channel, position, offset_minutes, gap_minutes)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (master_id, channel) DO NOTHING`,
      [masterId, step.channel, step.position, step.offset_minutes, step.gap_minutes],
    );
  }
}

/**
 * Возвращает настройки fallback мастера.
 *
 * @param {string} masterId Идентификатор мастера.
 * @param {import('pg').ClientBase} [db] Исполнитель (по умолчанию пул).
 * @returns {Promise<object|null>} Строка cascade_settings либо null.
 */
export async function getSettings(masterId, db = pool) {
  const { rows } = await db.query(
    'SELECT * FROM core.cascade_settings WHERE master_id = $1',
    [masterId],
  );
  return rows[0] ?? null;
}

/**
 * Возвращает ступени мастера в порядке position.
 *
 * @param {string} masterId Идентификатор мастера.
 * @param {import('pg').ClientBase} [db] Исполнитель (по умолчанию пул).
 * @returns {Promise<Array<object>>} Ступени каскада мастера.
 */
export async function listSteps(masterId, db = pool) {
  const { rows } = await db.query(
    'SELECT * FROM core.cascade_step WHERE master_id = $1 ORDER BY position',
    [masterId],
  );
  return rows;
}

/**
 * Возвращает включённые ступени мастера в порядке position (для планировщика).
 *
 * @param {string} masterId Идентификатор мастера.
 * @param {import('pg').ClientBase} [db] Исполнитель (по умолчанию пул).
 * @returns {Promise<Array<object>>} Включённые ступени каскада.
 */
export async function listEnabledSteps(masterId, db = pool) {
  const { rows } = await db.query(
    'SELECT * FROM core.cascade_step WHERE master_id = $1 AND enabled = true ORDER BY position',
    [masterId],
  );
  return rows;
}

/**
 * Полностью заменяет конфигурацию каскада мастера (PUT /api/cascade): upsert
 * настроек fallback и пересоздание ступеней. Должен вызываться в транзакции.
 *
 * @param {import('pg').ClientBase} db Клиент в транзакции.
 * @param {string} masterId Идентификатор мастера.
 * @param {object} config Новая конфигурация.
 * @param {object} config.settings Настройки fallback.
 * @param {boolean} config.settings.fallback_enabled Включён ли fallback.
 * @param {number} config.settings.fallback_offset_minutes За сколько минут до визита.
 * @param {string} config.settings.fallback_channel Канал уведомления мастера.
 * @param {Array<object>} config.steps Ступени (channel, position, enabled, offset_minutes, gap_minutes).
 * @returns {Promise<void>}
 */
export async function replaceConfig(db, masterId, { settings, steps }) {
  await db.query(
    `INSERT INTO core.cascade_settings
       (master_id, fallback_enabled, fallback_offset_minutes, fallback_channel)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (master_id) DO UPDATE
       SET fallback_enabled = EXCLUDED.fallback_enabled,
           fallback_offset_minutes = EXCLUDED.fallback_offset_minutes,
           fallback_channel = EXCLUDED.fallback_channel`,
    [
      masterId,
      settings.fallback_enabled,
      settings.fallback_offset_minutes,
      settings.fallback_channel,
    ],
  );
  await db.query('DELETE FROM core.cascade_step WHERE master_id = $1', [masterId]);
  for (const step of steps) {
    await db.query(
      `INSERT INTO core.cascade_step
         (master_id, channel, position, enabled, offset_minutes, gap_minutes)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        masterId,
        step.channel,
        step.position,
        step.enabled,
        step.offset_minutes,
        step.gap_minutes ?? null,
      ],
    );
  }
}
