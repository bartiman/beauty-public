/**
 * Помощник для тестовой БД: создание базы, прогон миграций, очистка таблиц.
 *
 * Используется в тестах аутентификации. Работает только с тестовой базой
 * (ENV DATABASE_URL, выставляется в test/setup.js на ne_zabyl_test).
 */

import pg from 'pg';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { runner } from 'node-pg-migrate';

const { Client } = pg;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '..', '..', 'migrations');

/**
 * Подменяет имя базы в connection string на maintenance-базу `postgres`,
 * чтобы можно было выполнить CREATE DATABASE целевой тестовой базы.
 *
 * @param {string} url Исходная строка подключения.
 * @returns {{ maintenanceUrl: string, dbName: string }} URL к postgres и имя целевой БД.
 */
function splitConnectionString(url) {
  const parsed = new URL(url);
  const dbName = parsed.pathname.replace(/^\//, '');
  parsed.pathname = '/postgres';
  return { maintenanceUrl: parsed.toString(), dbName };
}

/**
 * Создаёт тестовую БД, если её ещё нет (через подключение к maintenance-базе).
 *
 * @returns {Promise<void>}
 */
export async function ensureTestDatabase() {
  const url = process.env.DATABASE_URL;
  const { maintenanceUrl, dbName } = splitConnectionString(url);
  const client = new Client({ connectionString: maintenanceUrl });
  await client.connect();
  try {
    const { rows } = await client.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [dbName],
    );
    if (rows.length === 0) {
      // Имя базы нельзя параметризовать — оно валидируется как идентификатор.
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(dbName)) {
        throw new Error(`Недопустимое имя тестовой БД: ${dbName}`);
      }
      await client.query(`CREATE DATABASE "${dbName}"`);
    }
  } finally {
    await client.end();
  }
}

/**
 * Прогоняет все миграции вверх на тестовой БД (программный runner).
 *
 * @returns {Promise<void>}
 */
export async function runMigrations() {
  await runner({
    databaseUrl: process.env.DATABASE_URL,
    dir: migrationsDir,
    direction: 'up',
    migrationsTable: 'pgmigrations',
    count: Infinity,
    verbose: false,
    log: () => {},
  });
}

/**
 * Удаляет тестовую БД целиком (через подключение к maintenance-базе).
 *
 * Используется обёрткой test-runner.js для зачистки уникальной per-прогон базы
 * после завершения тестов. WITH (FORCE) обрывает чужие открытые подключения,
 * чтобы DROP не падал на висящих сессиях (Postgres 16+).
 *
 * @returns {Promise<void>}
 * @throws {Error} Если имя БД не проходит валидацию идентификатора.
 */
export async function dropTestDatabase() {
  const url = process.env.DATABASE_URL;
  const { maintenanceUrl, dbName } = splitConnectionString(url);
  // Имя базы нельзя параметризовать — оно валидируется как идентификатор.
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(dbName)) {
    throw new Error(`Недопустимое имя тестовой БД: ${dbName}`);
  }
  const client = new Client({ connectionString: maintenanceUrl });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
  } finally {
    await client.end();
  }
}

/**
 * Полная подготовка тестовой БД: создать базу и накатить миграции.
 * Вызывается один раз перед набором тестов.
 *
 * Если выставлен флаг TEST_DB_READY === "1", обёртка test-runner.js уже создала
 * уникальную per-прогон БД и накатила миграции — повторять не нужно, выходим сразу.
 *
 * @returns {Promise<void>}
 */
export async function setupTestDatabase() {
  if (process.env.TEST_DB_READY === '1') {
    return;
  }
  await ensureTestDatabase();
  await runMigrations();
}

/**
 * Очищает данные между тестами: сессии, токены и мастера каскадно.
 *
 * @returns {Promise<void>}
 */
export async function truncateAll() {
  const { pool } = await import('../../src/db/pool.js');
  await pool.query(
    'TRUNCATE core.session, core.auth_token, core.master RESTART IDENTITY CASCADE',
  );
}
