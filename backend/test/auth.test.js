/**
 * Контрактные тесты модуля аутентификации (TDD).
 *
 * Покрывают: регистрацию, вход, выход, восстановление пароля, верификацию
 * email, профиль/таймзону, серверные сессии, anti-enumeration и rate-limit.
 * Работают на отдельной БД ne_zabyl_test (см. test/setup.js, test/helpers/db.js).
 */

import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import { setupTestDatabase, truncateAll } from './helpers/db.js';
import { call, sessionCookie, nextIp } from './helpers/http.js';

let app;
let pool;
let withTransaction;
let masterModel;
let outbox;

before(async () => {
  await setupTestDatabase();
  ({ pool, withTransaction } = await import('../src/db/pool.js'));
  masterModel = await import('../src/models/master.js');
  const { createApp } = await import('../src/app.js');
  ({ outbox } = await import('../src/services/emailService.js'));
  app = createApp();
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll();
  outbox.length = 0;
});

/** Базовый валидный payload регистрации. */
function registerPayload(overrides = {}) {
  return {
    name: 'Анна Мастерова',
    email: 'anna@example.com',
    password: 'Sup3rSecret!',
    timezone: 'Europe/Moscow',
    ...overrides,
  };
}

/**
 * Извлекает raw-токен из ссылки последнего письма в outbox.
 *
 * @returns {string} Сырой токен из query-параметра ссылки.
 */
function lastEmailToken() {
  const mail = outbox.at(-1);
  assert.ok(mail, 'ожидалось письмо в outbox');
  const url = new URL(mail.link);
  return url.searchParams.get('token');
}

describe('POST /api/auth/register', () => {
  test('успех -> 201, cookie выставлена, password_hash argon2 (не plain)', async () => {
    const res = await call(app, 'post', '/api/auth/register').send(registerPayload());
    assert.equal(res.status, 201);
    assert.ok(sessionCookie(res), 'ожидалась cookie nz_session');
    assert.equal(res.body.master.name, 'Анна Мастерова');
    assert.equal(res.body.master.email, 'anna@example.com');
    assert.equal(res.body.master.timezone, 'Europe/Moscow');
    assert.equal(res.body.master.email_verified, false);
    assert.ok(res.body.master.id, 'ожидался id мастера');

    const { rows } = await pool.query(
      'SELECT password_hash FROM core.master WHERE lower(email) = lower($1)',
      ['anna@example.com'],
    );
    assert.equal(rows.length, 1);
    assert.ok(
      rows[0].password_hash.startsWith('$argon2'),
      `password_hash должен быть argon2, получено: ${rows[0].password_hash.slice(0, 8)}`,
    );
    assert.ok(
      !rows[0].password_hash.includes('Sup3rSecret'),
      'пароль не должен храниться в открытом виде',
    );
  });

  test('дубль email в другом регистре -> 409 email_taken', async () => {
    await call(app, 'post', '/api/auth/register').send(registerPayload());
    const res = await call(app, 'post', '/api/auth/register').send(
      registerPayload({ email: 'ANNA@example.com' }),
    );
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'email_taken');
  });

  test('невалидный email -> 400 validation_error', async () => {
    const res = await call(app, 'post', '/api/auth/register').send(
      registerPayload({ email: 'не-email' }),
    );
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation_error');
    assert.ok(res.body.error.details, 'ожидались details');
  });

  test('короткий пароль (<8) -> 400 validation_error', async () => {
    const res = await call(app, 'post', '/api/auth/register').send(
      registerPayload({ password: 'short' }),
    );
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation_error');
  });

  test('невалидная timezone -> 400 validation_error', async () => {
    const res = await call(app, 'post', '/api/auth/register').send(
      registerPayload({ timezone: 'Mars/Phobos' }),
    );
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation_error');
  });

  test('успех -> дефолты каскада созданы в той же транзакции', async () => {
    const res = await call(app, 'post', '/api/auth/register').send(registerPayload());
    assert.equal(res.status, 201);
    const masterId = res.body.master.id;
    const settings = await pool.query(
      'SELECT 1 FROM core.cascade_settings WHERE master_id = $1',
      [masterId],
    );
    assert.equal(settings.rowCount, 1, 'ожидались настройки каскада');
    const steps = await pool.query(
      'SELECT channel FROM core.cascade_step WHERE master_id = $1 ORDER BY position',
      [masterId],
    );
    assert.deepEqual(steps.rows.map((r) => r.channel), ['telegram', 'email']);
  });
});

describe('Регистрация — атомарность создания мастера и конфигурации', () => {
  test('сбой шага конфигурации внутри tx -> мастер не создан (откат)', async () => {
    const email = 'rollback-tx@example.com';
    await assert.rejects(
      withTransaction(async (db) => {
        await masterModel.create(
          {
            name: 'Откат',
            email,
            passwordHash: '$argon2id$v=19$m=1,t=1,p=1$YWJjYWJjYWJj$ZGVmZGVmZGVmZA',
            timezone: 'Europe/Moscow',
          },
          db,
        );
        // Симулируем сбой createDefaults в той же транзакции.
        throw new Error('createDefaults boom');
      }),
      /createDefaults boom/,
    );
    const { rowCount } = await pool.query(
      'SELECT 1 FROM core.master WHERE email = $1',
      [email],
    );
    assert.equal(rowCount, 0, 'мастер должен откатиться вместе со сбоем конфигурации');
  });
});

describe('POST /api/auth/login + GET /api/auth/me', () => {
  test('login успех -> 200 + cookie, затем /me с cookie -> 200', async () => {
    await call(app, 'post', '/api/auth/register').send(registerPayload());

    const ip = nextIp();
    const login = await call(app, 'post', '/api/auth/login', ip).send({
      email: 'anna@example.com',
      password: 'Sup3rSecret!',
    });
    assert.equal(login.status, 200);
    const cookie = sessionCookie(login);
    assert.ok(cookie, 'ожидалась cookie сессии');
    assert.equal(login.body.master.email, 'anna@example.com');

    const me = await call(app, 'get', '/api/auth/me', ip).set('Cookie', cookie);
    assert.equal(me.status, 200);
    assert.equal(me.body.master.email, 'anna@example.com');
    assert.equal(me.body.master.name, 'Анна Мастерова');
    assert.equal(me.body.master.timezone, 'Europe/Moscow');
  });

  test('неверный пароль и неизвестный email -> идентичный 401 invalid_credentials', async () => {
    await call(app, 'post', '/api/auth/register').send(registerPayload());

    const wrongPw = await call(app, 'post', '/api/auth/login').send({
      email: 'anna@example.com',
      password: 'WrongPassword1',
    });
    const unknown = await call(app, 'post', '/api/auth/login').send({
      email: 'nobody@example.com',
      password: 'WhateverPass1',
    });

    assert.equal(wrongPw.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrongPw.body.error.code, 'invalid_credentials');
    assert.deepEqual(wrongPw.body, unknown.body, 'тела ответов должны совпадать');
  });
});

describe('GET /api/auth/me без cookie', () => {
  test('-> 401 unauthorized', async () => {
    const res = await call(app, 'get', '/api/auth/me');
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'unauthorized');
  });
});

describe('POST /api/auth/password/forgot', () => {
  test('существующий email -> 200, создан 1 reset-токен, письмо в outbox', async () => {
    await call(app, 'post', '/api/auth/register').send(registerPayload());
    outbox.length = 0; // отбрасываем письмо верификации из регистрации

    const res = await call(app, 'post', '/api/auth/password/forgot').send({
      email: 'anna@example.com',
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });

    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM core.auth_token WHERE purpose = 'reset'",
    );
    assert.equal(rows[0].n, 1);
    assert.equal(outbox.length, 1);
    assert.ok(outbox[0].link, 'в письме должна быть ссылка с токеном');
  });

  test('несуществующий email -> 200 идентичное тело, токен/письмо не создаются', async () => {
    const res = await call(app, 'post', '/api/auth/password/forgot').send({
      email: 'ghost@example.com',
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });

    const { rows } = await pool.query(
      "SELECT count(*)::int AS n FROM core.auth_token WHERE purpose = 'reset'",
    );
    assert.equal(rows[0].n, 0);
    assert.equal(outbox.length, 0);
  });

  test('невалидный формат email -> 400 validation_error', async () => {
    const res = await call(app, 'post', '/api/auth/password/forgot').send({
      email: 'битый',
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation_error');
  });
});

describe('POST /api/auth/password/reset', () => {
  test('валидный токен -> 200, старый пароль мёртв, новый работает, повтор -> 400, сессии погашены', async () => {
    const reg = await call(app, 'post', '/api/auth/register').send(registerPayload());
    const oldCookie = sessionCookie(reg);
    outbox.length = 0;

    await call(app, 'post', '/api/auth/password/forgot').send({ email: 'anna@example.com' });
    const token = lastEmailToken();

    const reset = await call(app, 'post', '/api/auth/password/reset').send({
      token,
      password: 'BrandN3wPass!',
    });
    assert.equal(reset.status, 200);
    assert.deepEqual(reset.body, { ok: true });

    // Старый пароль больше не подходит.
    const oldLogin = await call(app, 'post', '/api/auth/login').send({
      email: 'anna@example.com',
      password: 'Sup3rSecret!',
    });
    assert.equal(oldLogin.status, 401);

    // Новый пароль работает.
    const newLogin = await call(app, 'post', '/api/auth/login').send({
      email: 'anna@example.com',
      password: 'BrandN3wPass!',
    });
    assert.equal(newLogin.status, 200);

    // Повторное использование токена -> 400.
    const reuse = await call(app, 'post', '/api/auth/password/reset').send({
      token,
      password: 'AnotherPass99',
    });
    assert.equal(reuse.status, 400);
    assert.equal(reuse.body.error.code, 'invalid_token');

    // Прежние сессии погашены: старая cookie на /me -> 401.
    const me = await call(app, 'get', '/api/auth/me').set('Cookie', oldCookie);
    assert.equal(me.status, 401);
  });

  test('истёкший токен -> 400 invalid_token', async () => {
    await call(app, 'post', '/api/auth/register').send(registerPayload());
    outbox.length = 0;
    await call(app, 'post', '/api/auth/password/forgot').send({ email: 'anna@example.com' });
    const token = lastEmailToken();

    // Принудительно состариваем токен.
    await pool.query(
      "UPDATE core.auth_token SET expires_at = now() - interval '1 hour' WHERE purpose = 'reset'",
    );

    const res = await call(app, 'post', '/api/auth/password/reset').send({
      token,
      password: 'BrandN3wPass!',
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'invalid_token');
  });
});

describe('POST /api/auth/email/verify', () => {
  test('валидный verify-токен -> 200, email_verified становится true', async () => {
    await call(app, 'post', '/api/auth/register').send(registerPayload());
    // Письмо верификации отправлено при регистрации — берём его токен.
    const token = lastEmailToken();

    const res = await call(app, 'post', '/api/auth/email/verify').send({ token });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true });

    const login = await call(app, 'post', '/api/auth/login').send({
      email: 'anna@example.com',
      password: 'Sup3rSecret!',
    });
    assert.equal(login.body.master.email_verified, true);
  });
});

describe('PATCH /api/auth/settings', () => {
  test('валидная timezone -> 200 и сохранена; невалидная -> 400; без сессии -> 401', async () => {
    const ip = nextIp();
    const reg = await call(app, 'post', '/api/auth/register', ip).send(registerPayload());
    const cookie = sessionCookie(reg);

    const ok = await call(app, 'patch', '/api/auth/settings', ip)
      .set('Cookie', cookie)
      .send({ timezone: 'Asia/Yekaterinburg', name: 'Анна Н.' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.master.timezone, 'Asia/Yekaterinburg');
    assert.equal(ok.body.master.name, 'Анна Н.');

    const me = await call(app, 'get', '/api/auth/me', ip).set('Cookie', cookie);
    assert.equal(me.body.master.timezone, 'Asia/Yekaterinburg');

    const bad = await call(app, 'patch', '/api/auth/settings', ip)
      .set('Cookie', cookie)
      .send({ timezone: 'Nowhere/Land' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error.code, 'validation_error');

    const noAuth = await call(app, 'patch', '/api/auth/settings').send({
      timezone: 'Europe/Moscow',
    });
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.body.error.code, 'unauthorized');
  });
});

describe('POST /api/auth/logout', () => {
  test('-> 200 ok:true, сессия в БД погашена', async () => {
    const ip = nextIp();
    const reg = await call(app, 'post', '/api/auth/register', ip).send(registerPayload());
    const cookie = sessionCookie(reg);

    const out = await call(app, 'post', '/api/auth/logout', ip).set('Cookie', cookie);
    assert.equal(out.status, 200);
    assert.deepEqual(out.body, { ok: true });

    const me = await call(app, 'get', '/api/auth/me', ip).set('Cookie', cookie);
    assert.equal(me.status, 401);
  });
});

describe('Rate-limit на /api/auth/login', () => {
  test('превышение лимита по IP -> 429 rate_limited', async () => {
    await call(app, 'post', '/api/auth/register').send(registerPayload());

    const floodIp = '198.51.100.7';
    const max = Number(process.env.RATE_LIMIT_LOGIN_MAX);
    let lastStatus;
    for (let i = 0; i < max + 1; i += 1) {
      const res = await call(app, 'post', '/api/auth/login', floodIp).send({
        email: 'anna@example.com',
        password: 'WrongPassword1',
      });
      lastStatus = res.status;
      if (res.status === 429) {
        assert.equal(res.body.error.code, 'rate_limited');
      }
    }
    assert.equal(lastStatus, 429, 'после превышения лимита ожидался 429');
  });
});

describe('Rate-limit на /api/auth/register', () => {
  test('превышение лимита по IP -> 429 rate_limited (дорогой Argon2id защищён)', async () => {
    const floodIp = '198.51.100.21';
    const max = Number(process.env.RATE_LIMIT_REGISTER_MAX);
    let lastStatus;
    // Повторяем регистрацию с одним email: первый запрос -> 201, далее 409,
    // после превышения лимита -> 429 (лимитер срабатывает раньше обработчика).
    for (let i = 0; i < max + 1; i += 1) {
      const res = await call(app, 'post', '/api/auth/register', floodIp).send(
        registerPayload({ email: 'flood-reg@example.com' }),
      );
      lastStatus = res.status;
      if (res.status === 429) {
        assert.equal(res.body.error.code, 'rate_limited');
      }
    }
    assert.equal(lastStatus, 429, 'после превышения лимита register ожидался 429');
  });
});

describe('Rate-limit на /api/auth/password/reset', () => {
  test('превышение лимита по IP -> 429 rate_limited (лимитер раньше валидации токена)', async () => {
    const floodIp = '198.51.100.22';
    const max = Number(process.env.RATE_LIMIT_RESET_MAX);
    let lastStatus;
    // Невалидный токен дал бы 400 invalid_token, но лимитер стоит ПЕРЕД
    // обработчиком — после превышения лимита получаем 429.
    for (let i = 0; i < max + 1; i += 1) {
      const res = await call(app, 'post', '/api/auth/password/reset', floodIp).send({
        token: 'nonexistent-reset-token-value',
        password: 'BrandN3wPass!',
      });
      lastStatus = res.status;
      if (res.status === 429) {
        assert.equal(res.body.error.code, 'rate_limited');
      }
    }
    assert.equal(lastStatus, 429, 'после превышения лимита reset ожидался 429');
  });
});
