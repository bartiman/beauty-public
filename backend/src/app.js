import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { apiRouter } from './routes/index.js';
import { config } from './config/env.js';
import { trustProxy } from './auth/authEnv.js';

/**
 * Собирает и настраивает экземпляр Express-приложения:
 * парсинг JSON, request-id, корневой роутер и базовый обработчик ошибок.
 *
 * @returns {import('express').Express} Сконфигурированное приложение.
 */
export function createApp() {
  const app = express();

  // Доверие к X-Forwarded-For (за обратным прокси) — для корректного req.ip
  // в rate-limit. Управляется ENV TRUST_PROXY (по умолчанию выключено).
  if (trustProxy) {
    app.set('trust proxy', 1);
  }

  // CORS: разрешаем браузерные запросы только с доверённых origin фронта
  // (список из ENV). credentials=true — чтобы браузер слал cookie сессии.
  // Подключаем до роутера, чтобы заголовки попали в ответы.
  app.use(cors({ origin: config.corsOrigin, credentials: true }));

  app.use(express.json());
  app.use(cookieParser());

  // Простой request-id для трассировки запросов в логах.
  app.use((req, res, next) => {
    const requestId = req.headers['x-request-id'] ?? cryptoRandomId();
    req.requestId = requestId;
    res.setHeader('x-request-id', requestId);
    next();
  });

  app.use(apiRouter);

  // 404 для неизвестных маршрутов.
  app.use((req, res) => {
    res.status(404).json({ error: 'not_found', path: req.path });
  });

  // Базовый обработчик ошибок: единый JSON-формат, без утечки стека наружу.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, _next) => {
    console.error(`[${req.requestId}] Необработанная ошибка:`, err);
    res.status(err.status ?? 500).json({ error: 'internal_error' });
  });

  return app;
}

/**
 * Генерирует короткий случайный идентификатор запроса.
 *
 * @returns {string} Идентификатор в hex-формате.
 */
function cryptoRandomId() {
  return Math.random().toString(16).slice(2, 10);
}
