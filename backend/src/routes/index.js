import { Router } from 'express';
import { healthRouter } from './health.js';
import { publicActionsRouter } from './publicActions.js';
import { authRouter } from './auth.js';
import { clientsRouter } from './clients.js';
import { proceduresRouter } from './procedures.js';
import { slotsRouter } from './slots.js';
import { cascadeRouter } from './cascade.js';
import { telegramRouter } from './telegram.js';
import { analyticsRouter } from './analytics.js';

export const apiRouter = Router();

// Системные эндпоинты.
apiRouter.use(healthRouter);

// Публичные роуты приёма ответа клиента по ссылке из письма (вне /api, без
// requireAuth): GET/POST /r/<token>. Монтируются до доменных /api.
apiRouter.use(publicActionsRouter);

// Доменные роуты под /api.
apiRouter.use('/api', authRouter);
apiRouter.use('/api', clientsRouter);
apiRouter.use('/api', proceduresRouter);
apiRouter.use('/api', slotsRouter);
apiRouter.use('/api', cascadeRouter);
apiRouter.use('/api', telegramRouter);
apiRouter.use('/api', analyticsRouter);

// Остальные доменные роуты (Telegram-бот, email-подтверждение) появятся здесь
// по мере реализации фич.
