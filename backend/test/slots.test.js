/**
 * Контрактные тесты слотов-записей (TDD): бронирование, анти-double-booking
 * (конкурентный и последовательный), таймзоны, отмена/исход, изоляция мастеров.
 * Работают на отдельной БД ne_zabyl_test.
 */

import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import { setupTestDatabase, truncateAll } from './helpers/db.js';
import { call } from './helpers/http.js';
import { registerMaster, createClient, slotPayload } from './helpers/cabinet.js';

let app;
let pool;

before(async () => {
  await setupTestDatabase();
  ({ pool } = await import('../src/db/pool.js'));
  const { createApp } = await import('../src/app.js');
  app = createApp();
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll();
});

/**
 * Считает количество слотов мастера в БД.
 *
 * @param {string} masterId Идентификатор мастера.
 * @returns {Promise<number>} Число слотов.
 */
async function slotCount(masterId) {
  const { rows } = await pool.query(
    'SELECT count(*)::int AS n FROM core.slot WHERE master_id = $1',
    [masterId],
  );
  return rows[0].n;
}

describe('POST /api/slots — анти-double-booking', () => {
  test('конкурентные одинаковые запросы -> ровно один 201, один 409 slot_overlap, слот один', async () => {
    const { cookie, master } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const payload = slotPayload({ client_id: client.id });
    const [a, b] = await Promise.all([
      call(app, 'post', '/api/slots').set('Cookie', cookie).send(payload),
      call(app, 'post', '/api/slots').set('Cookie', cookie).send(payload),
    ]);

    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [201, 409], `ожидались 201 и 409, получено ${statuses}`);
    const conflict = [a, b].find((r) => r.status === 409);
    assert.equal(conflict.body.error.code, 'slot_overlap');
    assert.equal(await slotCount(master.id), 1, 'в БД должен остаться ровно один слот');
  });

  test('последовательное пересечение -> 409 slot_overlap', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const first = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-06-20T14:00', duration_minutes: 60 }));
    assert.equal(first.status, 201);

    const second = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-06-20T14:30', duration_minutes: 60 }));
    assert.equal(second.status, 409);
    assert.equal(second.body.error.code, 'slot_overlap');
  });

  test('смежные слоты не пересекаются (диапазон [)) -> оба 201', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const first = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-06-20T14:00', duration_minutes: 60 }));
    assert.equal(first.status, 201);

    const second = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-06-20T15:00', duration_minutes: 60 }));
    assert.equal(second.status, 201);
  });
});

describe('POST /api/slots — таймзоны и длительность', () => {
  test('настенное время мастера переводится в UTC по таймзоне', async () => {
    const { cookie, master } = await registerMaster(app, { timezone: 'Europe/Moscow' });
    const client = await createClient(app, cookie);

    const res = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-06-20T14:00', duration_minutes: 60 }));
    assert.equal(res.status, 201);

    const { rows } = await pool.query(
      'SELECT starts_at, ends_at FROM core.slot WHERE master_id = $1',
      [master.id],
    );
    assert.equal(rows.length, 1);
    assert.equal(
      new Date(rows[0].starts_at).getTime(),
      new Date('2026-06-20T11:00:00Z').getTime(),
      'Europe/Moscow 14:00 = 11:00Z',
    );
    assert.equal(
      new Date(rows[0].ends_at).getTime(),
      new Date('2026-06-20T12:00:00Z').getTime(),
      'конец визита = 12:00Z',
    );
  });

  test('календарно-невалидная дата (31 февраля) -> 400 validation_error', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const res = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-02-31T10:00', duration_minutes: 60 }));
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation_error');
  });

  test('несуществующее в DST-gap время (переход на летнее) -> 400 validation_error', async () => {
    const { cookie } = await registerMaster(app, { timezone: 'America/New_York' });
    const client = await createClient(app, cookie);

    // 2026-03-08 02:30 EST не существует: в 02:00 часы переводятся на 03:00.
    const res = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-03-08T02:30', duration_minutes: 60 }));
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation_error');
  });

  test('валидное время в DST-зоне переводится в UTC (05:00 EDT = 09:00Z)', async () => {
    const { cookie, master } = await registerMaster(app, { timezone: 'America/New_York' });
    const client = await createClient(app, cookie);

    const res = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-03-08T05:00', duration_minutes: 60 }));
    assert.equal(res.status, 201);

    const { rows } = await pool.query(
      'SELECT starts_at FROM core.slot WHERE master_id = $1',
      [master.id],
    );
    assert.equal(rows.length, 1);
    assert.equal(
      new Date(rows[0].starts_at).getTime(),
      new Date('2026-03-08T09:00:00Z').getTime(),
      'America/New_York 05:00 EDT = 09:00Z',
    );
  });

  test('длительность берётся из процедуры, если duration_minutes не передан', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const proc = await call(app, 'post', '/api/procedures')
      .set('Cookie', cookie)
      .send({ name: 'Окрашивание', duration_minutes: 90 });
    assert.equal(proc.status, 201);

    const res = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send({ client_id: client.id, procedure_id: proc.body.procedure.id, starts_at: '2026-06-20T10:00' });
    assert.equal(res.status, 201);

    const durationMin =
      (new Date(res.body.slot.ends_at).getTime() - new Date(res.body.slot.starts_at).getTime()) /
      60000;
    assert.equal(durationMin, 90);
  });
});

describe('POST /api/slots/:id/cancel + outcome', () => {
  test('отменённый слот освобождает время -> новый слот на то же время 201', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const first = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id }));
    assert.equal(first.status, 201);

    const cancel = await call(app, 'post', `/api/slots/${first.body.slot.id}/cancel`).set(
      'Cookie',
      cookie,
    );
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.slot.status, 'cancelled');

    const second = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id }));
    assert.equal(second.status, 201);
  });

  test('outcome completed проставляется; невалидный outcome -> 400', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const slot = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id }));
    assert.equal(slot.status, 201);

    // Исход допустим только для завершившегося визита (backend-guard ends_at<=now).
    // Переносим слот в реальное прошлое, чтобы тест не зависел от настенных часов.
    await pool.query(
      `UPDATE core.slot
          SET starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour'
        WHERE id = $1`,
      [slot.body.slot.id],
    );

    const ok = await call(app, 'post', `/api/slots/${slot.body.slot.id}/outcome`)
      .set('Cookie', cookie)
      .send({ outcome: 'completed' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.slot.status, 'completed');

    const bad = await call(app, 'post', `/api/slots/${slot.body.slot.id}/outcome`)
      .set('Cookie', cookie)
      .send({ outcome: 'whatever' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'validation_error');
  });
});

describe('Слоты — guard переходов статуса', () => {
  /**
   * Создаёт активный слот завершившегося визита (ends_at в реальном прошлом) и
   * возвращает его id и cookie мастера. Сдвиг в прошлое делает тесты исхода
   * детерминированными независимо от настенных часов (backend-guard допускает
   * ручной исход только для завершившегося визита); для отмены время не важно.
   *
   * @returns {Promise<{cookie: string, slotId: string}>} Cookie и id слота.
   */
  async function createActiveSlot() {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);
    const slot = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id }));
    assert.equal(slot.status, 201);
    await pool.query(
      `UPDATE core.slot
          SET starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour'
        WHERE id = $1`,
      [slot.body.slot.id],
    );
    return { cookie, slotId: slot.body.slot.id };
  }

  test('outcome на отменённом слоте -> 409 invalid_status_transition', async () => {
    const { cookie, slotId } = await createActiveSlot();

    const cancel = await call(app, 'post', `/api/slots/${slotId}/cancel`).set('Cookie', cookie);
    assert.equal(cancel.status, 200);

    const outcome = await call(app, 'post', `/api/slots/${slotId}/outcome`)
      .set('Cookie', cookie)
      .send({ outcome: 'completed' });
    assert.equal(outcome.status, 409);
    assert.equal(outcome.body.error.code, 'invalid_status_transition');
  });

  test('cancel завершённого слота -> 409 invalid_status_transition', async () => {
    const { cookie, slotId } = await createActiveSlot();

    const outcome = await call(app, 'post', `/api/slots/${slotId}/outcome`)
      .set('Cookie', cookie)
      .send({ outcome: 'completed' });
    assert.equal(outcome.status, 200);

    const cancel = await call(app, 'post', `/api/slots/${slotId}/cancel`).set('Cookie', cookie);
    assert.equal(cancel.status, 409);
    assert.equal(cancel.body.error.code, 'invalid_status_transition');
  });

  test('повторная отмена слота -> 409 invalid_status_transition', async () => {
    const { cookie, slotId } = await createActiveSlot();

    const first = await call(app, 'post', `/api/slots/${slotId}/cancel`).set('Cookie', cookie);
    assert.equal(first.status, 200);

    const second = await call(app, 'post', `/api/slots/${slotId}/cancel`).set('Cookie', cookie);
    assert.equal(second.status, 409);
    assert.equal(second.body.error.code, 'invalid_status_transition');
  });
});

describe('Слоты — guard времени ручного исхода (нельзя гасить будущий визит)', () => {
  /**
   * Создаёт активный слот и принудительно сдвигает его время в БД, чтобы
   * детерминированно (независимо от настенных часов) задать «визит в будущем»
   * или «визит завершился» относительно серверного now().
   *
   * @param {string} offset Значение интервала Postgres (напр. '1 day',
   *   '-2 hours') — смещение от now() для starts_at; ends_at ставится на час
   *   позже starts_at.
   * @returns {Promise<{cookie: string, slotId: string}>} Cookie и id слота.
   */
  async function createSlotAt(offset) {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);
    const slot = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id }));
    assert.equal(slot.status, 201);
    const slotId = slot.body.slot.id;
    await pool.query(
      `UPDATE core.slot
          SET starts_at = now() + $2::interval,
              ends_at = now() + $2::interval + interval '1 hour'
        WHERE id = $1`,
      [slotId, offset],
    );
    return { cookie, slotId };
  }

  /**
   * Возвращает статус слота напрямую из БД.
   *
   * @param {string} slotId Идентификатор слота.
   * @returns {Promise<string>} Текущий статус слота.
   */
  async function statusOf(slotId) {
    const { rows } = await pool.query('SELECT status FROM core.slot WHERE id = $1', [slotId]);
    return rows[0].status;
  }

  test('исход будущему (ещё не завершённому) визиту -> 409 slot_not_finished, статус не меняется', async () => {
    const { cookie, slotId } = await createSlotAt('1 day');

    const outcome = await call(app, 'post', `/api/slots/${slotId}/outcome`)
      .set('Cookie', cookie)
      .send({ outcome: 'completed' });

    assert.equal(outcome.status, 409);
    assert.equal(outcome.body.error.code, 'slot_not_finished');
    assert.equal(await statusOf(slotId), 'scheduled');
  });

  test('исход no_show будущему визиту -> 409 slot_not_finished, статус не меняется', async () => {
    const { cookie, slotId } = await createSlotAt('2 hours');

    const outcome = await call(app, 'post', `/api/slots/${slotId}/outcome`)
      .set('Cookie', cookie)
      .send({ outcome: 'no_show' });

    assert.equal(outcome.status, 409);
    assert.equal(outcome.body.error.code, 'slot_not_finished');
    assert.equal(await statusOf(slotId), 'scheduled');
  });

  test('исход завершившемуся (ends_at <= now) визиту -> 200, статус проставлен', async () => {
    const { cookie, slotId } = await createSlotAt('-2 hours');

    const outcome = await call(app, 'post', `/api/slots/${slotId}/outcome`)
      .set('Cookie', cookie)
      .send({ outcome: 'completed' });

    assert.equal(outcome.status, 200);
    assert.equal(outcome.body.slot.status, 'completed');
    assert.equal(await statusOf(slotId), 'completed');
  });

  test('cancel будущего визита по-прежнему работает (guard времени только для исхода)', async () => {
    const { cookie, slotId } = await createSlotAt('1 day');

    const cancel = await call(app, 'post', `/api/slots/${slotId}/cancel`).set('Cookie', cookie);

    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.slot.status, 'cancelled');
  });
});

describe('Слоты — изоляция мастеров', () => {
  test('мастер B не видит и не меняет слот мастера A', async () => {
    const a = await registerMaster(app);
    const b = await registerMaster(app);
    const clientA = await createClient(app, a.cookie);

    const created = await call(app, 'post', '/api/slots')
      .set('Cookie', a.cookie)
      .send(slotPayload({ client_id: clientA.id }));
    assert.equal(created.status, 201);
    const slotId = created.body.slot.id;

    // GET range мастера B — пусто.
    const range = await call(app, 'get', '/api/slots?from=2026-06-20&to=2026-06-21').set(
      'Cookie',
      b.cookie,
    );
    assert.equal(range.status, 200);
    assert.equal(range.body.slots.length, 0);

    // PATCH/cancel/outcome чужого слота -> 404.
    const patch = await call(app, 'patch', `/api/slots/${slotId}`)
      .set('Cookie', b.cookie)
      .send({ starts_at: '2026-06-20T16:00' });
    assert.equal(patch.status, 404);

    const cancel = await call(app, 'post', `/api/slots/${slotId}/cancel`).set('Cookie', b.cookie);
    assert.equal(cancel.status, 404);

    const outcome = await call(app, 'post', `/api/slots/${slotId}/outcome`)
      .set('Cookie', b.cookie)
      .send({ outcome: 'completed' });
    assert.equal(outcome.status, 404);
  });
});

describe('POST /api/slots/:id/cancel — устойчивость к сбою гашения каскада', () => {
  test('сбой cancelForSlot после успешного UPDATE -> 200, слот отменён (не 500)', async (t) => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const created = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id }));
    assert.equal(created.status, 201);
    const slotId = created.body.slot.id;

    // Делаем гашение каскада (UPDATE core.notification) детерминированно
    // падающим, не затрагивая остальные запросы. Перехватываем выдачу клиента
    // из пула и подменяем его query только для запроса к core.notification.
    //
    // Тонкости pg-pool: connect и query вызываются и в promise-форме
    // (withTransaction: await pool.connect(), client.query('BEGIN')), и в
    // callback-форме (pool.query внутри зовёт connect(cb) и query(text, values,
    // cb) — это путь setStatus). Мок обязан поддержать обе, иначе обычные
    // запросы зависнут на потерянном колбэке. Подмену снимаем при release —
    // иначе мутированный клиент вернётся в пул и отравит следующие тесты.
    const realConnect = pool.connect.bind(pool);
    const patchClient = (dbClient) => {
      const realQuery = dbClient.query.bind(dbClient);
      const realRelease = dbClient.release.bind(dbClient);
      dbClient.query = (...args) => {
        const text = args[0];
        if (typeof text === 'string' && text.includes('core.notification')) {
          return Promise.reject(new Error('boom: cancelForSlot'));
        }
        return realQuery(...args);
      };
      dbClient.release = (...args) => {
        dbClient.query = realQuery;
        dbClient.release = realRelease;
        return realRelease(...args);
      };
      return dbClient;
    };
    t.mock.method(pool, 'connect', (cb) => {
      const promise = realConnect().then(patchClient);
      if (typeof cb === 'function') {
        promise.then((dbClient) => cb(null, dbClient), (err) => cb(err));
        return undefined;
      }
      return promise;
    });

    const cancel = await call(app, 'post', `/api/slots/${slotId}/cancel`).set('Cookie', cookie);
    assert.equal(cancel.status, 200, 'сбой гашения каскада не должен давать 500');
    assert.equal(cancel.body.slot.status, 'cancelled');

    // Состояние согласовано: статус слота зафиксирован, несмотря на сбой каскада.
    const { rows } = await pool.query('SELECT status FROM core.slot WHERE id = $1', [slotId]);
    assert.equal(rows[0].status, 'cancelled');
  });
});

describe('Слоты — единый источник ACTIVE_STATUSES', () => {
  test('ACTIVE_STATUSES экспортируется из slotService как единый источник', async () => {
    const { ACTIVE_STATUSES } = await import('../src/services/slotService.js');
    assert.deepEqual(ACTIVE_STATUSES, ['scheduled', 'confirmed']);
  });
});

describe('Слоты — доступ', () => {
  test('без сессии любой /api/slots -> 401', async () => {
    const list = await call(app, 'get', '/api/slots?from=2026-06-20&to=2026-06-21');
    assert.equal(list.status, 401);
    assert.equal(list.body.error.code, 'unauthorized');

    const create = await call(app, 'post', '/api/slots').send(slotPayload({ client_id: 'x' }));
    assert.equal(create.status, 401);
  });

  test('GET /api/slots без from/to -> 400 validation_error', async () => {
    const { cookie } = await registerMaster(app);
    const res = await call(app, 'get', '/api/slots').set('Cookie', cookie);
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation_error');
  });
});
