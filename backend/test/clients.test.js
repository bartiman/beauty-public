/**
 * Контрактные тесты карточек клиентов (TDD): CRUD, изоляция мастеров,
 * валидация, 152-ФЗ-стирание клиента вместе с его слотами.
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

describe('CRUD /api/clients', () => {
  test('create -> get -> list -> patch -> delete', async () => {
    const { cookie } = await registerMaster(app);

    const created = await call(app, 'post', '/api/clients')
      .set('Cookie', cookie)
      .send({ name: 'Иван', phone: '+79990001122', preferred_channel: 'telegram' });
    assert.equal(created.status, 201);
    assert.equal(created.body.client.name, 'Иван');
    assert.equal(created.body.client.preferred_channel, 'telegram');
    const id = created.body.client.id;

    const got = await call(app, 'get', `/api/clients/${id}`).set('Cookie', cookie);
    assert.equal(got.status, 200);
    assert.equal(got.body.client.phone, '+79990001122');

    const list = await call(app, 'get', '/api/clients').set('Cookie', cookie);
    assert.equal(list.status, 200);
    assert.equal(list.body.clients.length, 1);

    const patched = await call(app, 'patch', `/api/clients/${id}`)
      .set('Cookie', cookie)
      .send({ name: 'Иван Петров', telegram_username: 'ivan' });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.client.name, 'Иван Петров');
    assert.equal(patched.body.client.telegram_username, 'ivan');

    const deleted = await call(app, 'delete', `/api/clients/${id}`).set('Cookie', cookie);
    assert.equal(deleted.status, 200);
    assert.deepEqual(deleted.body, { ok: true });

    const after404 = await call(app, 'get', `/api/clients/${id}`).set('Cookie', cookie);
    assert.equal(after404.status, 404);
  });

  test('пустое имя -> 400 validation_error', async () => {
    const { cookie } = await registerMaster(app);
    const res = await call(app, 'post', '/api/clients').set('Cookie', cookie).send({ name: '' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation_error');
  });

  test('GET/PATCH/DELETE несуществующего клиента -> 404', async () => {
    const { cookie } = await registerMaster(app);
    const fakeId = '00000000-0000-0000-0000-000000000000';

    const get = await call(app, 'get', `/api/clients/${fakeId}`).set('Cookie', cookie);
    assert.equal(get.status, 404);

    const patch = await call(app, 'patch', `/api/clients/${fakeId}`)
      .set('Cookie', cookie)
      .send({ name: 'X' });
    assert.equal(patch.status, 404);

    const del = await call(app, 'delete', `/api/clients/${fakeId}`).set('Cookie', cookie);
    assert.equal(del.status, 404);
  });
});

describe('Карточка клиента — услуга через слот (§6.2)', () => {
  test('GET /api/clients/:id содержит slots с procedure_name и procedure_id', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const proc = await call(app, 'post', '/api/procedures')
      .set('Cookie', cookie)
      .send({ name: 'Маникюр', duration_minutes: 90 });
    assert.equal(proc.status, 201);
    const procId = proc.body.procedure.id;

    const slot = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, procedure_id: procId }));
    assert.equal(slot.status, 201);

    const card = await call(app, 'get', `/api/clients/${client.id}`).set('Cookie', cookie);
    assert.equal(card.status, 200);
    assert.ok(Array.isArray(card.body.client.slots) && card.body.client.slots.length > 0, 'ожидались слоты в карточке');

    const cardSlot = card.body.client.slots[0];
    assert.equal(cardSlot.procedure_name, 'Маникюр');
    assert.equal(cardSlot.procedure_id, procId);
  });
});

describe('Клиенты — изоляция мастеров', () => {
  test('чужой клиент недоступен (get/patch/delete -> 404), в списке не виден', async () => {
    const a = await registerMaster(app);
    const b = await registerMaster(app);
    const clientA = await createClient(app, a.cookie);

    const get = await call(app, 'get', `/api/clients/${clientA.id}`).set('Cookie', b.cookie);
    assert.equal(get.status, 404);

    const patch = await call(app, 'patch', `/api/clients/${clientA.id}`)
      .set('Cookie', b.cookie)
      .send({ name: 'Hack' });
    assert.equal(patch.status, 404);

    const del = await call(app, 'delete', `/api/clients/${clientA.id}`).set('Cookie', b.cookie);
    assert.equal(del.status, 404);

    const list = await call(app, 'get', '/api/clients').set('Cookie', b.cookie);
    assert.equal(list.body.clients.length, 0);
  });
});

describe('Клиенты — 152-ФЗ стирание', () => {
  test('DELETE клиента с активным слотом не падает на FK и сносит слоты', async () => {
    const { cookie, master } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const slot = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id }));
    assert.equal(slot.status, 201);

    const del = await call(app, 'delete', `/api/clients/${client.id}`).set('Cookie', cookie);
    assert.equal(del.status, 200);

    const { rows: slotRows } = await pool.query(
      'SELECT count(*)::int AS n FROM core.slot WHERE master_id = $1',
      [master.id],
    );
    assert.equal(slotRows[0].n, 0, 'слоты клиента должны быть удалены');

    const get = await call(app, 'get', `/api/clients/${client.id}`).set('Cookie', cookie);
    assert.equal(get.status, 404);
  });
});

describe('Клиенты — 152-ФЗ право на исправление (обнуление PII)', () => {
  test('PATCH с null стирает phone/email/telegram_username в NULL', async () => {
    const { cookie, master } = await registerMaster(app);

    const created = await call(app, 'post', '/api/clients')
      .set('Cookie', cookie)
      .send({
        name: 'Иван',
        phone: '+79990001122',
        email: 'ivan@example.com',
        telegram_username: 'ivan',
      });
    assert.equal(created.status, 201);
    const id = created.body.client.id;

    const patched = await call(app, 'patch', `/api/clients/${id}`)
      .set('Cookie', cookie)
      .send({ phone: null, email: null, telegram_username: null });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.client.phone, null);
    assert.equal(patched.body.client.email, null);
    assert.equal(patched.body.client.telegram_username, null);

    const { rows } = await pool.query(
      'SELECT phone, email, telegram_username FROM core.client WHERE id = $1 AND master_id = $2',
      [id, master.id],
    );
    assert.equal(rows[0].phone, null, 'phone должен быть NULL в БД');
    assert.equal(rows[0].email, null, 'email должен быть NULL в БД');
    assert.equal(rows[0].telegram_username, null, 'telegram_username должен быть NULL в БД');
  });

  test('частичный PATCH (null только phone) не трогает остальные поля', async () => {
    const { cookie } = await registerMaster(app);

    const created = await call(app, 'post', '/api/clients')
      .set('Cookie', cookie)
      .send({ name: 'Пётр', phone: '+79991112233', email: 'petr@example.com' });
    assert.equal(created.status, 201);
    const id = created.body.client.id;

    const patched = await call(app, 'patch', `/api/clients/${id}`)
      .set('Cookie', cookie)
      .send({ phone: null });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.client.phone, null, 'phone обнулён');
    assert.equal(patched.body.client.email, 'petr@example.com', 'email сохранён');
    assert.equal(patched.body.client.name, 'Пётр', 'name сохранён');
  });
});

describe('Клиенты — доступ', () => {
  test('без сессии -> 401', async () => {
    const res = await call(app, 'get', '/api/clients');
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'unauthorized');
  });
});
