/**
 * Юнит-тесты withTransaction: управление жизненным циклом соединения при
 * ошибках. Соединение возвращается в пул только если оно заведомо исправно;
 * при неудавшемся ROLLBACK оно помечается битым (release(err)) и уничтожается,
 * чтобы не отравить пул незавершённой транзакцией.
 *
 * pool.connect подменяется на фейковый клиент — реальная БД не нужна.
 */

import { test, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import { pool, withTransaction } from '../src/db/pool.js';

const realConnect = pool.connect.bind(pool);

afterEach(() => {
  pool.connect = realConnect;
});

/**
 * Создаёт фейкового клиента пула с подконтрольным поведением ROLLBACK.
 *
 * @param {object} [opts] Параметры.
 * @param {boolean} [opts.rollbackFails] Должен ли ROLLBACK выбросить ошибку.
 * @returns {{client: object, calls: {released: Array<*>}}} Клиент и журнал вызовов.
 */
function makeFakeClient({ rollbackFails = false } = {}) {
  const calls = { released: [] };
  const client = {
    async query(sql) {
      if (sql === 'ROLLBACK' && rollbackFails) {
        throw new Error('rollback failed: broken socket');
      }
      return { rows: [], rowCount: 0 };
    },
    release(err) {
      calls.released.push(err);
    },
  };
  return { client, calls };
}

describe('withTransaction — освобождение соединения при ошибке', () => {
  test('успешный ROLLBACK -> release() без аргумента (соединение исправно)', async () => {
    const { client, calls } = makeFakeClient({ rollbackFails: false });
    pool.connect = async () => client;

    const boom = new Error('доменная ошибка внутри транзакции');
    await assert.rejects(
      withTransaction(async () => {
        throw boom;
      }),
      boom,
    );

    assert.equal(calls.released.length, 1, 'release вызван ровно один раз');
    assert.equal(calls.released[0], undefined, 'исправное соединение возвращается в пул без err');
  });

  test('неудавшийся ROLLBACK -> release(err) (битое соединение уничтожается)', async () => {
    const { client, calls } = makeFakeClient({ rollbackFails: true });
    pool.connect = async () => client;

    const boom = new Error('доменная ошибка внутри транзакции');
    await assert.rejects(
      withTransaction(async () => {
        throw boom;
      }),
      boom,
    );

    assert.equal(calls.released.length, 1, 'release вызван ровно один раз');
    assert.ok(calls.released[0] instanceof Error, 'битое соединение помечается ошибкой при release');
  });
});
