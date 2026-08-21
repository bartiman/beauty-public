import { Router } from 'express';
import { checkConnection } from '../db/pool.js';

export const healthRouter = Router();

/**
 * GET /health — проверка живости сервиса и соединения с БД.
 * 200 — сервис работает, БД доступна.
 * 503 — сервис работает, но БД недоступна (readiness-сигнал для оркестраторов).
 */
healthRouter.get('/health', async (_req, res) => {
  const dbUp = await checkConnection();
  const statusCode = dbUp ? 200 : 503;
  res.status(statusCode).json({ status: 'ok', db: dbUp ? 'up' : 'down' });
});
