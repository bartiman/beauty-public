/**
 * Роутер привязки Telegram (/api/clients/:id/telegram-link, §6.2).
 *
 * Под requireAuth, изоляция строго по req.master.id: код выдаётся только для
 * клиента текущего мастера (сервис проверяет принадлежность). Возвращает
 * deep-link и код для передачи клиенту.
 */

import { Router } from 'express';

import { requireAuth } from '../middleware/requireAuth.js';
import { sendError } from '../http/errors.js';
import * as telegramLinkService from '../services/telegramLinkService.js';

export const telegramRouter = Router();

telegramRouter.use(requireAuth);

// POST /api/clients/:id/telegram-link — выдать deep-link/код привязки клиента.
telegramRouter.post('/clients/:id/telegram-link', async (req, res, next) => {
  try {
    const result = await telegramLinkService.issueLinkToken(req.master.id, req.params.id);
    if (!result) {
      sendError(res, 404, 'not_found', 'Клиент не найден');
      return;
    }
    res.status(201).json({ deep_link: result.deepLink, code: result.code });
  } catch (err) {
    next(err);
  }
});
