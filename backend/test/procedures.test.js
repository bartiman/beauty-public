/**
 * Контрактные тесты процедур/услуг (TDD): CRUD per-master, изоляция,
 * валидация длительности, глобальный справочник шаблонов.
 */

import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import { setupTestDatabase, truncateAll } from './helpers/db.js';
import { call } from './helpers/http.js';
import { registerMaster } from './helpers/cabinet.js';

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

describe('CRUD /api/procedures', () => {
  test('create -> list -> patch -> delete', async () => {
    const { cookie } = await registerMaster(app);

    const created = await call(app, 'post', '/api/procedures')
      .set('Cookie', cookie)
      .send({ name: 'Маникюр', duration_minutes: 60, price: 1500 });
    assert.equal(created.status, 201);
    assert.equal(created.body.procedure.name, 'Маникюр');
    assert.equal(created.body.procedure.duration_minutes, 60);
    const id = created.body.procedure.id;

    const list = await call(app, 'get', '/api/procedures').set('Cookie', cookie);
    assert.equal(list.status, 200);
    assert.equal(list.body.procedures.length, 1);

    const patched = await call(app, 'patch', `/api/procedures/${id}`)
      .set('Cookie', cookie)
      .send({ duration_minutes: 75 });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.procedure.duration_minutes, 75);

    const deleted = await call(app, 'delete', `/api/procedures/${id}`).set('Cookie', cookie);
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.body, { ok: true });

    const list2 = await call(app, 'get', '/api/procedures').set('Cookie', cookie);
    assert.equal(list2.body.procedures.length, 0);
  });

  test('duration_minutes = 0 -> 400 validation_error', async () => {
    const { cookie } = await registerMaster(app);
    const res = await call(app, 'post', '/api/procedures')
      .set('Cookie', cookie)
      .send({ name: 'Бесплатная', duration_minutes: 0 });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation_error');
  });

  test('PATCH/DELETE несуществующей процедуры -> 404', async () => {
    const { cookie } = await registerMaster(app);
    const fakeId = '00000000-0000-0000-0000-000000000000';

    const patch = await call(app, 'patch', `/api/procedures/${fakeId}`)
      .set('Cookie', cookie)
      .send({ duration_minutes: 30 });
    assert.equal(patch.status, 404);

    const del = await call(app, 'delete', `/api/procedures/${fakeId}`).set('Cookie', cookie);
    assert.equal(del.status, 404);
  });
});

describe('Процедуры — изоляция мастеров', () => {
  test('чужая процедура недоступна и не видна', async () => {
    const a = await registerMaster(app);
    const b = await registerMaster(app);

    const created = await call(app, 'post', '/api/procedures')
      .set('Cookie', a.cookie)
      .send({ name: 'Стрижка', duration_minutes: 40 });
    assert.equal(created.status, 201);
    const id = created.body.procedure.id;

    const patch = await call(app, 'patch', `/api/procedures/${id}`)
      .set('Cookie', b.cookie)
      .send({ duration_minutes: 10 });
    assert.equal(patch.status, 404);

    const del = await call(app, 'delete', `/api/procedures/${id}`).set('Cookie', b.cookie);
    assert.equal(del.status, 404);

    const list = await call(app, 'get', '/api/procedures').set('Cookie', b.cookie);
    assert.equal(list.body.procedures.length, 0);
  });
});

describe('Процедуры — обнуление nullable-полей (price)', () => {
  test('PATCH price=null стирает цену в NULL', async () => {
    const { cookie, master } = await registerMaster(app);

    const created = await call(app, 'post', '/api/procedures')
      .set('Cookie', cookie)
      .send({ name: 'Маникюр', duration_minutes: 60, price: 1500 });
    assert.equal(created.status, 201);
    const id = created.body.procedure.id;

    const patched = await call(app, 'patch', `/api/procedures/${id}`)
      .set('Cookie', cookie)
      .send({ price: null });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.procedure.price, null, 'price обнулён в ответе');

    const { rows } = await pool.query(
      'SELECT price FROM core.procedure WHERE id = $1 AND master_id = $2',
      [id, master.id],
    );
    assert.equal(rows[0].price, null, 'price должен быть NULL в БД');
  });
});

describe('GET /api/procedure-templates', () => {
  test('возвращает непустой сид (>=20), у каждого duration_minutes > 0', async () => {
    const { cookie } = await registerMaster(app);
    const res = await call(app, 'get', '/api/procedure-templates').set('Cookie', cookie);
    assert.equal(res.status, 200);
    assert.ok(res.body.templates.length >= 20, `ожидалось >=20 шаблонов, получено ${res.body.templates.length}`);
    for (const tpl of res.body.templates) {
      assert.ok(tpl.duration_minutes > 0, `duration_minutes должен быть > 0 у «${tpl.name}»`);
    }
  });

  test('без сессии -> 401', async () => {
    const res = await call(app, 'get', '/api/procedure-templates');
    assert.equal(res.status, 401);
  });
});
