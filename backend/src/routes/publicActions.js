/**
 * Публичные роуты приёма ответа клиента по ссылке из письма (§5, §6.7).
 *
 * Inbound-сторона email-канала: клиент переходит по одноразовой ссылке
 * /r/<token> и подтверждает/отменяет визит. Монтируется в корень (ВНЕ /api,
 * без requireAuth) — секрет здесь сам неугадываемый токен в ссылке, владельца
 * канала (как chat_id в Telegram) нет. Роутер рендерит HTML сам, не доходя до
 * JSON-обработчика 404/ошибок приложения.
 *
 * Безопасность: GET немутирующий (защита от авто-перехода антивирусов/прокси —
 * мутация только POST); CSRF double-submit cookie; применение — в одной
 * транзакции с порядком блокировок строго слот → токен (единый инвариант
 * кодовой базы); rate-limit по IP; ответы без раскрытия ПД.
 */

import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { randomBytes } from 'node:crypto';

import { pool, withTransaction } from '../db/pool.js';
import { hashToken } from '../auth/tokens.js';
import * as slotActionTokenModel from '../models/slotActionToken.js';
import { recordClientResponse } from '../services/cascadeService.js';
import { escapeHtml } from '../cascade/channels/email/template.js';

export const publicActionsRouter = Router();

const CSRF_COOKIE = 'nz_csrf';

/**
 * Парсит целое из ENV с дефолтом (для лимитов rate-limit).
 *
 * @param {string|undefined} value Значение переменной окружения.
 * @param {number} fallback Значение по умолчанию.
 * @returns {number} Целое число.
 */
function intEnv(value, fallback) {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const MINUTE_MS = 60 * 1000;

// Лимиты по IP: анти-brute токена (хотя 32 байта неугадываемы) и анти-DoS.
const actionRateLimit = {
  windowMs: intEnv(process.env.RATE_LIMIT_PUBLIC_ACTION_WINDOW_MS, 15 * MINUTE_MS),
  max: intEnv(process.env.RATE_LIMIT_PUBLIC_ACTION_MAX, 60),
};

// Подписи действий для заголовка/кнопки страницы.
const ACTION_TITLES = { confirm: 'Подтвердить визит?', cancel: 'Отменить визит?' };
const ACTION_BUTTONS = { confirm: 'Подтвердить', cancel: 'Отменить' };

/**
 * Оборачивает содержимое в минимальную светлую HTML-страницу бренда.
 *
 * @param {string} title Заголовок страницы (вкладки и H1).
 * @param {string} inner Готовый HTML тела (уже безопасный).
 * @returns {string} Полный HTML-документ.
 */
function page(title, inner) {
  return (
    `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<title>${escapeHtml(title)} — Не забыл</title></head>` +
    `<body style="margin:0;padding:32px 16px;background:#f5f6f8;` +
    `font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a;">` +
    `<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;` +
    `border:1px solid #e6e8eb;padding:28px;">` +
    `<div style="font-size:18px;font-weight:600;color:#2563eb;margin-bottom:16px;">Не забыл</div>` +
    `${inner}</div></body></html>`
  );
}

/**
 * Рендерит простую информационную страницу с одним абзацем.
 *
 * @param {import('express').Response} res Ответ.
 * @param {number} status HTTP-статус.
 * @param {string} title Заголовок.
 * @param {string} text Текст сообщения.
 * @returns {void}
 */
function renderInfo(res, status, title, text) {
  res.status(status).type('html').send(
    page(title, `<p style="font-size:15px;line-height:1.5;margin:0;">${escapeHtml(text)}</p>`),
  );
}

/**
 * Признак истёкшего токена (срок прошёл относительно now).
 *
 * @param {object} token Строка токена.
 * @param {Date} now Текущий момент.
 * @returns {boolean} true — токен истёк.
 */
function isExpired(token, now) {
  return token.expires_at.getTime() <= now.getTime();
}

// Локальный парсер формы (application/x-www-form-urlencoded) только для POST.
const formParser = express.urlencoded({ extended: false });
const limiter = rateLimit({ ...actionRateLimit, standardHeaders: true, legacyHeaders: false });

/**
 * GET /r/:token — страница подтверждения/отмены (немутирующая).
 * Действие берётся из самого токена (token.action), не из ввода пользователя.
 * Ставит CSRF-cookie и кладёт то же значение в hidden-поле формы POST.
 */
publicActionsRouter.get('/r/:token', limiter, async (req, res, next) => {
  try {
    const now = new Date();
    const token = await slotActionTokenModel.findByHash(pool, hashToken(req.params.token));

    if (!token) {
      renderInfo(res, 404, 'Ссылка недействительна', 'Ссылка недействительна или устарела.');
      return;
    }
    if (token.used_at) {
      renderInfo(res, 410, 'Ссылка уже использована', 'Эта ссылка уже была использована ранее.');
      return;
    }
    if (isExpired(token, now)) {
      renderInfo(res, 410, 'Срок ссылки истёк', 'Срок действия ссылки истёк.');
      return;
    }

    // CSRF double-submit: значение в cookie (path=/r, SameSite=Lax) и в форме.
    const csrf = randomBytes(16).toString('base64url');
    res.cookie(CSRF_COOKIE, csrf, { httpOnly: false, sameSite: 'lax', path: '/r', secure: process.env.NODE_ENV === 'production' });

    const title = ACTION_TITLES[token.action];
    const button = ACTION_BUTTONS[token.action];
    const color = token.action === 'confirm' ? '#16a34a' : '#dc2626';
    const action = `/r/${encodeURIComponent(req.params.token)}/apply`;
    const inner =
      `<h1 style="font-size:20px;margin:0 0 20px;">${escapeHtml(title)}</h1>` +
      `<form method="post" action="${escapeHtml(action)}">` +
      `<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">` +
      `<button type="submit" style="display:inline-block;padding:12px 24px;border:0;border-radius:8px;` +
      `background:${color};color:#ffffff;font-weight:600;font-size:15px;cursor:pointer;">` +
      `${escapeHtml(button)}</button></form>`;
    res.status(200).type('html').send(page(title, inner));
  } catch (err) {
    next(err);
  }
});

// Активные статусы слота, для которых применение ответа клиента имеет смысл.
const ACTIVE_SLOT_STATUSES = new Set(['scheduled', 'confirmed']);

/**
 * POST /r/:token/apply — применяет действие токена.
 * CSRF double-submit; затем в одной транзакции с порядком блокировок слот →
 * токен: лочим слот, проверяем его активность, лочим и гасим токен (CAS
 * одноразовости), фиксируем ответ клиента через движок (он же гасит остальные
 * ступени). Идемпотентно: повторный POST → токен уже погашен → «ссылка уже
 * использована».
 */
publicActionsRouter.post('/r/:token/apply', limiter, formParser, async (req, res, next) => {
  // CSRF double-submit: cookie должна совпасть с полем формы.
  const cookieCsrf = req.cookies?.[CSRF_COOKIE];
  const bodyCsrf = req.body?.csrf;
  if (!cookieCsrf || !bodyCsrf || cookieCsrf !== bodyCsrf) {
    renderInfo(res, 403, 'Проверка не пройдена', 'Не удалось подтвердить запрос. Откройте ссылку заново.');
    return;
  }

  try {
    const now = new Date();
    const tokenHash = hashToken(req.params.token);

    const result = await withTransaction(async (db) => {
      // 1. Резолвим slot_id чтением без лока (нужен для лока слота первым).
      const probe = await slotActionTokenModel.findByHash(db, tokenHash);
      if (!probe) return { state: 'invalid' };

      // 2. Слот — первым (единый порядок блокировок слот → токен).
      // Читаем статус, ответ клиента и starts_at: неактивный слот (cancelled/
      // completed/no_show) блокирует применение; уже зафиксированный ответ
      // (client_response != 'none') означает, что клиент уже кликнул по одному из
      // токенов письма — парный токен гасим, но не перезаписываем решение;
      // starts_at нужен для обнаружения переноса записи (см. ниже).
      const slotRows = await db.query(
        'SELECT status, client_response, starts_at FROM core.slot WHERE id = $1 FOR UPDATE',
        [probe.slot_id],
      );
      if (slotRows.rowCount === 0) return { state: 'invalid' };
      const slotRow = slotRows.rows[0];
      if (!ACTIVE_SLOT_STATUSES.has(slotRow.status)) {
        // Слот неактивен (cancelled/completed). Гасим текущий токен (FOR UPDATE
        // уже под slot-локом — порядок слот→токен соблюдён), чтобы GET-страница
        // перестала показывать форму и парный токен не оставался без used_at.
        const inactiveTok = await slotActionTokenModel.findByHashForUpdate(db, tokenHash);
        if (inactiveTok && !inactiveTok.used_at && !isExpired(inactiveTok, now)) {
          await slotActionTokenModel.markUsed(db, inactiveTok.id, now);
        }
        return { state: 'slot_inactive' };
      }

      // 3. Токен — под локом; проверяем актуальность.
      const token = await slotActionTokenModel.findByHashForUpdate(db, tokenHash);
      if (!token) return { state: 'invalid' };
      if (token.used_at) return { state: 'used' };
      if (isExpired(token, now)) return { state: 'expired' };
      // Проверяем, не был ли слот перенесён после отправки письма: expires_at
      // токена равен starts_at слота на момент минта; расхождение = перенос.
      // Старую ссылку отклоняем — клиент получит новое письмо с новыми токенами.
      if (token.expires_at.getTime() !== new Date(slotRow.starts_at).getTime()) {
        return { state: 'stale' };
      }

      // 4. CAS-гашение токена. Делаем до проверки client_response: даже если
      // клиент уже ответил, гасим парный токен, чтобы он не мог быть применён
      // позже и изменить зафиксированное решение.
      const used = await slotActionTokenModel.markUsed(db, token.id, now);
      if (!used) return { state: 'used' };

      // Если клиент уже ответил по другому токену того же письма — не перезаписываем.
      if (slotRow.client_response !== 'none') return { state: 'already_responded' };

      // 5. Фиксируем ответ клиента (останавливает каскад, идемпотентно).
      const response = token.action === 'confirm' ? 'confirmed' : 'cancelled';
      await recordClientResponse(token.slot_id, { response, channel: 'email' }, { db, now });
      return { state: 'success', action: token.action };
    });

    if (result.state === 'invalid') {
      renderInfo(res, 404, 'Ссылка недействительна', 'Ссылка недействительна или устарела.');
      return;
    }
    if (result.state === 'used') {
      renderInfo(res, 410, 'Ссылка уже использована', 'Эта ссылка уже была использована ранее.');
      return;
    }
    if (result.state === 'expired') {
      renderInfo(res, 410, 'Срок ссылки истёк', 'Срок действия ссылки истёк.');
      return;
    }
    if (result.state === 'slot_inactive') {
      renderInfo(res, 410, 'Визит уже завершён', 'Этот визит был отменён или уже завершён. Ссылка недействительна.');
      return;
    }
    if (result.state === 'already_responded') {
      renderInfo(res, 200, 'Ответ уже зафиксирован', 'Вы уже ответили по ссылке из этого письма. Повторное действие не требуется.');
      return;
    }
    if (result.state === 'stale') {
      renderInfo(res, 410, 'Ссылка устарела', 'Запись была перенесена. Эта ссылка больше недействительна — проверьте новое письмо.');
      return;
    }

    const text =
      result.action === 'confirm'
        ? 'Спасибо! Ваш визит подтверждён.'
        : 'Визит отменён. Спасибо, что предупредили.';
    renderInfo(res, 200, 'Готово', text);
  } catch (err) {
    next(err);
  }
});
