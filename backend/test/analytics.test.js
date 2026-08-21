/**
 * Контрактные тесты эндпоинтов аналитики (ARCHITECTURE §6.6, §11).
 *
 * Все маршруты под requireAuth, изоляция строго по req.master.id, диапазон
 * from/to — настенное время мастера (полуоткрытый интервал [from, to)). Слоты
 * расставляются по статусам/времени через pool.query, строки лога — через
 * messageLogModel.insert. Работают на отдельной БД ne_zabyl_test.
 */

import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import { setupTestDatabase, truncateAll } from './helpers/db.js';
import { call } from './helpers/http.js';
import { registerMaster, createClient, slotPayload } from './helpers/cabinet.js';

let app;
let pool;
let messageLogModel;

before(async () => {
  await setupTestDatabase();
  ({ pool } = await import('../src/db/pool.js'));
  messageLogModel = await import('../src/models/messageLog.js');
  const { createApp } = await import('../src/app.js');
  app = createApp();
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll();
});

let slotSeq = 0;

/**
 * Создаёт слот мастера через API (scheduled) и возвращает его id. Время
 * создания уникально, чтобы scheduled-слоты не пересекались (анти-overlap).
 *
 * @param {string} cookie Cookie сессии мастера.
 * @param {string} clientId Идентификатор клиента.
 * @returns {Promise<string>} Идентификатор созданного слота.
 */
async function createSlot(cookie, clientId) {
  slotSeq += 1;
  const day = String((slotSeq % 27) + 1).padStart(2, '0');
  const res = await call(app, 'post', '/api/slots')
    .set('Cookie', cookie)
    .send(slotPayload({ client_id: clientId, starts_at: `2030-01-${day}T10:00`, duration_minutes: 60 }));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.slot.id;
}

/**
 * Принудительно выставляет статус, интервал и ответ клиента слота.
 *
 * @param {string} slotId Идентификатор слота.
 * @param {object} fields Поля.
 * @param {string} fields.status Статус core.slot_status.
 * @param {string} fields.startsAt Начало интервала (ISO, UTC).
 * @param {string} fields.endsAt Конец интервала (ISO, UTC).
 * @param {string} [fields.clientResponse] Ответ клиента (none|confirmed|cancelled).
 * @returns {Promise<void>}
 */
async function forceSlot(slotId, { status, startsAt, endsAt, clientResponse = 'none' }) {
  await pool.query(
    `UPDATE core.slot
        SET status = $2, starts_at = $3, ends_at = $4, client_response = $5
      WHERE id = $1`,
    [slotId, status, startsAt, endsAt, clientResponse],
  );
}

describe('GET /api/analytics/summary', () => {
  test('точные счётчики по статусам и confirmed_rate; вне периода и чужой мастер не считаются', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);

    // Пять слотов разных статусов внутри периода (МSK, 2026-09-02).
    const completed = await createSlot(cookie, client.id);
    const noShow = await createSlot(cookie, client.id);
    const cancelled = await createSlot(cookie, client.id);
    const confirmed = await createSlot(cookie, client.id);
    const scheduled = await createSlot(cookie, client.id);
    await forceSlot(completed, { status: 'completed', startsAt: '2026-09-02T08:00:00Z', endsAt: '2026-09-02T09:00:00Z', clientResponse: 'confirmed' });
    await forceSlot(noShow, { status: 'no_show', startsAt: '2026-09-02T10:00:00Z', endsAt: '2026-09-02T11:00:00Z' });
    await forceSlot(cancelled, { status: 'cancelled', startsAt: '2026-09-02T12:00:00Z', endsAt: '2026-09-02T13:00:00Z', clientResponse: 'cancelled' });
    await forceSlot(confirmed, { status: 'confirmed', startsAt: '2026-09-02T14:00:00Z', endsAt: '2026-09-02T15:00:00Z', clientResponse: 'confirmed' });
    await forceSlot(scheduled, { status: 'scheduled', startsAt: '2026-09-02T16:00:00Z', endsAt: '2026-09-02T17:00:00Z' });

    // Слот вне периода — не считается.
    const outside = await createSlot(cookie, client.id);
    await forceSlot(outside, { status: 'completed', startsAt: '2026-09-20T08:00:00Z', endsAt: '2026-09-20T09:00:00Z' });

    // Слот другого мастера в периоде — не считается.
    const other = await registerMaster(app);
    const otherClient = await createClient(app, other.cookie);
    const otherSlot = await createSlot(other.cookie, otherClient.id);
    await forceSlot(otherSlot, { status: 'completed', startsAt: '2026-09-02T08:00:00Z', endsAt: '2026-09-02T09:00:00Z', clientResponse: 'confirmed' });

    const res = await call(app, 'get', '/api/analytics/summary?from=2026-09-01&to=2026-09-08').set('Cookie', cookie);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body, {
      total: 5,
      completed: 1,
      no_show: 1,
      cancelled: 1,
      confirmed: 1,
      scheduled: 1,
      // client_response='confirmed' у двух из пяти → 2/5 = 0.4.
      confirmed_rate: 0.4,
    });
  });

  test('без сессии → 401', async () => {
    const res = await call(app, 'get', '/api/analytics/summary?from=2026-09-01&to=2026-09-08');
    assert.equal(res.status, 401);
  });

  test('400 при отсутствии from', async () => {
    const { cookie } = await registerMaster(app);
    const res = await call(app, 'get', '/api/analytics/summary?to=2026-09-08').set('Cookie', cookie);
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation_error');
  });

  test('пустой период: total=0 и confirmed_rate=null', async () => {
    const { cookie } = await registerMaster(app);
    const res = await call(app, 'get', '/api/analytics/summary?from=2026-09-01&to=2026-09-08').set('Cookie', cookie);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.total, 0);
    assert.equal(res.body.confirmed_rate, null);
  });

  test('инвертированный диапазон from>to -> 400 validation_error', async () => {
    const { cookie } = await registerMaster(app);
    const res = await call(app, 'get', '/api/analytics/summary?from=2026-09-08&to=2026-09-01').set('Cookie', cookie);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'validation_error');
  });

  test('равный диапазон from==to -> 400 validation_error', async () => {
    const { cookie } = await registerMaster(app);
    const res = await call(app, 'get', '/api/analytics/summary?from=2026-09-01&to=2026-09-01').set('Cookie', cookie);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'validation_error');
  });

  test('несуществующее в DST-gap время (переход на летнее) -> 400 validation_error', async () => {
    const { cookie } = await registerMaster(app, { timezone: 'America/New_York' });
    // 2026-03-08 02:30 EST не существует: в 02:00 часы переводятся на 03:00.
    // from<to лексикографически — refine проходит, ошибку даёт rangeToUtc.
    const res = await call(app, 'get', '/api/analytics/summary?from=2026-03-08T02:30&to=2026-03-09').set('Cookie', cookie);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'validation_error');
  });
});

describe('GET /api/analytics/timeseries', () => {
  test('группировка по дням в таймзоне мастера (MSK), completed/no_show корректны', async () => {
    const { cookie } = await registerMaster(app); // Europe/Moscow по умолчанию
    const client = await createClient(app, cookie);

    // День 1 (2026-09-02 MSK): 1 completed + 1 no_show.
    const d1a = await createSlot(cookie, client.id);
    const d1b = await createSlot(cookie, client.id);
    await forceSlot(d1a, { status: 'completed', startsAt: '2026-09-02T08:00:00Z', endsAt: '2026-09-02T09:00:00Z' });
    await forceSlot(d1b, { status: 'no_show', startsAt: '2026-09-02T10:00:00Z', endsAt: '2026-09-02T11:00:00Z' });
    // День 2 (2026-09-04 MSK): 1 completed.
    const d2 = await createSlot(cookie, client.id);
    await forceSlot(d2, { status: 'completed', startsAt: '2026-09-04T08:00:00Z', endsAt: '2026-09-04T09:00:00Z' });

    const res = await call(app, 'get', '/api/analytics/timeseries?from=2026-09-01&to=2026-09-08&granularity=day').set('Cookie', cookie);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.granularity, 'day');
    assert.deepEqual(res.body.points, [
      { day: '2026-09-02', completed: 1, no_show: 1, total: 2 },
      { day: '2026-09-04', completed: 1, no_show: 0, total: 1 },
    ]);
  });

  test('пустой период: points=[]', async () => {
    const { cookie } = await registerMaster(app);
    const res = await call(app, 'get', '/api/analytics/timeseries?from=2026-09-01&to=2026-09-08&granularity=day').set('Cookie', cookie);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body.points, []);
  });

  test('инвертированный диапазон from>to -> 400 validation_error', async () => {
    const { cookie } = await registerMaster(app);
    const res = await call(app, 'get', '/api/analytics/timeseries?from=2026-09-08&to=2026-09-01').set('Cookie', cookie);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'validation_error');
  });

  test('равный диапазон from==to -> 400 validation_error', async () => {
    const { cookie } = await registerMaster(app);
    const res = await call(app, 'get', '/api/analytics/timeseries?from=2026-09-01&to=2026-09-01').set('Cookie', cookie);
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'validation_error');
  });

  test('группировка по неделям: точки сгруппированы по ISO-неделям (понедельник)', async () => {
    const { cookie } = await registerMaster(app); // Europe/Moscow по умолчанию
    const client = await createClient(app, cookie);

    // Неделя A (Пн 2026-08-31): локально 2026-09-02 MSK — 1 completed + 1 no_show.
    const wA1 = await createSlot(cookie, client.id);
    const wA2 = await createSlot(cookie, client.id);
    await forceSlot(wA1, { status: 'completed', startsAt: '2026-09-02T08:00:00Z', endsAt: '2026-09-02T09:00:00Z' });
    await forceSlot(wA2, { status: 'no_show', startsAt: '2026-09-02T10:00:00Z', endsAt: '2026-09-02T11:00:00Z' });
    // Неделя B (Пн 2026-09-07): локально 2026-09-09 MSK — 1 completed.
    const wB = await createSlot(cookie, client.id);
    await forceSlot(wB, { status: 'completed', startsAt: '2026-09-09T08:00:00Z', endsAt: '2026-09-09T09:00:00Z' });

    const res = await call(app, 'get', '/api/analytics/timeseries?from=2026-08-31&to=2026-09-14&granularity=week').set('Cookie', cookie);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.granularity, 'week');
    assert.deepEqual(res.body.points, [
      { day: '2026-08-31', completed: 1, no_show: 1, total: 2 },
      { day: '2026-09-07', completed: 1, no_show: 0, total: 1 },
    ]);
  });
});

describe('GET /api/analytics/messages', () => {
  /**
   * Вставляет строку лога мастера с заданным каналом и временем создания.
   *
   * @param {string} masterId Идентификатор мастера.
   * @param {string} channel Канал (telegram|email|sms).
   * @param {string} createdAt Время создания (ISO, UTC).
   * @returns {Promise<void>}
   */
  async function insertLog(masterId, channel, createdAt) {
    const row = await messageLogModel.insert(pool, {
      masterId,
      notificationId: null,
      slotId: null,
      channel,
      recipient: `${channel}-recipient`,
      status: 'sent',
    });
    await pool.query('UPDATE logs.message_log SET created_at = $2 WHERE id = $1', [row.id, createdAt]);
  }

  test('фильтр по каналу, пагинация, total, counts.byChannel; изоляция по мастеру', async () => {
    const { cookie, master } = await registerMaster(app);

    // В периоде: 3 telegram, 2 email, 1 sms.
    await insertLog(master.id, 'telegram', '2026-09-02T08:00:00Z');
    await insertLog(master.id, 'telegram', '2026-09-02T09:00:00Z');
    await insertLog(master.id, 'telegram', '2026-09-02T10:00:00Z');
    await insertLog(master.id, 'email', '2026-09-02T11:00:00Z');
    await insertLog(master.id, 'email', '2026-09-02T12:00:00Z');
    await insertLog(master.id, 'sms', '2026-09-02T13:00:00Z');
    // Вне периода — не учитывается.
    await insertLog(master.id, 'telegram', '2026-01-01T08:00:00Z');

    // Чужой мастер — изоляция.
    const other = await registerMaster(app);
    await insertLog(other.master.id, 'telegram', '2026-09-02T08:00:00Z');

    // Без фильтра канала: все 6 в периоде, counts по каналам.
    const all = await call(app, 'get', '/api/analytics/messages?from=2026-09-01&to=2026-09-08&limit=50').set('Cookie', cookie);
    assert.equal(all.status, 200, JSON.stringify(all.body));
    assert.equal(all.body.messages.length, 6);
    assert.equal(all.body.total, 6);
    assert.deepEqual(all.body.counts.byChannel, { telegram: 3, email: 2, sms: 1 });
    assert.equal(all.body.counts.total, 6);
    // toPublic не раскрывает payload/provider_message_id.
    assert.deepEqual(
      Object.keys(all.body.messages[0]).sort(),
      ['channel', 'client_name', 'created_at', 'error', 'id', 'notification_id', 'recipient', 'slot_id', 'status'],
    );

    // Фильтр по каналу telegram: только 3 строки, total=3, но counts по всем каналам.
    const tg = await call(app, 'get', '/api/analytics/messages?from=2026-09-01&to=2026-09-08&channel=telegram').set('Cookie', cookie);
    assert.equal(tg.body.messages.length, 3);
    assert.equal(tg.body.total, 3);
    assert.ok(tg.body.messages.every((m) => m.channel === 'telegram'));
    assert.deepEqual(tg.body.counts.byChannel, { telegram: 3, email: 2, sms: 1 });

    // Пагинация: limit=2 → 2 строки, offset сдвигает.
    const page1 = await call(app, 'get', '/api/analytics/messages?from=2026-09-01&to=2026-09-08&channel=telegram&limit=2&offset=0').set('Cookie', cookie);
    assert.equal(page1.body.messages.length, 2);
    assert.equal(page1.body.limit, 2);
    assert.equal(page1.body.offset, 0);
    assert.equal(page1.body.total, 3);
    const page2 = await call(app, 'get', '/api/analytics/messages?from=2026-09-01&to=2026-09-08&channel=telegram&limit=2&offset=2').set('Cookie', cookie);
    assert.equal(page2.body.messages.length, 1);
    assert.equal(page2.body.offset, 2);

    // Изоляция: запрос мастера A не видит лог мастера B.
    assert.ok(all.body.messages.every((m) => m.recipient !== null));
  });
});
