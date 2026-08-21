/**
 * Тесты атомарного потребления одноразовых токенов (core.auth_token).
 *
 * Проверяют authTokenModel.consume(): первый вызов гасит и возвращает токен,
 * любой повторный вызов на том же токене возвращает null (одноразовость без
 * TOCTOU-гонки), истёкший токен не потребляется. Работают на ne_zabyl_test.
 */

import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import { setupTestDatabase, truncateAll } from './helpers/db.js';

let pool;
let authTokenModel;

before(async () => {
  await setupTestDatabase();
  ({ pool } = await import('../src/db/pool.js'));
  authTokenModel = await import('../src/models/authToken.js');
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll();
});

/**
 * Создаёт мастера для привязки токенов (FK на core.master).
 *
 * @returns {Promise<string>} Идентификатор созданного мастера.
 */
async function insertMaster() {
  const { rows } = await pool.query(
    `INSERT INTO core.master (name, email, password_hash)
     VALUES ($1, $2, $3) RETURNING id`,
    ['Тест Мастер', 'token@example.com', '$argon2id$dummy-hash'],
  );
  return rows[0].id;
}

/**
 * Вставляет токен заданного назначения с указанным сроком жизни.
 *
 * @param {string} masterId Идентификатор мастера.
 * @param {string} purpose Назначение токена (reset|verify).
 * @param {string} tokenHash Хэш токена.
 * @param {string} expiresInterval SQL-интервал относительно now() (напр. "1 hour").
 * @returns {Promise<void>}
 */
async function insertToken(masterId, purpose, tokenHash, expiresInterval) {
  await pool.query(
    `INSERT INTO core.auth_token (master_id, purpose, token_hash, expires_at)
     VALUES ($1, $2, $3, now() + interval '${expiresInterval}')`,
    [masterId, purpose, tokenHash],
  );
}

describe('authTokenModel.consume()', () => {
  test('первый вызов гасит и возвращает токен, второй -> null (одноразовость)', async () => {
    const masterId = await insertMaster();
    await insertToken(masterId, 'reset', 'tok-once', '1 hour');

    const first = await authTokenModel.consume('tok-once', 'reset');
    assert.ok(first, 'первый consume должен вернуть строку токена');
    assert.equal(first.master_id, masterId);
    assert.equal(first.purpose, 'reset');
    assert.ok(first.used_at, 'used_at должен быть проставлен при потреблении');

    const second = await authTokenModel.consume('tok-once', 'reset');
    assert.equal(second, null, 'повторный consume погашенного токена -> null');
  });

  test('истёкший токен -> null', async () => {
    const masterId = await insertMaster();
    await insertToken(masterId, 'reset', 'tok-expired', '-1 hour');

    const result = await authTokenModel.consume('tok-expired', 'reset');
    assert.equal(result, null, 'истёкший токен не потребляется');
  });

  test('несовпадение purpose -> null (reset-токен не гасится как verify)', async () => {
    const masterId = await insertMaster();
    await insertToken(masterId, 'reset', 'tok-purpose', '1 hour');

    const result = await authTokenModel.consume('tok-purpose', 'verify');
    assert.equal(result, null, 'токен с другим назначением не потребляется');
  });
});
