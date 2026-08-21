/**
 * Тесты обслуживания auth-данных: очистка протухших сессий и токенов.
 *
 * Проверяют чистую функцию purgeExpiredAuth(): истёкшие сессии и
 * протухшие/использованные токены удаляются, живые остаются, счётчики верны,
 * повторный вызов идемпотентен. Работают на отдельной БД ne_zabyl_test.
 */

import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import { setupTestDatabase, truncateAll } from './helpers/db.js';

let pool;
let purgeExpiredAuth;

before(async () => {
  await setupTestDatabase();
  ({ pool } = await import('../src/db/pool.js'));
  ({ purgeExpiredAuth } = await import('../src/auth/maintenance.js'));
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll();
});

/**
 * Создаёт мастера для привязки сессий/токенов (FK на core.master).
 *
 * @returns {Promise<string>} Идентификатор созданного мастера.
 */
async function insertMaster() {
  const { rows } = await pool.query(
    `INSERT INTO core.master (name, email, password_hash)
     VALUES ($1, $2, $3) RETURNING id`,
    ['Тест Мастер', 'maint@example.com', '$argon2id$dummy-hash'],
  );
  return rows[0].id;
}

describe('purgeExpiredAuth()', () => {
  test('удаляет истёкшие сессии и протухшие/использованные токены, живые сохраняет', async () => {
    const masterId = await insertMaster();

    // Сессии: одна истёкшая, одна живая.
    await pool.query(
      `INSERT INTO core.session (master_id, token_hash, expires_at)
       VALUES ($1, 'sess-expired', now() - interval '1 hour'),
              ($1, 'sess-live',    now() + interval '1 hour')`,
      [masterId],
    );

    // Токены: истёкший, использованный (used_at), живой неиспользованный.
    await pool.query(
      `INSERT INTO core.auth_token (master_id, purpose, token_hash, expires_at, used_at)
       VALUES ($1, 'reset',  'tok-expired', now() - interval '1 hour', NULL),
              ($1, 'reset',  'tok-used',    now() + interval '1 hour', now()),
              ($1, 'verify', 'tok-live',    now() + interval '1 hour', NULL)`,
      [masterId],
    );

    const counts = await purgeExpiredAuth();

    assert.deepEqual(counts, { sessions: 1, tokens: 2 }, 'счётчики удалённых записей');

    const sessions = await pool.query('SELECT token_hash FROM core.session ORDER BY token_hash');
    assert.deepEqual(
      sessions.rows.map((r) => r.token_hash),
      ['sess-live'],
      'живая сессия должна остаться, истёкшая — удалена',
    );

    const tokens = await pool.query('SELECT token_hash FROM core.auth_token ORDER BY token_hash');
    assert.deepEqual(
      tokens.rows.map((r) => r.token_hash),
      ['tok-live'],
      'живой токен должен остаться, истёкший/использованный — удалены',
    );
  });

  test('идемпотентна: повторный вызов на чистой выборке -> нули', async () => {
    const masterId = await insertMaster();
    await pool.query(
      `INSERT INTO core.session (master_id, token_hash, expires_at)
       VALUES ($1, 'sess-expired', now() - interval '1 hour')`,
      [masterId],
    );

    const first = await purgeExpiredAuth();
    assert.deepEqual(first, { sessions: 1, tokens: 0 });

    const second = await purgeExpiredAuth();
    assert.deepEqual(second, { sessions: 0, tokens: 0 }, 'повторный прогон ничего не удаляет');
  });
});
