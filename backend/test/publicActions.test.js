/**
 * Тесты публичных роутов приёма ответа клиента по ссылке из письма (TDD):
 * GET /r/:token (страница подтверждения/отмены, CSRF-cookie, немутирующий),
 * POST /r/:token/apply (применение в одной транзакции слот → токен,
 * одноразовость, идемпотентность, CSRF double-submit, истёкший токен).
 * supertest поверх реального app, БД ne_zabyl_test.
 */

import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

import { setupTestDatabase, truncateAll } from './helpers/db.js';
import { call, nextIp } from './helpers/http.js';
import { registerMaster, createClient, slotPayload } from './helpers/cabinet.js';

let app;
let pool;
let slotActionTokenModel;
let generateToken;
let hashToken;

before(async () => {
  await setupTestDatabase();
  ({ pool } = await import('../src/db/pool.js'));
  slotActionTokenModel = await import('../src/models/slotActionToken.js');
  ({ generateToken, hashToken } = await import('../src/auth/tokens.js'));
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
 * Готовит слот и минтит токен заданного действия с известным сырым значением.
 *
 * @param {object} [opts] Параметры.
 * @param {'confirm'|'cancel'} [opts.action] Действие токена.
 * @param {Date} [opts.expiresAt] Срок жизни токена (дефолт — время визита).
 * @returns {Promise<{slot: object, raw: string, token: object, notifications: Array<object>}>}
 */
async function setupToken({ action = 'confirm', expiresAt } = {}) {
  const { cookie } = await registerMaster(app);
  const client = await createClient(app, cookie, { email: 'client@example.com' });
  const res = await call(app, 'post', '/api/slots')
    .set('Cookie', cookie)
    .send(slotPayload({ client_id: client.id, starts_at: '2026-09-01T12:00' }));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const slot = res.body.slot;

  const raw = generateToken();
  const token = await slotActionTokenModel.insert(pool, {
    slotId: slot.id,
    action,
    tokenHash: hashToken(raw),
    expiresAt: expiresAt ?? new Date(slot.starts_at),
  });

  const { rows: notifications } = await pool.query(
    'SELECT * FROM core.notification WHERE slot_id = $1',
    [slot.id],
  );
  return { slot, raw, token, notifications };
}

/**
 * Извлекает значение cookie nz_csrf из заголовков ответа.
 *
 * @param {import('supertest').Response} res Ответ.
 * @returns {string|null} Значение cookie либо null.
 */
function csrfCookie(res) {
  const setCookie = res.headers['set-cookie'];
  if (!setCookie) return null;
  const c = setCookie.find((x) => x.startsWith('nz_csrf='));
  return c ? c.split(';')[0].slice('nz_csrf='.length) : null;
}

/**
 * Возвращает статусы ступеней слота по идентификатору.
 *
 * @param {string} slotId Идентификатор слота.
 * @returns {Promise<Array<string>>} Статусы ступеней.
 */
async function stepStatuses(slotId) {
  const { rows } = await pool.query('SELECT status FROM core.notification WHERE slot_id = $1', [slotId]);
  return rows.map((r) => r.status);
}

describe('GET /r/:token', () => {
  test('валидный токен confirm -> 200 HTML с формой, hidden csrf и cookie', async () => {
    const { raw } = await setupToken({ action: 'confirm' });
    const res = await call(app, 'get', `/r/${raw}`);
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /html/);
    assert.match(res.text, /<form[^>]+method="post"/i);
    assert.match(res.text, /name="csrf"/);
    assert.match(res.text, /Подтвердить визит/);
    const cookie = csrfCookie(res);
    assert.ok(cookie && cookie.length > 0, 'cookie nz_csrf установлена');
    // Значение cookie совпадает с hidden-полем (double-submit).
    const hidden = res.text.match(/name="csrf"\s+value="([^"]+)"/);
    assert.ok(hidden, 'есть hidden csrf');
    assert.equal(hidden[1], cookie, 'cookie == hidden');
  });

  test('валидный токен cancel -> текст отмены', async () => {
    const { raw } = await setupToken({ action: 'cancel' });
    const res = await call(app, 'get', `/r/${raw}`);
    assert.equal(res.status, 200);
    assert.match(res.text, /Отменить визит/);
  });

  test('несуществующий токен -> HTML «недействительно» (не JSON)', async () => {
    const res = await call(app, 'get', '/r/nonexistent-token');
    assert.equal(res.status, 404);
    assert.match(res.headers['content-type'], /html/);
    assert.match(res.text, /недействительн/i);
  });

  test('использованный токен -> 410 HTML', async () => {
    const { raw, token } = await setupToken();
    await slotActionTokenModel.markUsed(pool, token.id, new Date());
    const res = await call(app, 'get', `/r/${raw}`);
    assert.equal(res.status, 410);
    assert.match(res.text, /использован/i);
  });

  test('истёкший токен -> 410 HTML', async () => {
    const { raw } = await setupToken({ expiresAt: new Date('2020-01-01T00:00:00Z') });
    const res = await call(app, 'get', `/r/${raw}`);
    assert.equal(res.status, 410);
    assert.match(res.text, /истёк|истек/i);
  });

  test('в режиме production cookie nz_csrf имеет флаг Secure', async () => {
    const { raw } = await setupToken({ action: 'confirm' });
    const origNodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const res = await call(app, 'get', `/r/${raw}`);
      assert.equal(res.status, 200);
      const setCookie = res.headers['set-cookie'];
      assert.ok(setCookie, 'set-cookie header present');
      const csrfHeader = setCookie.find((x) => x.startsWith('nz_csrf='));
      assert.ok(csrfHeader, 'nz_csrf cookie present');
      // Флаг Secure должен присутствовать в production
      assert.ok(csrfHeader.toLowerCase().includes('; secure'), `cookie must have Secure flag in production, got: ${csrfHeader}`);
    } finally {
      process.env.NODE_ENV = origNodeEnv;
    }
  });
});

describe('POST /r/:token/apply', () => {
  /**
   * Выполняет валидный POST (GET за csrf, затем POST с cookie+полем).
   *
   * @param {string} raw Сырой токен.
   * @returns {Promise<import('supertest').Response>} Ответ POST.
   */
  async function applyValid(raw) {
    const ip = nextIp();
    const get = await call(app, 'get', `/r/${raw}`, ip);
    const csrf = csrfCookie(get);
    return request(app)
      .post(`/r/${raw}/apply`)
      .set('X-Forwarded-For', ip)
      .set('Cookie', `nz_csrf=${csrf}`)
      .type('form')
      .send({ csrf });
  }

  test('confirm -> слот confirmed, токен погашен, прочие ступени skipped', async () => {
    const { slot, raw, token } = await setupToken({ action: 'confirm' });
    const res = await applyValid(raw);
    assert.equal(res.status, 200);
    assert.match(res.text, /подтверждён|подтвержден/i);

    const { rows: slotRows } = await pool.query('SELECT status, client_response, responded_via FROM core.slot WHERE id = $1', [slot.id]);
    assert.equal(slotRows[0].status, 'confirmed');
    assert.equal(slotRows[0].client_response, 'confirmed');
    assert.equal(slotRows[0].responded_via, 'email');

    const { rows: tok } = await pool.query('SELECT used_at FROM core.slot_action_token WHERE id = $1', [token.id]);
    assert.notEqual(tok[0].used_at, null, 'токен погашен');

    const statuses = await stepStatuses(slot.id);
    assert.ok(statuses.every((s) => s === 'skipped'), 'оставшиеся ступени skipped');
  });

  test('cancel -> слот cancelled', async () => {
    const { slot, raw } = await setupToken({ action: 'cancel' });
    const res = await applyValid(raw);
    assert.equal(res.status, 200);
    const { rows } = await pool.query('SELECT status FROM core.slot WHERE id = $1', [slot.id]);
    assert.equal(rows[0].status, 'cancelled');
  });

  test('одноразовость: повторный POST -> 410 «уже использовано», эффекты не повторяются', async () => {
    const { slot, raw } = await setupToken({ action: 'confirm' });

    // Модель двойного клика: один GET (одна CSRF-пара), затем два POST с той же
    // страницы (cookie+hidden сохраняются в браузере между нажатиями).
    const ip = nextIp();
    const get = await call(app, 'get', `/r/${raw}`, ip);
    const csrf = csrfCookie(get);
    const doPost = () =>
      request(app)
        .post(`/r/${raw}/apply`)
        .set('X-Forwarded-For', ip)
        .set('Cookie', `nz_csrf=${csrf}`)
        .type('form')
        .send({ csrf });

    const first = await doPost();
    assert.equal(first.status, 200);

    // Подменяем статус слота, чтобы заметить отсутствие повторного эффекта.
    await pool.query("UPDATE core.slot SET status = 'scheduled' WHERE id = $1", [slot.id]);

    const second = await doPost();
    assert.equal(second.status, 410);
    assert.match(second.text, /использован/i);

    const { rows } = await pool.query('SELECT status FROM core.slot WHERE id = $1', [slot.id]);
    assert.equal(rows[0].status, 'scheduled', 'повторный POST не изменил слот');
  });

  test('CSRF: POST без cookie -> 403, токен не погашен', async () => {
    const { raw, token } = await setupToken();
    const res = await call(app, 'post', `/r/${raw}/apply`).type('form').send({ csrf: 'whatever' });
    assert.equal(res.status, 403);
    assert.match(res.text, /не удалось подтвердить|проверк/i);
    const { rows } = await pool.query('SELECT used_at FROM core.slot_action_token WHERE id = $1', [token.id]);
    assert.equal(rows[0].used_at, null, 'токен не погашен при провале CSRF');
  });

  test('CSRF: cookie не совпадает с полем -> 403, токен не погашен', async () => {
    const { raw, token } = await setupToken();
    const ip = nextIp();
    const get = await call(app, 'get', `/r/${raw}`, ip);
    const csrf = csrfCookie(get);
    const res = await request(app)
      .post(`/r/${raw}/apply`)
      .set('X-Forwarded-For', ip)
      .set('Cookie', `nz_csrf=${csrf}`)
      .type('form')
      .send({ csrf: `${csrf}-tampered` });
    assert.equal(res.status, 403);
    const { rows } = await pool.query('SELECT used_at FROM core.slot_action_token WHERE id = $1', [token.id]);
    assert.equal(rows[0].used_at, null);
  });

  test('истёкший токен: POST отклонён (410), токен не погашен', async () => {
    const { slot, raw, token } = await setupToken({ expiresAt: new Date('2020-01-01T00:00:00Z') });
    // GET на истёкшем токене формы не отдаёт, поэтому подаём согласованную
    // CSRF-пару напрямую (cookie == поле) — проверка CSRF пройдена, доходим до
    // ветки истёкшего токена.
    const csrf = 'same-origin-csrf';
    const res = await request(app)
      .post(`/r/${raw}/apply`)
      .set('X-Forwarded-For', nextIp())
      .set('Cookie', `nz_csrf=${csrf}`)
      .type('form')
      .send({ csrf });
    assert.equal(res.status, 410);
    const { rows } = await pool.query('SELECT used_at FROM core.slot_action_token WHERE id = $1', [token.id]);
    assert.equal(rows[0].used_at, null, 'истёкший токен не гасится');
    const { rows: slotRows } = await pool.query('SELECT status FROM core.slot WHERE id = $1', [slot.id]);
    assert.equal(slotRows[0].status, 'scheduled', 'слот не изменён');
  });

  test('парный токен: confirm затем cancel не перезаписывает ответ (P1)', async () => {
    // Клиент сначала жмёт Подтвердить, потом Отменить из того же письма.
    const { slot, raw: rawConfirm } = await setupToken({ action: 'confirm' });
    // Минтим cancel-токен для того же слота с известным сырым значением.
    const rawCancel = generateToken();
    await slotActionTokenModel.insert(pool, {
      slotId: slot.id,
      action: 'cancel',
      tokenHash: hashToken(rawCancel),
      expiresAt: new Date(slot.starts_at),
    });

    // Применяем confirm.
    await applyValid(rawConfirm);
    const { rows: afterConfirm } = await pool.query('SELECT status, client_response FROM core.slot WHERE id = $1', [slot.id]);
    assert.equal(afterConfirm[0].status, 'confirmed');
    assert.equal(afterConfirm[0].client_response, 'confirmed');

    // Пробуем применить cancel — должен быть погашен (used_at), но слот не изменён.
    const res = await applyValid(rawCancel);
    assert.equal(res.status, 200, 'ответ 200 (ссылка гашена, но не ошибка)');
    assert.match(res.text, /уже зафиксирован|уже ответил/i);

    const { rows: afterCancel } = await pool.query('SELECT status, client_response FROM core.slot WHERE id = $1', [slot.id]);
    assert.equal(afterCancel[0].status, 'confirmed', 'слот остался confirmed');
    assert.equal(afterCancel[0].client_response, 'confirmed', 'client_response не перезаписан');

    const { rows: cancelTok } = await pool.query(
      'SELECT used_at FROM core.slot_action_token WHERE token_hash = $1',
      [hashToken(rawCancel)],
    );
    assert.notEqual(cancelTok[0].used_at, null, 'парный cancel-токен погашен');
  });

  test('перенос слота: токен из старого письма отклоняется (410 stale)', async () => {
    // Слот создан со starts_at = '2026-09-01T12:00', токен заминтили с этим временем.
    const { slot, raw } = await setupToken({ action: 'confirm' });
    // Мастер переносит запись: обновляем starts_at + ends_at (имитация reschedule
    // без привлечения slotService.js — он чужого таска). Обе даты меняются вместе,
    // иначе нарушится CHECK ends_after_starts.
    await pool.query(
      `UPDATE core.slot
          SET starts_at = '2026-09-10T12:00:00+03:00',
              ends_at   = '2026-09-10T13:00:00+03:00'
        WHERE id = $1`,
      [slot.id],
    );
    const csrf = 'same-origin-csrf';
    const res = await request(app)
      .post(`/r/${raw}/apply`)
      .set('X-Forwarded-For', nextIp())
      .set('Cookie', `nz_csrf=${csrf}`)
      .type('form')
      .send({ csrf });
    assert.equal(res.status, 410);
    assert.match(res.text, /перенес|устарела/i);
    // Токен не гасится (клиент может получить новый email с новыми токенами).
    const { rows } = await pool.query('SELECT used_at FROM core.slot_action_token WHERE token_hash = $1', [hashToken(raw)]);
    assert.equal(rows[0].used_at, null, 'токен не погашен при stale');
  });

  test('неактивный слот (cancelled): POST отклонён (410), токен погашен (P3: не остаётся открытым)', async () => {
    const { slot, raw, token } = await setupToken({ action: 'confirm' });
    // Мастер отменил слот вне транзакции токена.
    await pool.query("UPDATE core.slot SET status = 'cancelled' WHERE id = $1", [slot.id]);

    const csrf = 'same-origin-csrf';
    const res = await request(app)
      .post(`/r/${raw}/apply`)
      .set('X-Forwarded-For', nextIp())
      .set('Cookie', `nz_csrf=${csrf}`)
      .type('form')
      .send({ csrf });
    assert.equal(res.status, 410);
    assert.match(res.text, /завершён|отменён/i);
    // Токен гасится, чтобы не оставался с used_at=null при неактивном слоте
    // (P3: GET-страница перестаёт показывать форму, парный токен инвалидируется).
    const { rows } = await pool.query('SELECT used_at FROM core.slot_action_token WHERE id = $1', [token.id]);
    assert.notEqual(rows[0].used_at, null, 'токен погашен при неактивном слоте');
  });
});
