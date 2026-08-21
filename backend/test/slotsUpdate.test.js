/**
 * Контрактные тесты переноса/изменения слота (PATCH /api/slots/:id) и
 * непокрытых негативов создания (дыры из QA-ревью 2b5):
 * приоритет длительности, сброс процедуры, ре-проверка пересечения с
 * исключением собственной строки, 404 на чужие client_id/procedure_id,
 * 400 на slotCreateSchema без процедуры и длительности, осенний DST fall-back,
 * исход no_show. Работают на отдельной БД ne_zabyl_test.
 */

import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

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
 * Длительность слота в минутах по его публичному представлению.
 *
 * @param {object} slot Слот из тела ответа (starts_at/ends_at — ISO-строки).
 * @returns {number} Длительность в минутах.
 */
function durationMinutes(slot) {
  return (new Date(slot.ends_at).getTime() - new Date(slot.starts_at).getTime()) / 60000;
}

/**
 * Создаёт процедуру мастера и возвращает её карточку.
 *
 * @param {string} cookie Cookie сессии мастера.
 * @param {string} name Название процедуры.
 * @param {number} durationMin Длительность в минутах.
 * @returns {Promise<object>} Карточка процедуры.
 */
async function createProcedure(cookie, name, durationMin) {
  const res = await call(app, 'post', '/api/procedures')
    .set('Cookie', cookie)
    .send({ name, duration_minutes: durationMin });
  assert.equal(res.status, 201, `createProcedure: ожидался 201, получено ${res.status}`);
  return res.body.procedure;
}

describe('PATCH /api/slots/:id — приоритет длительности и сброс процедуры', () => {
  test('явная duration_minutes имеет приоритет над процедурой; процедура всё равно обновляется', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);
    const proc90 = await createProcedure(cookie, 'Стрижка', 90);
    const proc120 = await createProcedure(cookie, 'Окрашивание', 120);

    const created = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send({ client_id: client.id, procedure_id: proc90.id, starts_at: '2026-06-20T10:00' });
    assert.equal(created.status, 201);
    assert.equal(durationMinutes(created.body.slot), 90);

    const patched = await call(app, 'patch', `/api/slots/${created.body.slot.id}`)
      .set('Cookie', cookie)
      .send({ procedure_id: proc120.id, duration_minutes: 30 });
    assert.equal(patched.status, 200);
    assert.equal(durationMinutes(patched.body.slot), 30, 'явная длительность должна победить процедуру');
    assert.equal(patched.body.slot.procedure_id, proc120.id, 'процедура должна обновиться');
  });

  test('без duration_minutes длительность берётся из новой процедуры', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);
    const proc120 = await createProcedure(cookie, 'Окрашивание', 120);

    const created = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-06-20T10:00', duration_minutes: 60 }));
    assert.equal(created.status, 201);
    assert.equal(durationMinutes(created.body.slot), 60);

    const patched = await call(app, 'patch', `/api/slots/${created.body.slot.id}`)
      .set('Cookie', cookie)
      .send({ procedure_id: proc120.id });
    assert.equal(patched.status, 200);
    assert.equal(durationMinutes(patched.body.slot), 120, 'длительность должна прийти из новой процедуры');
    assert.equal(patched.body.slot.procedure_id, proc120.id);
  });

  test('перенос только starts_at сохраняет прежнюю длительность', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const created = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-06-20T14:00', duration_minutes: 45 }));
    assert.equal(created.status, 201);

    const patched = await call(app, 'patch', `/api/slots/${created.body.slot.id}`)
      .set('Cookie', cookie)
      .send({ starts_at: '2026-06-20T16:00' });
    assert.equal(patched.status, 200);
    assert.equal(durationMinutes(patched.body.slot), 45, 'длительность должна сохраниться');
    assert.equal(
      new Date(patched.body.slot.starts_at).getTime(),
      new Date('2026-06-20T13:00:00Z').getTime(),
      'Europe/Moscow 16:00 = 13:00Z',
    );
  });

  test('procedure_id=null сбрасывает процедуру, длительность сохраняется', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);
    const proc = await createProcedure(cookie, 'Маникюр', 90);

    const created = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send({ client_id: client.id, procedure_id: proc.id, starts_at: '2026-06-20T10:00' });
    assert.equal(created.status, 201);
    assert.equal(created.body.slot.procedure_id, proc.id);

    const patched = await call(app, 'patch', `/api/slots/${created.body.slot.id}`)
      .set('Cookie', cookie)
      .send({ procedure_id: null });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.slot.procedure_id, null, 'процедура должна быть сброшена в null');
    assert.equal(durationMinutes(patched.body.slot), 90, 'длительность должна сохраниться');

    const { rows } = await pool.query('SELECT procedure_id FROM core.slot WHERE id = $1', [
      created.body.slot.id,
    ]);
    assert.equal(rows[0].procedure_id, null);
  });
});

describe('PATCH /api/slots/:id — ре-проверка пересечения (исключение своей строки)', () => {
  test('расширение длительности на собственный диапазон не считается пересечением (200)', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const created = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-06-20T14:00', duration_minutes: 60 }));
    assert.equal(created.status, 201);

    // Новый диапазон 14:00–15:30 пересекает прежний 14:00–15:00 того же слота:
    // без исключения своей строки получили бы ложный 409.
    const patched = await call(app, 'patch', `/api/slots/${created.body.slot.id}`)
      .set('Cookie', cookie)
      .send({ duration_minutes: 90 });
    assert.equal(patched.status, 200, 'перекрытие со своей же строкой не должно давать 409');
    assert.equal(durationMinutes(patched.body.slot), 90);
  });

  test('перенос на время другого активного слота -> 409 slot_overlap, исходный слот не изменён', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const a = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-06-20T14:00', duration_minutes: 60 }));
    assert.equal(a.status, 201);

    const b = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-06-20T16:00', duration_minutes: 60 }));
    assert.equal(b.status, 201);

    const patched = await call(app, 'patch', `/api/slots/${a.body.slot.id}`)
      .set('Cookie', cookie)
      .send({ starts_at: '2026-06-20T16:30' });
    assert.equal(patched.status, 409);
    assert.equal(patched.body.error.code, 'slot_overlap');

    const { rows } = await pool.query('SELECT starts_at FROM core.slot WHERE id = $1', [a.body.slot.id]);
    assert.equal(
      new Date(rows[0].starts_at).getTime(),
      new Date('2026-06-20T11:00:00Z').getTime(),
      'слот A должен остаться на прежнем времени (14:00 MSK = 11:00Z)',
    );
  });

  test('перенос с несуществующим procedure_id -> 404 procedure_not_found', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const created = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-06-20T10:00', duration_minutes: 60 }));
    assert.equal(created.status, 201);

    const patched = await call(app, 'patch', `/api/slots/${created.body.slot.id}`)
      .set('Cookie', cookie)
      .send({ procedure_id: randomUUID() });
    assert.equal(patched.status, 404);
    assert.equal(patched.body.error.code, 'procedure_not_found');
  });

  test('перенос с чужой (реально существующей у другого мастера) procedure_id -> 404 procedure_not_found', async () => {
    const a = await registerMaster(app);
    const b = await registerMaster(app);
    const clientA = await createClient(app, a.cookie);
    const procB = await createProcedure(b.cookie, 'Чужая процедура', 60);

    const created = await call(app, 'post', '/api/slots')
      .set('Cookie', a.cookie)
      .send(slotPayload({ client_id: clientA.id, starts_at: '2026-06-20T10:00', duration_minutes: 60 }));
    assert.equal(created.status, 201);

    // Изоляция по master_id: чужая процедура не должна применяться даже при
    // валидном существующем id.
    const patched = await call(app, 'patch', `/api/slots/${created.body.slot.id}`)
      .set('Cookie', a.cookie)
      .send({ procedure_id: procB.id });
    assert.equal(patched.status, 404);
    assert.equal(patched.body.error.code, 'procedure_not_found');
  });
});

describe('POST /api/slots — негативы ссылок и схемы', () => {
  test('чужой client_id -> 404 client_not_found', async () => {
    const a = await registerMaster(app);
    const b = await registerMaster(app);
    const clientB = await createClient(app, b.cookie);

    const res = await call(app, 'post', '/api/slots')
      .set('Cookie', a.cookie)
      .send(slotPayload({ client_id: clientB.id }));
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'client_not_found');
  });

  test('несуществующий client_id -> 404 client_not_found', async () => {
    const { cookie } = await registerMaster(app);

    const res = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: randomUUID() }));
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'client_not_found');
  });

  test('несуществующий procedure_id -> 404 procedure_not_found', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    // Без duration_minutes сервер обязан проверить процедуру на принадлежность.
    const res = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send({ client_id: client.id, procedure_id: randomUUID(), starts_at: '2026-06-20T10:00' });
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'procedure_not_found');
  });

  test('чужой (реально существующий у другого мастера) procedure_id -> 404 procedure_not_found', async () => {
    const a = await registerMaster(app);
    const b = await registerMaster(app);
    const clientA = await createClient(app, a.cookie);
    const procB = await createProcedure(b.cookie, 'Чужая процедура', 60);

    // Изоляция по master_id: существующая чужая процедура не должна проходить.
    const res = await call(app, 'post', '/api/slots')
      .set('Cookie', a.cookie)
      .send({ client_id: clientA.id, procedure_id: procB.id, starts_at: '2026-06-20T10:00' });
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'procedure_not_found');
  });

  test('без procedure и без duration -> 400 validation_error', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const res = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send({ client_id: client.id, starts_at: '2026-06-20T10:00' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation_error');
  });
});

describe('POST /api/slots — осенний DST fall-back (двойной час)', () => {
  test('неоднозначное время разрешается детерминированно в один момент (201)', async () => {
    // America/New_York 2026-11-01: в 02:00 EDT часы переводятся назад на 01:00
    // EST, поэтому 01:30 существует дважды (EDT и EST). Сервер обязан принять
    // запись (в отличие от несуществующего gap-времени) и выбрать ранний
    // момент — 01:30 EDT = 05:30Z.
    const { cookie, master } = await registerMaster(app, { timezone: 'America/New_York' });
    const client = await createClient(app, cookie);

    const res = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id, starts_at: '2026-11-01T01:30', duration_minutes: 60 }));
    assert.equal(res.status, 201);
    assert.equal(
      new Date(res.body.slot.starts_at).getTime(),
      new Date('2026-11-01T05:30:00Z').getTime(),
      'осенний двойной час должен разрешаться в ранний момент (EDT, 05:30Z)',
    );

    const { rows } = await pool.query('SELECT count(*)::int AS n FROM core.slot WHERE master_id = $1', [
      master.id,
    ]);
    assert.equal(rows[0].n, 1);
  });
});

describe('POST /api/slots/:id/outcome — no_show', () => {
  test('исход no_show проставляется', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    const created = await call(app, 'post', '/api/slots')
      .set('Cookie', cookie)
      .send(slotPayload({ client_id: client.id }));
    assert.equal(created.status, 201);

    // Исход допустим только для завершившегося визита (backend-guard ends_at<=now).
    // Переносим слот в реальное прошлое, чтобы тест не зависел от настенных часов.
    await pool.query(
      `UPDATE core.slot
          SET starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour'
        WHERE id = $1`,
      [created.body.slot.id],
    );

    const res = await call(app, 'post', `/api/slots/${created.body.slot.id}/outcome`)
      .set('Cookie', cookie)
      .send({ outcome: 'no_show' });
    assert.equal(res.status, 200);
    assert.equal(res.body.slot.status, 'no_show');
  });
});
