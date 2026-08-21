/**
 * Контрактные тесты авто-вывода attendance (C3, ARCHITECTURE §10).
 *
 * Правило безопасного дефолта: прошедший слот в статусе confirmed (клиент
 * подтвердил) без ручного исхода авто-помечается completed. no_show остаётся
 * только ручным; scheduled/cancelled и будущие слоты не трогаются. Сервис
 * вызывается напрямую (deriveAttendance), статусы и времена слотов
 * подкручиваются через pool.query. Работают на отдельной БД ne_zabyl_test.
 */

import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import { setupTestDatabase, truncateAll } from './helpers/db.js';
import { call } from './helpers/http.js';
import { registerMaster, createClient, slotPayload } from './helpers/cabinet.js';

let app;
let pool;
let attendance;

before(async () => {
  await setupTestDatabase();
  ({ pool } = await import('../src/db/pool.js'));
  attendance = await import('../src/services/attendanceService.js');
  const { createApp } = await import('../src/app.js');
  app = createApp();
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll();
});

// Фиксированный «сейчас» теста: слоты до этого момента считаются прошедшими.
const NOW = new Date('2026-09-15T12:00:00Z');

let slotSeq = 0;

/**
 * Создаёт слот мастера через API (по умолчанию scheduled) и возвращает его id.
 * Время создания уникально, чтобы не упереться в анти-overlap (scheduled).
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
    .send(slotPayload({ client_id: clientId, starts_at: `2027-01-${day}T10:00`, duration_minutes: 60 }));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.slot.id;
}

/**
 * Принудительно выставляет статус, интервал и client_response слота (обходя
 * API-гарды), сохраняя инвариант ends_at > starts_at. По умолчанию confirmed-слот
 * получает client_response='confirmed' (нормальный путь: подтверждение клиента
 * поднимает scheduled→confirmed и ставит client_response), остальные — 'none'.
 *
 * @param {string} slotId Идентификатор слота.
 * @param {string} status Целевой статус core.slot_status.
 * @param {string} startsAt Начало интервала (ISO, UTC).
 * @param {string} endsAt Конец интервала (ISO, UTC).
 * @param {string} [clientResponse] Ответ клиента (none|confirmed|cancelled);
 *   по умолчанию 'confirmed' для confirmed-слота, иначе 'none'.
 * @returns {Promise<void>}
 */
async function forceSlot(slotId, status, startsAt, endsAt, clientResponse) {
  const response = clientResponse ?? (status === 'confirmed' ? 'confirmed' : 'none');
  await pool.query(
    'UPDATE core.slot SET status = $2, starts_at = $3, ends_at = $4, client_response = $5 WHERE id = $1',
    [slotId, status, startsAt, endsAt, response],
  );
}

/**
 * Возвращает статус слота из БД.
 *
 * @param {string} slotId Идентификатор слота.
 * @returns {Promise<string>} Текущий статус.
 */
async function statusOf(slotId) {
  const { rows } = await pool.query('SELECT status FROM core.slot WHERE id = $1', [slotId]);
  return rows[0].status;
}

describe('Авто-вывод attendance из подтверждения (C3, §10)', () => {
  test('confirmed + прошедший визит → completed (derived=1)', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);
    const slot = await createSlot(cookie, client.id);
    await forceSlot(slot, 'confirmed', '2026-08-01T09:00:00Z', '2026-08-01T10:00:00Z');

    const result = await attendance.deriveAttendance({ now: NOW });

    assert.equal(result.derived, 1);
    assert.deepEqual(result.ids, [slot]);
    assert.equal(await statusOf(slot), 'completed');
  });

  test('scheduled + прошлое → остаётся scheduled (клиент не подтвердил)', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);
    const slot = await createSlot(cookie, client.id);
    await forceSlot(slot, 'scheduled', '2026-08-01T09:00:00Z', '2026-08-01T10:00:00Z');

    const result = await attendance.deriveAttendance({ now: NOW });

    assert.equal(result.derived, 0);
    assert.equal(await statusOf(slot), 'scheduled');
  });

  test('confirmed + будущий визит → остаётся confirmed', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);
    const slot = await createSlot(cookie, client.id);
    await forceSlot(slot, 'confirmed', '2026-12-01T09:00:00Z', '2026-12-01T10:00:00Z');

    const result = await attendance.deriveAttendance({ now: NOW });

    assert.equal(result.derived, 0);
    assert.equal(await statusOf(slot), 'confirmed');
  });

  test('no_show + прошлое → остаётся no_show (ручной исход не перезатирается)', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);
    const slot = await createSlot(cookie, client.id);
    await forceSlot(slot, 'no_show', '2026-08-01T09:00:00Z', '2026-08-01T10:00:00Z');

    const result = await attendance.deriveAttendance({ now: NOW });

    assert.equal(result.derived, 0);
    assert.equal(await statusOf(slot), 'no_show');
  });

  test('cancelled + прошлое → остаётся cancelled', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);
    const slot = await createSlot(cookie, client.id);
    await forceSlot(slot, 'cancelled', '2026-08-01T09:00:00Z', '2026-08-01T10:00:00Z');

    const result = await attendance.deriveAttendance({ now: NOW });

    assert.equal(result.derived, 0);
    assert.equal(await statusOf(slot), 'cancelled');
  });

  test('идемпотентность: повторный вызов derived=0, статус остаётся completed', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);
    const slot = await createSlot(cookie, client.id);
    await forceSlot(slot, 'confirmed', '2026-08-01T09:00:00Z', '2026-08-01T10:00:00Z');

    const first = await attendance.deriveAttendance({ now: NOW });
    assert.equal(first.derived, 1);

    const second = await attendance.deriveAttendance({ now: NOW });
    assert.equal(second.derived, 0);
    assert.deepEqual(second.ids, []);
    assert.equal(await statusOf(slot), 'completed');
  });

  test('несколько мастеров: затрагиваются только confirmed+прошлые, счётчик корректен', async () => {
    const a = await registerMaster(app);
    const aClient = await createClient(app, a.cookie);
    const aConfirmedPast = await createSlot(a.cookie, aClient.id);
    const aScheduledPast = await createSlot(a.cookie, aClient.id);
    await forceSlot(aConfirmedPast, 'confirmed', '2026-08-01T09:00:00Z', '2026-08-01T10:00:00Z');
    await forceSlot(aScheduledPast, 'scheduled', '2026-08-02T09:00:00Z', '2026-08-02T10:00:00Z');

    const b = await registerMaster(app);
    const bClient = await createClient(app, b.cookie);
    const bConfirmedPast = await createSlot(b.cookie, bClient.id);
    const bConfirmedFuture = await createSlot(b.cookie, bClient.id);
    await forceSlot(bConfirmedPast, 'confirmed', '2026-08-03T09:00:00Z', '2026-08-03T10:00:00Z');
    await forceSlot(bConfirmedFuture, 'confirmed', '2026-12-03T09:00:00Z', '2026-12-03T10:00:00Z');

    const result = await attendance.deriveAttendance({ now: NOW });

    assert.equal(result.derived, 2, 'только два прошедших confirmed по всем мастерам');
    assert.deepEqual(new Set(result.ids), new Set([aConfirmedPast, bConfirmedPast]));
    assert.equal(await statusOf(aConfirmedPast), 'completed');
    assert.equal(await statusOf(bConfirmedPast), 'completed');
    assert.equal(await statusOf(aScheduledPast), 'scheduled');
    assert.equal(await statusOf(bConfirmedFuture), 'confirmed');
  });

  test('grace-окно: confirmed только что закончился → не авто-выводится, мастер ставит no_show вручную', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);
    const slot = await createSlot(cookie, client.id);
    // Визит закончился час назад — в пределах grace (дефолт 24ч): авто-вывод ждёт.
    await forceSlot(slot, 'confirmed', '2026-09-15T10:00:00Z', '2026-09-15T11:00:00Z');

    const result = await attendance.deriveAttendance({ now: NOW });

    assert.equal(result.derived, 0, 'в пределах grace авто-вывода нет');
    assert.equal(await statusOf(slot), 'confirmed');

    // Мастер ещё успевает выставить ручной исход — приоритет ручного в окне.
    // deriveAttendance работает с инъектируемым NOW (симулированное будущее),
    // а HTTP-эндпоинт /outcome — с реальным серверным now(). Чтобы проверить
    // именно приоритет ручного исхода завершившегося визита, переносим интервал
    // слота в реальное прошлое (визит фактически состоялся) — иначе сработает
    // backend-guard ends_at<=now (нельзя гасить будущий визит).
    await pool.query(
      `UPDATE core.slot
          SET starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour'
        WHERE id = $1`,
      [slot],
    );
    const res = await call(app, 'post', `/api/slots/${slot}/outcome`)
      .set('Cookie', cookie)
      .send({ outcome: 'no_show' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(await statusOf(slot), 'no_show');
  });

  test('grace-окно: confirmed закончился за пределами grace → completed (derived=1)', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);
    const slot = await createSlot(cookie, client.id);
    // Визит закончился 25ч назад — за пределами grace (дефолт 24ч): авто-вывод.
    await forceSlot(slot, 'confirmed', '2026-09-14T10:00:00Z', '2026-09-14T11:00:00Z');

    const result = await attendance.deriveAttendance({ now: NOW });

    assert.equal(result.derived, 1);
    assert.deepEqual(result.ids, [slot]);
    assert.equal(await statusOf(slot), 'completed');
  });

  test('confirmed без подтверждения клиента (client_response=none) → не авто-выводится', async () => {
    const { cookie } = await registerMaster(app);
    const client = await createClient(app, cookie);
    const slot = await createSlot(cookie, client.id);
    // Рассогласованная/legacy строка: status=confirmed, но клиент не подтверждал.
    await forceSlot(slot, 'confirmed', '2026-08-01T09:00:00Z', '2026-08-01T10:00:00Z', 'none');

    const result = await attendance.deriveAttendance({ now: NOW });

    assert.equal(result.derived, 0, 'без подтверждения клиента авто-вывода нет');
    assert.equal(await statusOf(slot), 'confirmed');
  });
});
