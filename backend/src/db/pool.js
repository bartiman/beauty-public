import pg from 'pg';
import { config } from '../config/env.js';

const { Pool } = pg;

/**
 * Пул соединений с PostgreSQL.
 * Строка подключения берётся из ENV (DATABASE_URL) — указывает на
 * отдельную базу ne_zabyl в общем хосте db.
 */
export const pool = new Pool({ connectionString: config.databaseUrl });

/**
 * Выполняет SQL-запрос на пуле соединений.
 *
 * @param {string} text Текст SQL-запроса (с плейсхолдерами $1, $2, ...).
 * @param {Array<*>} [params] Параметры запроса.
 * @returns {Promise<import('pg').QueryResult>} Результат выполнения.
 */
export function query(text, params) {
  return pool.query(text, params);
}

/**
 * Выполняет переданную функцию внутри одной транзакции на выделенном клиенте.
 * BEGIN перед вызовом, COMMIT при успехе, ROLLBACK при ошибке; клиент всегда
 * возвращается в пул.
 *
 * @param {(client: import('pg').PoolClient) => Promise<*>} fn Тело транзакции;
 *   получает клиента для запросов в рамках транзакции.
 * @returns {Promise<*>} Результат fn.
 * @throws Любую ошибку из fn (после отката).
 */
export async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    // Транзакция зафиксирована, соединение исправно — возвращаем его в пул.
    client.release();
    return result;
  } catch (err) {
    // Пытаемся откатить. Если ROLLBACK прошёл — соединение исправно и
    // возвращается в пул как обычно (release без аргумента). Если ROLLBACK упал
    // — соединение в неопределённом состоянии (битый сокет / незавершённая
    // транзакция): помечаем его ошибкой через release(err), чтобы пул его
    // уничтожил, а не переиспользовал и не отравил последующие запросы.
    let connectionBroken = false;
    try {
      await client.query('ROLLBACK');
    } catch {
      connectionBroken = true;
    }
    client.release(connectionBroken ? err : undefined);
    throw err;
  }
}

/**
 * Проверяет доступность БД простым запросом SELECT 1.
 *
 * @returns {Promise<boolean>} true — соединение живо, false — БД недоступна.
 */
export async function checkConnection() {
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

/**
 * Корректно закрывает пул соединений (используется при graceful shutdown).
 *
 * @returns {Promise<void>}
 */
export async function closePool() {
  await pool.end();
}
