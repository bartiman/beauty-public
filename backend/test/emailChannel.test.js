/**
 * Контрактные тесты email-канала каскада (TDD): минт одноразовых токенов в той
 * же транзакции dispatch (анти-deadlock §3), рендер письма со ссылками, fallback
 * без минта, проверка получателя, маппинг ошибок провайдера в DeliveryResult и
 * интеграция в движок каскада. Работают на отдельной БД ne_zabyl_test.
 */

import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import { setupTestDatabase, truncateAll } from './helpers/db.js';
import { call } from './helpers/http.js';
import { registerMaster, createClient, slotPayload } from './helpers/cabinet.js';
import { SmtpEmailProvider, ApiEmailProvider } from '../src/cascade/channels/email/provider.js';

let pool;
let withTransaction;
let cascade;
let EmailChannel;
let slotActionTokenModel;
let buildClientReminder;
let buildMasterFallback;
let hashToken;
let app;

before(async () => {
  await setupTestDatabase();
  ({ pool, withTransaction } = await import('../src/db/pool.js'));
  cascade = await import('../src/services/cascadeService.js');
  ({ EmailChannel } = await import('../src/cascade/channels/email/emailChannel.js'));
  slotActionTokenModel = await import('../src/models/slotActionToken.js');
  ({ buildClientReminder, buildMasterFallback } = await import('../src/cascade/messages.js'));
  ({ hashToken } = await import('../src/auth/tokens.js'));
  const { createApp } = await import('../src/app.js');
  app = createApp();
});

after(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll();
});

const LINK_BASE = 'https://bk.nezabyl.test';

/**
 * Фейковый провайдер email: фиксирует письма, поведение настраивается.
 *
 * @param {(msg: object) => object} [behavior] Возвращает EmailSendResult.
 * @returns {{sent: Array<object>, send: Function}} Провайдер.
 */
function fakeProvider(behavior) {
  return {
    sent: [],
    async send(msg) {
      this.sent.push(msg);
      return behavior ? behavior(msg) : { ok: true, providerMessageId: 'fake-mid' };
    },
  };
}

/**
 * Готовит мастера, клиента с email и слот в будущем; возвращает контекст.
 *
 * @returns {Promise<{master: object, client: object, slot: object, notifications: Array<object>}>}
 */
async function setupSlot() {
  const { cookie, master } = await registerMaster(app);
  const client = await createClient(app, cookie, { email: 'client@example.com' });
  const res = await call(app, 'post', '/api/slots')
    .set('Cookie', cookie)
    .send(slotPayload({ client_id: client.id, starts_at: '2026-09-01T12:00' }));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const slot = res.body.slot;
  const { rows: notifications } = await pool.query(
    'SELECT * FROM core.notification WHERE slot_id = $1 ORDER BY scheduled_at, created_at',
    [slot.id],
  );
  return { master, client, slot, notifications };
}

/**
 * Собирает клиентское напоминание email для слота.
 *
 * @param {object} slot Слот.
 * @param {object} master Мастер.
 * @param {string} recipient Получатель (email).
 * @returns {object} OutboundMessage.
 */
function clientMessage(slot, master, recipient = 'client@example.com') {
  return buildClientReminder({
    channel: 'email',
    recipient,
    procedureName: null,
    startsAt: new Date(slot.starts_at),
    timeZone: 'Europe/Moscow',
    meta: { slotId: slot.id, notificationId: slot.id, masterId: master.id },
  });
}

describe('EmailChannel — минт токенов и рендер', () => {
  test('клиентское напоминание минтит confirm+cancel в той же tx и кладёт ссылки', async () => {
    const { master, slot } = await setupSlot();
    const provider = fakeProvider();
    const channel = new EmailChannel({ provider, tokens: slotActionTokenModel, linkBaseUrl: LINK_BASE });

    const result = await withTransaction((db) => channel.send(clientMessage(slot, master), { db }));
    assert.equal(result.status, 'sent');
    assert.equal(result.providerMessageId, 'fake-mid');

    const { rows } = await pool.query(
      'SELECT * FROM core.slot_action_token WHERE slot_id = $1 ORDER BY action',
      [slot.id],
    );
    assert.equal(rows.length, 2, 'два токена: confirm + cancel');
    const byAction = Object.fromEntries(rows.map((r) => [r.action, r]));
    assert.ok(byAction.confirm && byAction.cancel, 'оба действия');
    for (const r of rows) {
      assert.equal(r.used_at, null, 'токен не погашен при минте');
      assert.equal(
        new Date(r.expires_at).getTime(),
        new Date(slot.starts_at).getTime(),
        'expires_at = время визита',
      );
    }

    // Письмо содержит обе ссылки; raw из ссылки хэшируется в token_hash.
    const mail = provider.sent[0];
    const urls = [...mail.text.matchAll(/https:\/\/\S+\/r\/(\S+)/g)].map((m) => m[1]);
    assert.equal(urls.length, 2, 'две ссылки в письме');
    const hashes = new Set(rows.map((r) => r.token_hash));
    for (const raw of urls) {
      assert.ok(hashes.has(hashToken(raw)), 'sha256(raw из ссылки) совпадает с token_hash');
    }
    assert.match(mail.html, /Подтвердить/);
    assert.match(mail.html, /Отменить/);
  });

  test('fallback мастеру: минт не происходит, письмо без ссылок', async () => {
    const { master, slot } = await setupSlot();
    const provider = fakeProvider();
    const channel = new EmailChannel({ provider, tokens: slotActionTokenModel, linkBaseUrl: LINK_BASE });

    const message = buildMasterFallback({
      channel: 'email',
      recipient: master.email,
      clientName: 'Клиент Тестовый',
      procedureName: null,
      startsAt: new Date(slot.starts_at),
      timeZone: 'Europe/Moscow',
      meta: { slotId: slot.id, notificationId: slot.id, masterId: master.id },
    });
    const result = await channel.send(message, {});
    assert.equal(result.status, 'sent');

    const { rows } = await pool.query('SELECT count(*)::int AS n FROM core.slot_action_token WHERE slot_id = $1', [slot.id]);
    assert.equal(rows[0].n, 0, 'fallback не минтит токены');
    assert.equal(provider.sent.length, 1, 'провайдер получил письмо');
    assert.doesNotMatch(provider.sent[0].text, /\/r\//, 'нет ссылок в fallback');
  });

  test('canDeliver: валидный email — true, пустой/битый — false', () => {
    const channel = new EmailChannel({ provider: fakeProvider(), tokens: slotActionTokenModel, linkBaseUrl: LINK_BASE });
    assert.equal(channel.canDeliver('user@example.com'), true);
    assert.equal(channel.canDeliver(''), false);
    assert.equal(channel.canDeliver('not-an-email'), false);
    assert.equal(channel.canDeliver(null), false);
  });
});

describe('EmailChannel — маппинг ошибок провайдера', () => {
  test('ok:false permanent -> failed+permanent; без permanent -> failed; ok:true -> sent', async () => {
    const { master, slot } = await setupSlot();
    const make = (behavior) =>
      new EmailChannel({ provider: fakeProvider(behavior), tokens: slotActionTokenModel, linkBaseUrl: LINK_BASE });

    // Используем fallback-ветку (без минта/без db) для чистоты проверки маппинга.
    const fb = () =>
      buildMasterFallback({
        channel: 'email',
        recipient: master.email,
        clientName: 'Клиент',
        procedureName: null,
        startsAt: new Date(slot.starts_at),
        timeZone: 'Europe/Moscow',
        meta: { slotId: slot.id, notificationId: slot.id, masterId: master.id },
      });

    const perm = await make(() => ({ ok: false, error: 'bad address', permanent: true })).send(fb(), {});
    assert.deepEqual(perm, { status: 'failed', error: 'bad address', permanent: true });

    const transient = await make(() => ({ ok: false, error: 'timeout' })).send(fb(), {});
    assert.deepEqual(transient, { status: 'failed', error: 'timeout' });
    assert.equal(transient.permanent, undefined, 'без permanent при транзиентном сбое');

    const ok = await make(() => ({ ok: true, providerMessageId: 'mid-1' })).send(fb(), {});
    assert.deepEqual(ok, { status: 'sent', providerMessageId: 'mid-1' });
  });
});

describe('EmailChannel — интеграция в каскад (анти-deadlock §3)', () => {
  test('dispatch клиентской email-ступени минтит и коммитит токены, ступень sent', async () => {
    const { slot, notifications } = await setupSlot();
    const provider = fakeProvider();
    const emailChannel = new EmailChannel({ provider, tokens: slotActionTokenModel, linkBaseUrl: LINK_BASE });
    const fakeTelegram = {
      sent: [],
      canDeliver: (r) => typeof r === 'string' && r.length > 0,
      async send(msg) {
        this.sent.push(msg);
        return { status: 'sent', providerMessageId: 'tg' };
      },
    };
    const reg = { get: (name) => ({ email: emailChannel, telegram: fakeTelegram })[name] };

    const emailStep = notifications.find((n) => n.channel === 'email' && n.offset_label === 'client');
    // Тик в момент email-ступени: обе клиентские ступени созрели, обе уходят.
    await cascade.runTick({ now: new Date(emailStep.scheduled_at), channels: reg });

    // Токены закоммичены вне tx (минт прошёл в той же транзакции без блокировки).
    const { rows } = await pool.query('SELECT * FROM core.slot_action_token WHERE slot_id = $1', [slot.id]);
    assert.equal(rows.length, 2, 'токены закоммичены после dispatch');

    const { rows: step } = await pool.query('SELECT status FROM core.notification WHERE id = $1', [emailStep.id]);
    assert.equal(step[0].status, 'sent', 'email-ступень отправлена');
    assert.equal(provider.sent.length, 1, 'письмо ушло один раз');
  });
});

describe('SmtpEmailProvider — конфигурация транспорта', () => {
  test('пустой SMTP_PORT при заданном хосте -> дефолтный порт 587 (не NaN)', () => {
    const provider = new SmtpEmailProvider({ smtp: { host: 'smtp.example.com', port: '' } });
    const opts = provider.transport().options;
    assert.equal(opts.port, 587, 'порт по умолчанию 587 при пустом SMTP_PORT');
  });

  test('заданный SMTP_PORT приводится к числу', () => {
    const provider = new SmtpEmailProvider({ smtp: { host: 'smtp.example.com', port: '465', secure: true } });
    const opts = provider.transport().options;
    assert.equal(opts.port, 465, 'порт из конфигурации');
    assert.equal(opts.secure, true, 'secure из конфигурации');
  });
});

describe('ApiEmailProvider — задел v2', () => {
  test('send возвращает перманентный отказ (не бросает), движок не ретраит', async () => {
    const result = await new ApiEmailProvider({}).send({ to: 'a@b.c', subject: 's', text: 't', html: '<p>t</p>' });
    assert.equal(result.ok, false, 'отправка не удалась');
    assert.equal(result.permanent, true, 'перманентный отказ — без ретраев');
  });
});
