/**
 * Контрактные тесты Telegram-канала каскада (TDD): выдача deep-link токена,
 * привязка chat_id по коду (идемпотентно), разбор апдейтов бота (/start и
 * callback Подтвердить/Отменить), проверка подлинности callback по владельцу
 * слота, регистрация реального канала вместо заглушки. Работают на отдельной
 * БД ne_zabyl_test с фейковым транспортом (без сети) и реальной БД.
 */

import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

import { setupTestDatabase, truncateAll } from './helpers/db.js';
import { call } from './helpers/http.js';
import { registerMaster, createClient, slotPayload } from './helpers/cabinet.js';

let app;
let pool;
let config;
let linkService;
let createTelegramBot;
let isValidTelegramToken;
let maybeStartTelegramBot;
let TelegramChannel;
let UnavailableChannel;
let HttpTelegramTransport;
let buildDefaultRegistry;

before(async () => {
  await setupTestDatabase();
  ({ pool } = await import('../src/db/pool.js'));
  ({ config } = await import('../src/config/env.js'));
  linkService = await import('../src/services/telegramLinkService.js');
  ({ createTelegramBot, isValidTelegramToken, maybeStartTelegramBot } = await import(
    '../src/cascade/channels/telegram/bot.js'
  ));
  ({ TelegramChannel } = await import('../src/cascade/channels/telegram/telegramChannel.js'));
  ({ UnavailableChannel } = await import('../src/cascade/channels/unavailableChannel.js'));
  ({ HttpTelegramTransport } = await import('../src/cascade/channels/telegram/transport.js'));
  ({ buildDefaultRegistry } = await import('../src/cascade/channels/registry.js'));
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
 * Фейковый транспорт Telegram: фиксирует вызовы методов в массивы, ответы
 * настраиваются. Реализует тот же интерфейс, что HttpTelegramTransport.
 *
 * @param {object} [responses] Переопределения ответов методов.
 * @returns {object} Фейковый транспорт с журналами вызовов.
 */
function fakeTransport(responses = {}) {
  const sendResponse = responses.sendMessage ?? { ok: true, result: { message_id: 100 } };
  return {
    sent: [],
    answered: [],
    edited: [],
    polled: [],
    async sendMessage(params) {
      this.sent.push(params);
      return typeof sendResponse === 'function' ? sendResponse(params) : sendResponse;
    },
    async answerCallbackQuery(params) {
      this.answered.push(params);
      return { ok: true, result: true };
    },
    async editMessageReplyMarkup(params) {
      this.edited.push(params);
      return { ok: true, result: true };
    },
    async getUpdates(params) {
      this.polled.push(params);
      return { ok: true, result: [] };
    },
  };
}

/**
 * Готовит мастера, клиента и слот в будущем. Возвращает идентификаторы.
 *
 * @param {object} [opts] Параметры.
 * @param {object} [opts.clientOverrides] Переопределения карточки клиента.
 * @returns {Promise<object>} Контекст: cookie, master, client, slot.
 */
async function setupSlot({ clientOverrides = {} } = {}) {
  const { cookie, master } = await registerMaster(app);
  const client = await createClient(app, cookie, { email: 'client@example.com', ...clientOverrides });
  const res = await call(app, 'post', '/api/slots')
    .set('Cookie', cookie)
    .send(slotPayload({ client_id: client.id, starts_at: '2026-09-01T12:00' }));
  assert.equal(res.status, 201, `создание слота: ${JSON.stringify(res.body)}`);
  return { cookie, master, client, slot: res.body.slot };
}

describe('Выдача токена привязки', () => {
  test('issueLinkToken возвращает code и deepLink, токен лежит в БД (pending)', async () => {
    const { master, client } = await setupSlot();
    const prevUsername = config.telegram.botUsername;
    config.telegram.botUsername = 'nezabylbot';
    try {
      const { code, deepLink } = await linkService.issueLinkToken(master.id, client.id);
      assert.ok(typeof code === 'string' && code.length > 0, 'код выдан');
      assert.equal(deepLink, `https://t.me/nezabylbot?start=${code}`, 'deep-link собран');

      const { rows } = await pool.query('SELECT * FROM core.telegram_link_token WHERE code = $1', [code]);
      assert.equal(rows.length, 1, 'токен в БД');
      assert.equal(rows[0].status, 'pending');
      assert.equal(rows[0].client_id, client.id);
      assert.equal(rows[0].master_id, master.id);
    } finally {
      config.telegram.botUsername = prevUsername;
    }
  });

  test('без botUsername deepLink = null', async () => {
    const { master, client } = await setupSlot();
    const prevUsername = config.telegram.botUsername;
    config.telegram.botUsername = '';
    try {
      const { code, deepLink } = await linkService.issueLinkToken(master.id, client.id);
      assert.ok(code);
      assert.equal(deepLink, null);
    } finally {
      config.telegram.botUsername = prevUsername;
    }
  });

  test('issueLinkToken для чужого клиента возвращает null', async () => {
    const { master } = await setupSlot();
    const other = await setupSlot();
    const result = await linkService.issueLinkToken(master.id, other.client.id);
    assert.equal(result, null);
  });
});

describe('Привязка по коду', () => {
  test('linkByCode привязывает telegram_chat_id и помечает токен linked', async () => {
    const { master, client } = await setupSlot();
    const { code } = await linkService.issueLinkToken(master.id, client.id);

    const res = await linkService.linkByCode(code, '555001');
    assert.equal(res.status, 'linked');
    assert.equal(res.clientId, client.id);

    const { rows: cli } = await pool.query('SELECT telegram_chat_id FROM core.client WHERE id = $1', [client.id]);
    assert.equal(cli[0].telegram_chat_id, '555001', 'chat_id привязан');
    const { rows: tok } = await pool.query('SELECT status, linked_chat_id FROM core.telegram_link_token WHERE code = $1', [code]);
    assert.equal(tok[0].status, 'linked');
    assert.equal(tok[0].linked_chat_id, '555001');
  });

  test('повторный linkByCode тем же кодом и chat -> already, без дублей', async () => {
    const { master, client } = await setupSlot();
    const { code } = await linkService.issueLinkToken(master.id, client.id);

    await linkService.linkByCode(code, '777');
    const second = await linkService.linkByCode(code, '777');
    assert.equal(second.status, 'already');
    assert.equal(second.clientId, client.id);

    const { rows } = await pool.query('SELECT telegram_chat_id FROM core.client WHERE id = $1', [client.id]);
    assert.equal(rows[0].telegram_chat_id, '777', 'привязка не изменилась');
  });

  test('linkByCode тем же кодом с ДРУГОГО chat -> used, привязка не меняется', async () => {
    const { master, client } = await setupSlot();
    const { code } = await linkService.issueLinkToken(master.id, client.id);

    await linkService.linkByCode(code, '111');
    const other = await linkService.linkByCode(code, '222');
    assert.equal(other.status, 'used');

    const { rows } = await pool.query('SELECT telegram_chat_id FROM core.client WHERE id = $1', [client.id]);
    assert.equal(rows[0].telegram_chat_id, '111', 'chat не перебит чужим');
  });

  test('linkByCode с неизвестным кодом -> unknown', async () => {
    const res = await linkService.linkByCode('no-such-code', '900');
    assert.equal(res.status, 'unknown');
  });

  test('linkByCode с истёкшим кодом -> expired, токен помечен expired', async () => {
    const { master, client } = await setupSlot();
    const { code } = await linkService.issueLinkToken(master.id, client.id);
    // Подделываем истечение напрямую (без ожидания реального времени).
    await pool.query(
      "UPDATE core.telegram_link_token SET expires_at = now() - interval '1 minute' WHERE code = $1",
      [code],
    );

    const res = await linkService.linkByCode(code, '901');
    assert.equal(res.status, 'expired');
    const { rows } = await pool.query('SELECT status FROM core.telegram_link_token WHERE code = $1', [code]);
    assert.equal(rows[0].status, 'expired');
  });
});

describe('Бот: разбор апдейтов', () => {
  test('/start с payload вызывает привязку и отвечает пользователю', async () => {
    const { master, client } = await setupSlot();
    const { code } = await linkService.issueLinkToken(master.id, client.id);
    const transport = fakeTransport();
    const bot = createTelegramBot({ transport, linkService });

    await bot.processUpdate({
      update_id: 1,
      message: { chat: { id: 654321 }, text: `/start ${code}` },
    });

    assert.equal(transport.sent.length, 1, 'пользователю отправлен ответ');
    assert.equal(transport.sent[0].chatId, 654321);
    assert.match(transport.sent[0].text, /привязан/i);

    const { rows } = await pool.query('SELECT telegram_chat_id FROM core.client WHERE id = $1', [client.id]);
    assert.equal(rows[0].telegram_chat_id, '654321', 'привязка состоялась');
  });

  test('/start без payload отвечает приветствием', async () => {
    const transport = fakeTransport();
    const bot = createTelegramBot({ transport, linkService });
    await bot.processUpdate({ update_id: 2, message: { chat: { id: 5 }, text: '/start' } });
    assert.equal(transport.sent.length, 1);
    assert.equal(transport.sent[0].chatId, 5);
  });

  test('callback confirm от владельца -> слот confirmed, кнопки погашены', async () => {
    const { master, client, slot } = await setupSlot();
    const { code } = await linkService.issueLinkToken(master.id, client.id);
    await linkService.linkByCode(code, '424242');

    const transport = fakeTransport();
    const bot = createTelegramBot({ transport, linkService });

    await bot.processUpdate({
      update_id: 3,
      callback_query: {
        id: 'cb1',
        data: `confirm:${slot.id}`,
        message: { message_id: 88, chat: { id: 424242 } },
      },
    });

    const { rows } = await pool.query('SELECT status FROM core.slot WHERE id = $1', [slot.id]);
    assert.equal(rows[0].status, 'confirmed');
    const { rows: notifs } = await pool.query(
      "SELECT status FROM core.notification WHERE slot_id = $1 AND offset_label IN ('client','fallback_master')",
      [slot.id],
    );
    assert.ok(notifs.every((n) => n.status === 'skipped'), 'оставшиеся ступени skipped');

    assert.equal(transport.answered.length, 1);
    assert.match(transport.answered[0].text, /подтверж/i);
    assert.equal(transport.edited.length, 1, 'кнопки погашены');
  });

  test('callback cancel от владельца -> слот cancelled', async () => {
    const { master, client, slot } = await setupSlot();
    const { code } = await linkService.issueLinkToken(master.id, client.id);
    await linkService.linkByCode(code, '424243');

    const transport = fakeTransport();
    const bot = createTelegramBot({ transport, linkService });

    await bot.processUpdate({
      update_id: 4,
      callback_query: {
        id: 'cb2',
        data: `cancel:${slot.id}`,
        message: { message_id: 89, chat: { id: 424243 } },
      },
    });

    const { rows } = await pool.query('SELECT status FROM core.slot WHERE id = $1', [slot.id]);
    assert.equal(rows[0].status, 'cancelled');
    assert.match(transport.answered[0].text, /отмен/i);
  });

  test('first-answer-wins: confirm затем cancel тем же chat -> слот остаётся confirmed', async () => {
    const { master, client, slot } = await setupSlot();
    const { code } = await linkService.issueLinkToken(master.id, client.id);
    await linkService.linkByCode(code, '700700');

    const transport = fakeTransport();
    const bot = createTelegramBot({ transport, linkService });

    await bot.processUpdate({
      update_id: 10,
      callback_query: {
        id: 'fw1',
        data: `confirm:${slot.id}`,
        message: { message_id: 200, chat: { id: 700700 } },
      },
    });
    // Второй клик по другой кнопке того же сообщения / гоночный повторный callback.
    await bot.processUpdate({
      update_id: 11,
      callback_query: {
        id: 'fw2',
        data: `cancel:${slot.id}`,
        message: { message_id: 200, chat: { id: 700700 } },
      },
    });

    const { rows } = await pool.query('SELECT status, client_response FROM core.slot WHERE id = $1', [slot.id]);
    assert.equal(rows[0].status, 'confirmed', 'подтверждённый слот нельзя отменить вторым кликом');
    assert.equal(rows[0].client_response, 'confirmed', 'ответ не перезаписан');
    // Второй клик «Отменить» не должен показывать клиенту «Визит отменён»:
    // ответ строится по фактически зафиксированному client_response.
    assert.match(transport.answered[1].text, /подтверж/i, 'второй клик отвечает по фактическому ответу');
  });

  test('callback от ЧУЖОГО chat -> статус слота не меняется, alert', async () => {
    const { master, client, slot } = await setupSlot();
    const { code } = await linkService.issueLinkToken(master.id, client.id);
    await linkService.linkByCode(code, '500');

    const transport = fakeTransport();
    const bot = createTelegramBot({ transport, linkService });

    await bot.processUpdate({
      update_id: 5,
      callback_query: {
        id: 'cb3',
        data: `confirm:${slot.id}`,
        message: { message_id: 90, chat: { id: 999000 } },
      },
    });

    const { rows } = await pool.query('SELECT status, client_response FROM core.slot WHERE id = $1', [slot.id]);
    assert.equal(rows[0].status, 'scheduled', 'статус не изменился');
    assert.equal(rows[0].client_response, 'none', 'ответ не записан');
    assert.equal(transport.answered.length, 1);
    assert.equal(transport.answered[0].showAlert, true);
    assert.match(transport.answered[0].text, /не для вас/i);
    assert.equal(transport.edited.length, 0, 'кнопки не гасим');
  });

  test('callback с мусорным data -> answerCallbackQuery, без изменений', async () => {
    const transport = fakeTransport();
    const bot = createTelegramBot({ transport, linkService });

    await bot.processUpdate({
      update_id: 6,
      callback_query: {
        id: 'cb4',
        data: 'garbage-data',
        message: { message_id: 91, chat: { id: 1 } },
      },
    });

    assert.equal(transport.answered.length, 1);
    assert.equal(transport.edited.length, 0);
  });

  test('callback без message -> answerCallbackQuery (alert), без записи ответа', async () => {
    const { master, client, slot } = await setupSlot();
    const { code } = await linkService.issueLinkToken(master.id, client.id);
    await linkService.linkByCode(code, '424244');

    const transport = fakeTransport();
    let recorded = 0;
    const bot = createTelegramBot({
      transport,
      linkService,
      recordResponse: async () => {
        recorded += 1;
      },
    });

    // Старый callback_query без поля message не должен ронять обработку.
    await bot.processUpdate({
      update_id: 7,
      callback_query: { id: 'cb5', data: `confirm:${slot.id}` },
    });

    assert.equal(transport.answered.length, 1, 'кнопка отвечена даже без message');
    assert.equal(transport.answered[0].showAlert, true);
    assert.equal(transport.edited.length, 0, 'нет message — нечего редактировать');
    assert.equal(recorded, 0, 'ответ клиента не записан');

    const { rows } = await pool.query('SELECT status FROM core.slot WHERE id = $1', [slot.id]);
    assert.equal(rows[0].status, 'scheduled', 'статус слота не изменился');
  });

  test('сбой проверки владельца -> alert «временная ошибка», ответ не фиксируется', async () => {
    const transport = fakeTransport();
    let recorded = 0;
    const bot = createTelegramBot({
      transport,
      linkService: {
        async verifyChatOwnsSlot() {
          throw Object.assign(new Error('connection terminated'), { code: '57P01' });
        },
      },
      recordResponse: async () => {
        recorded += 1;
      },
    });

    // Транзиентный сбой БД не должен ронять обработку и оставлять кнопку без ответа.
    await bot.processUpdate({
      update_id: 8,
      callback_query: {
        id: 'cb6',
        data: 'confirm:00000000-0000-0000-0000-000000000000',
        message: { message_id: 92, chat: { id: 424245 } },
      },
    });

    assert.equal(transport.answered.length, 1, 'кнопка отвечена при сбое БД');
    assert.equal(transport.answered[0].showAlert, true);
    assert.match(transport.answered[0].text, /временная ошибка/i);
    assert.ok(!/не для вас/i.test(transport.answered[0].text), 'не выдаём ложный отказ владельцу');
    assert.equal(transport.edited.length, 0, 'кнопки не гасим');
    assert.equal(recorded, 0, 'ответ клиента не записан');
  });
});

describe('verifyChatOwnsSlot: обработка ошибок БД', () => {
  test('не-22P02 ошибка пробрасывается (не выдаём ложный отказ)', async () => {
    const orig = pool.query;
    const dbError = Object.assign(new Error('connection terminated'), { code: '57P01' });
    pool.query = async () => {
      throw dbError;
    };
    try {
      await assert.rejects(
        () => linkService.verifyChatOwnsSlot('00000000-0000-0000-0000-000000000000', '123'),
        /connection terminated/,
      );
    } finally {
      pool.query = orig;
    }
  });

  test('невалидный uuid (22P02) трактуется как «не владелец» -> false', async () => {
    const orig = pool.query;
    pool.query = async () => {
      throw Object.assign(new Error('invalid input syntax for type uuid'), { code: '22P02' });
    };
    try {
      const owns = await linkService.verifyChatOwnsSlot('not-a-uuid', '123');
      assert.equal(owns, false);
    } finally {
      pool.query = orig;
    }
  });
});

describe('Регистрация канала и TelegramChannel.send', () => {
  test('buildDefaultRegistry выбирает TelegramChannel/UnavailableChannel по токену', () => {
    const withValidToken = buildDefaultRegistry({ telegramToken: '123456:' + 'A'.repeat(35) });
    assert.ok(withValidToken.get('telegram') instanceof TelegramChannel);

    const withoutToken = buildDefaultRegistry({ telegramToken: '' });
    assert.ok(withoutToken.get('telegram') instanceof UnavailableChannel);

    const withPlaceholder = buildDefaultRegistry({ telegramToken: 'your-bot-token-here' });
    assert.ok(withPlaceholder.get('telegram') instanceof UnavailableChannel);
  });

  test('UnavailableChannel.send даёт failed (channel_unavailable, permanent), не sent', async () => {
    const channel = new UnavailableChannel('telegram');
    assert.equal(channel.canDeliver('123'), true);
    const result = await channel.send({ recipient: '123', body: 'x', meta: { notificationId: 'n' } });
    assert.equal(result.status, 'failed', 'деградация не помечает доставку sent');
    assert.notEqual(result.status, 'sent');
    assert.equal(result.error, 'channel_unavailable');
    assert.equal(result.permanent, true, 'ретрай несконфигурированного канала бессмыслен');
  });

  test('send строит inline_keyboard и возвращает providerMessageId', async () => {
    const transport = fakeTransport({ sendMessage: { ok: true, result: { message_id: 777 } } });
    const channel = new TelegramChannel(transport);

    assert.equal(channel.canDeliver(''), false);
    assert.equal(channel.canDeliver('123'), true);

    const result = await channel.send({
      channel: 'telegram',
      recipient: '123',
      body: 'Подтвердите визит',
      actions: [{ action: 'confirm' }, { action: 'cancel' }],
      meta: { slotId: 'slot-xyz', notificationId: 'n1', masterId: 'm1' },
    });

    assert.equal(result.status, 'sent');
    assert.equal(result.providerMessageId, '777');

    const sent = transport.sent[0];
    assert.equal(sent.chatId, '123');
    const buttons = sent.replyMarkup.inline_keyboard.flat();
    const datas = buttons.map((b) => b.callback_data);
    assert.ok(datas.includes('confirm:slot-xyz'));
    assert.ok(datas.includes('cancel:slot-xyz'));
  });

  test('send без actions не ставит reply_markup (fallback мастеру)', async () => {
    const transport = fakeTransport();
    const channel = new TelegramChannel(transport);
    await channel.send({
      channel: 'telegram',
      recipient: '999',
      body: 'Клиент не подтвердил',
      actions: [],
      meta: { slotId: 's', notificationId: 'n', masterId: 'm' },
    });
    assert.equal(transport.sent[0].replyMarkup, undefined);
  });

  test('send при ok=false и 403 возвращает failed с permanent', async () => {
    const transport = fakeTransport({
      sendMessage: { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' },
    });
    const channel = new TelegramChannel(transport);
    const result = await channel.send({
      channel: 'telegram',
      recipient: '123',
      body: 'text',
      actions: [{ action: 'confirm' }],
      meta: { slotId: 's', notificationId: 'n', masterId: 'm' },
    });
    assert.equal(result.status, 'failed');
    assert.equal(result.permanent, true);
  });

  test('send при сетевом сбое возвращает failed без permanent', async () => {
    const transport = {
      async sendMessage() {
        throw new Error('network down');
      },
    };
    const channel = new TelegramChannel(transport);
    const result = await channel.send({
      channel: 'telegram',
      recipient: '123',
      body: 'text',
      actions: [],
      meta: { slotId: 's', notificationId: 'n', masterId: 'm' },
    });
    assert.equal(result.status, 'failed');
    assert.notEqual(result.permanent, true);
  });
});

describe('Эндпоинт выдачи deep-link', () => {
  test('POST /api/clients/:id/telegram-link -> 201 с deep_link и code', async () => {
    const { cookie, client } = await setupSlot();
    const prevUsername = config.telegram.botUsername;
    config.telegram.botUsername = 'nezabylbot';
    try {
      const res = await call(app, 'post', `/api/clients/${client.id}/telegram-link`).set('Cookie', cookie);
      assert.equal(res.status, 201, JSON.stringify(res.body));
      assert.ok(res.body.code);
      assert.equal(res.body.deep_link, `https://t.me/nezabylbot?start=${res.body.code}`);
    } finally {
      config.telegram.botUsername = prevUsername;
    }
  });

  test('POST telegram-link для несуществующего клиента -> 404', async () => {
    const { cookie } = await setupSlot();
    const res = await call(app, 'post', '/api/clients/00000000-0000-0000-0000-000000000000/telegram-link').set(
      'Cookie',
      cookie,
    );
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'not_found');
  });

  test('POST telegram-link без сессии -> 401', async () => {
    const { client } = await setupSlot();
    const res = await call(app, 'post', `/api/clients/${client.id}/telegram-link`);
    assert.equal(res.status, 401);
  });
});

describe('Мягкая деградация бота', () => {
  test('isValidTelegramToken: пустые/плейсхолдеры/короткие -> false, корректный -> true', () => {
    assert.equal(isValidTelegramToken(''), false);
    assert.equal(isValidTelegramToken('   '), false);
    assert.equal(isValidTelegramToken('placeholder'), false);
    assert.equal(isValidTelegramToken('your-bot-token-here'), false);
    assert.equal(isValidTelegramToken('123:abc'), false);
    assert.equal(isValidTelegramToken('123456789:' + 'A'.repeat(35)), true);
  });

  test('maybeStartTelegramBot без токена -> отключён (токен не задан), транспорт не создан', () => {
    const warns = [];
    let transportCalls = 0;
    const result = maybeStartTelegramBot({
      token: '',
      nodeEnv: 'production',
      createTransport: () => {
        transportCalls += 1;
        return {};
      },
      logger: { warn: (msg) => warns.push(msg), error: () => {} },
    });
    assert.equal(result.started, false);
    assert.ok(
      warns.some((m) => m === 'telegram-бот отключён: токен не задан'),
      `ожидали warn про незаданный токен: ${JSON.stringify(warns)}`,
    );
    assert.equal(transportCalls, 0, 'транспорт не создаём при отключённом боте');
  });

  test('maybeStartTelegramBot с невалидным токеном -> отключён (некорректный), транспорт не создан', () => {
    const warns = [];
    let transportCalls = 0;
    const result = maybeStartTelegramBot({
      token: 'placeholder',
      nodeEnv: 'production',
      createTransport: () => {
        transportCalls += 1;
        return {};
      },
      logger: { warn: (msg) => warns.push(msg), error: () => {} },
    });
    assert.equal(result.started, false);
    assert.ok(
      warns.some((m) => m === 'telegram-бот отключён: некорректный TELEGRAM_BOT_TOKEN'),
      `ожидали warn про некорректный токен: ${JSON.stringify(warns)}`,
    );
    assert.equal(transportCalls, 0, 'транспорт не создаём при невалидном токене');
  });

  test('maybeStartTelegramBot в test-окружении -> отключён без логов', () => {
    const warns = [];
    const result = maybeStartTelegramBot({
      token: '123456789:' + 'A'.repeat(35),
      nodeEnv: 'test',
      createTransport: () => ({}),
      logger: { warn: (msg) => warns.push(msg), error: () => {} },
    });
    assert.equal(result.started, false);
    assert.equal(warns.length, 0, 'в test-окружении не логируем');
  });

  test('maybeStartTelegramBot с валидным токеном -> запущен, транспорт создан с токеном', () => {
    const token = '123456789:' + 'A'.repeat(35);
    const transportTokens = [];
    // getUpdates сразу отдаёт fatal 401, чтобы поллинг немедленно остановился.
    const fake = {
      polled: [],
      async getUpdates(p) {
        this.polled.push(p);
        return { ok: false, error_code: 401 };
      },
    };
    const result = maybeStartTelegramBot({
      token,
      nodeEnv: 'production',
      createTransport: (t) => {
        transportTokens.push(t);
        return fake;
      },
      logger: { warn: () => {}, error: () => {} },
    });
    assert.equal(result.started, true);
    assert.equal(transportTokens.length, 1, 'createTransport вызван один раз');
    assert.equal(transportTokens[0], token, 'createTransport получил токен');
  });

  test('startPolling: фатальный 401 -> цикл завершается после одного запроса', async () => {
    const transport = {
      polled: [],
      async getUpdates(p) {
        this.polled.push(p);
        return { ok: false, error_code: 401 };
      },
    };
    const bot = createTelegramBot({ transport, sleep: async () => {} });
    await bot.startPolling();
    assert.equal(transport.polled.length, 1, 'на fatal-коде один запрос и стоп');
  });

  test('startPolling: сетевой сбой ограничен maxConsecutiveFailures', async () => {
    let sleeps = 0;
    const transport = {
      polled: [],
      async getUpdates() {
        this.polled.push(1);
        throw new Error('fetch failed');
      },
    };
    const bot = createTelegramBot({
      transport,
      sleep: async () => {
        sleeps += 1;
      },
      maxConsecutiveFailures: 3,
    });
    await bot.startPolling();
    assert.equal(transport.polled.length, 4, '3 ретрая + финальная попытка со стопом');
    assert.equal(sleeps, 3, 'пауза перед каждым ретраем, но не после стопа');
  });

  test('startPolling: нечисловой maxConsecutiveFailures (NaN) -> безопасный дефолт 10, цикл завершается', async () => {
    let sleeps = 0;
    const transport = {
      polled: [],
      async getUpdates() {
        this.polled.push(1);
        throw new Error('fetch failed');
      },
    };
    // NaN-лимит (например, из нечислового ENV) не должен давать бесконечный fetch-луп.
    const bot = createTelegramBot({
      transport,
      sleep: async () => {
        sleeps += 1;
      },
      maxConsecutiveFailures: NaN,
    });
    await bot.startPolling();
    assert.equal(transport.polled.length, 11, 'дефолт 10: 10 ретраев + финальная попытка со стопом');
    assert.equal(sleeps, 10, 'пауза перед каждым ретраем, но не после стопа');
  });

  test('startPolling: 429 уважает parameters.retry_after (секунды -> мс)', async () => {
    const sleepArgs = [];
    let bot;
    let calls = 0;
    const transport = {
      async getUpdates() {
        calls += 1;
        if (calls === 1) {
          return { ok: false, error_code: 429, parameters: { retry_after: 7 } };
        }
        // Первый успешный poll: останавливаем цикл изнутри фейка.
        bot.stop();
        return { ok: true, result: [] };
      },
    };
    bot = createTelegramBot({
      transport,
      sleep: async (ms) => {
        sleepArgs.push(ms);
      },
    });
    await bot.startPolling();
    assert.ok(
      sleepArgs.includes(7000),
      `ожидали паузу 7000мс из retry_after: ${JSON.stringify(sleepArgs)}`,
    );
  });
});
