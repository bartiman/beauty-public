/**
 * Тесты хелпера stripTokenFromUrl: извлечение reset/verify-токена из query
 * и его удаление из адресной строки (защита от утечки через Referer/историю).
 *
 * Хелпер чистый и не зависит от Vue/DOM — работает с переданным объектом-окном,
 * поэтому тестируется обычным node:test с мок-window.
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { stripTokenFromUrl } from '../src/auth/stripTokenFromUrl.js';

/**
 * Собирает мок-объект window с location.search и спаем history.replaceState.
 *
 * @param {string} url Полный URL для разбора (pathname + search).
 * @returns {{win: object, calls: Array<{state: *, title: string, url: string}>}} Мок и журнал вызовов.
 */
function mockWindow(url) {
  const parsed = new URL(url);
  const calls = [];
  const win = {
    location: {
      pathname: parsed.pathname,
      search: parsed.search,
      href: parsed.href,
    },
    history: {
      replaceState(state, title, newUrl) {
        calls.push({ state, title, url: newUrl });
      },
    },
  };
  return { win, calls };
}

describe('stripTokenFromUrl()', () => {
  test('извлекает токен и убирает его из URL, сохраняя путь', () => {
    const { win, calls } = mockWindow('https://app.example/reset?token=abc123');

    const result = stripTokenFromUrl(win);

    assert.equal(result.token, 'abc123');
    assert.equal(result.mode, 'reset', 'путь /reset → режим сброса');
    assert.equal(calls.length, 1, 'ожидался один вызов replaceState');
    assert.equal(calls[0].url, '/reset', 'token должен быть удалён, путь сохранён');
  });

  test('сохраняет прочие query-параметры, удаляя только token; путь /verify → режим verify', () => {
    const { win, calls } = mockWindow('https://app.example/verify?token=xyz&lang=ru&ref=mail');

    const result = stripTokenFromUrl(win);

    assert.equal(result.token, 'xyz');
    assert.equal(result.mode, 'verify', 'путь /verify → режим подтверждения email');
    assert.equal(calls.length, 1);
    const url = new URL(calls[0].url, 'https://app.example');
    assert.equal(url.pathname, '/verify');
    assert.equal(url.searchParams.get('token'), null, 'token удалён');
    assert.equal(url.searchParams.get('lang'), 'ru', 'прочие параметры сохранены');
    assert.equal(url.searchParams.get('ref'), 'mail');
  });

  test('нет token -> {token:null, mode:null} и replaceState не вызывается', () => {
    const { win, calls } = mockWindow('https://app.example/reset?lang=ru');

    const result = stripTokenFromUrl(win);

    assert.equal(result.token, null);
    assert.equal(result.mode, null);
    assert.equal(calls.length, 0, 'без токена URL не трогаем');
  });
});
