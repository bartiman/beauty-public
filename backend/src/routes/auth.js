/**
 * Роутер аутентификации мастера (/api/auth).
 *
 * Серверные сессии (cookie nz_session, в БД sha256), Argon2id-пароли,
 * одноразовые токены reset/verify, anti-enumeration на login/forgot,
 * rate-limit по IP, валидация zod. Формат ошибок: { error: { code, message, details? } }.
 */

import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';

import * as masterModel from '../models/master.js';
import * as authTokenModel from '../models/authToken.js';
import * as cascadeSettingsModel from '../models/cascadeSettings.js';
import { withTransaction } from '../db/pool.js';
import { hashPassword, verifyPassword } from '../auth/passwords.js';
import { generateToken, hashToken } from '../auth/tokens.js';
import { startSession, endCurrentSession, endAllSessions } from '../auth/sessions.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { sendError } from '../http/errors.js';
import {
  sendPasswordResetEmail,
  sendVerificationEmail,
} from '../services/emailService.js';
import {
  registerSchema,
  loginSchema,
  forgotSchema,
  resetSchema,
  verifySchema,
  settingsSchema,
  formatIssues,
} from '../validation/authSchemas.js';
import {
  appBaseUrl,
  resetTokenTtlMs,
  verifyTokenTtlMs,
  loginRateLimit,
  forgotRateLimit,
  registerRateLimit,
  resetRateLimit,
} from '../auth/authEnv.js';

export const authRouter = Router();

const DEFAULT_TIMEZONE = 'Europe/Moscow';
const PG_UNIQUE_VIOLATION = '23505';

/**
 * Создаёт rate-limiter с единым форматом ответа 429.
 *
 * @param {{windowMs: number, max: number}} opts Параметры лимита.
 * @returns {import('express').RequestHandler} Middleware ограничителя.
 */
function makeLimiter({ windowMs, max }) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) =>
      sendError(res, 429, 'rate_limited', 'Слишком много попыток, попробуйте позже'),
  });
}

const loginLimiter = makeLimiter(loginRateLimit);
const forgotLimiter = makeLimiter(forgotRateLimit);
const registerLimiter = makeLimiter(registerRateLimit);
const resetLimiter = makeLimiter(resetRateLimit);

/**
 * Парсит тело по zod-схеме, при ошибке отвечает 400 validation_error.
 *
 * @param {import('zod').ZodTypeAny} schema Схема валидации.
 * @param {import('express').Request} req Запрос.
 * @param {import('express').Response} res Ответ.
 * @returns {object|null} Валидные данные либо null (ответ уже отправлен).
 */
function parseBody(schema, req, res) {
  const result = schema.safeParse(req.body ?? {});
  if (!result.success) {
    sendError(res, 400, 'validation_error', 'Проверьте корректность данных', formatIssues(result.error));
    return null;
  }
  return result.data;
}

/**
 * Создаёт одноразовый токен заданного назначения и возвращает сырой токен.
 *
 * @param {string} masterId Идентификатор мастера.
 * @param {'reset'|'verify'} purpose Назначение.
 * @param {number} ttlMs Время жизни в миллисекундах.
 * @returns {Promise<string>} Сырой токен для ссылки.
 */
async function issueToken(masterId, purpose, ttlMs) {
  const token = generateToken();
  await authTokenModel.create({
    masterId,
    purpose,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + ttlMs),
  });
  return token;
}

// POST /api/auth/register — открытая саморегистрация мастера.
// Лимитер по IP стоит ПЕРЕД обработчиком: защищает дорогой Argon2id от DoS.
authRouter.post('/auth/register', registerLimiter, async (req, res, next) => {
  try {
    const data = parseBody(registerSchema, req, res);
    if (!data) return;

    const existing = await masterModel.findByEmail(data.email);
    if (existing) {
      sendError(res, 409, 'email_taken', 'Пользователь с таким email уже существует');
      return;
    }

    const passwordHash = await hashPassword(data.password);
    let master;
    try {
      // Создание мастера и его дефолтной конфигурации каскада — в одной
      // транзакции (M1): иначе узкое окно сбоя между INSERT мастера и
      // createDefaults оставит мастера без конфигурации и молча без
      // напоминаний по новым слотам. При сбое createDefaults откатывается
      // и сам мастер.
      master = await withTransaction(async (db) => {
        const created = await masterModel.create(
          {
            name: data.name,
            email: data.email,
            passwordHash,
            timezone: data.timezone ?? DEFAULT_TIMEZONE,
          },
          db,
        );
        // Дефолтная конфигурация каскада (C1, §5.2): ступени Telegram/Email
        // и настройки fallback. Без неё новые слоты не запланируют напоминания.
        await cascadeSettingsModel.createDefaults(db, created.id);
        return created;
      });
    } catch (err) {
      if (err.code === PG_UNIQUE_VIOLATION) {
        sendError(res, 409, 'email_taken', 'Пользователь с таким email уже существует');
        return;
      }
      throw err;
    }

    await startSession(res, master.id, req);

    // Best-effort письмо верификации — не блокирует регистрацию.
    const verifyToken = await issueToken(master.id, 'verify', verifyTokenTtlMs);
    await sendVerificationEmail(master.email, `${appBaseUrl}/verify?token=${verifyToken}`);

    res.status(201).json({ master: masterModel.toPublic(master) });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/login — вход по email/паролю.
authRouter.post('/auth/login', loginLimiter, async (req, res, next) => {
  try {
    const data = parseBody(loginSchema, req, res);
    if (!data) return;

    const master = await masterModel.findByEmail(data.email);
    // Всегда прогоняем verify (dummy при отсутствии юзера) — против timing-leak.
    const ok = await verifyPassword(master?.password_hash ?? null, data.password);
    if (!master || !ok) {
      sendError(res, 401, 'invalid_credentials', 'Неверный email или пароль');
      return;
    }

    await startSession(res, master.id, req);
    res.status(200).json({ master: masterModel.toPublic(master) });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/logout — гасит текущую сессию.
authRouter.post('/auth/logout', async (req, res, next) => {
  try {
    await endCurrentSession(req, res);
    res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/password/forgot — запрос сброса пароля (anti-enumeration).
authRouter.post('/auth/password/forgot', forgotLimiter, async (req, res, next) => {
  try {
    const data = parseBody(forgotSchema, req, res);
    if (!data) return;

    const master = await masterModel.findByEmail(data.email);
    if (master) {
      await authTokenModel.invalidateUnused(master.id, 'reset');
      const token = await issueToken(master.id, 'reset', resetTokenTtlMs);
      await sendPasswordResetEmail(master.email, `${appBaseUrl}/reset?token=${token}`);
    }

    // Всегда одинаковый ответ — не раскрываем существование email.
    res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/password/reset — установка нового пароля по токену.
// Лимитер по IP стоит ПЕРЕД обработчиком: гасит перебор токенов сброса.
authRouter.post('/auth/password/reset', resetLimiter, async (req, res, next) => {
  try {
    const data = parseBody(resetSchema, req, res);
    if (!data) return;

    // Атомарно гасим токен ДО дорогого Argon2id: одноразовость гарантирована
    // самим UPDATE (used_at IS NULL в условии), TOCTOU-гонка закрыта.
    const token = await authTokenModel.consume(hashToken(data.token), 'reset');
    if (!token) {
      sendError(res, 400, 'invalid_token', 'Ссылка недействительна или устарела');
      return;
    }

    const passwordHash = await hashPassword(data.password);
    await masterModel.updatePasswordHash(token.master_id, passwordHash);
    // Сброс пароля гасит все сессии мастера (выход со всех устройств).
    await endAllSessions(token.master_id);

    res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// POST /api/auth/email/verify — подтверждение email по токену.
authRouter.post('/auth/email/verify', async (req, res, next) => {
  try {
    const data = parseBody(verifySchema, req, res);
    if (!data) return;

    // Атомарно гасим verify-токен: повторное подтверждение по той же ссылке
    // вернёт null и 400 (одноразовость без TOCTOU-гонки).
    const token = await authTokenModel.consume(hashToken(data.token), 'verify');
    if (!token) {
      sendError(res, 400, 'invalid_token', 'Ссылка недействительна или устарела');
      return;
    }

    await masterModel.markEmailVerified(token.master_id);

    res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/auth/me — профиль текущего мастера.
authRouter.get('/auth/me', requireAuth, (req, res) => {
  res.status(200).json({ master: masterModel.toPublic(req.master) });
});

// PATCH /api/auth/settings — изменение имени/таймзоны.
authRouter.patch('/auth/settings', requireAuth, async (req, res, next) => {
  try {
    const data = parseBody(settingsSchema, req, res);
    if (!data) return;

    const updated = await masterModel.updateProfile(req.master.id, data);
    res.status(200).json({ master: masterModel.toPublic(updated) });
  } catch (err) {
    next(err);
  }
});
