/**
 * Роутер карточек клиентов (/api/clients).
 *
 * Все маршруты под requireAuth, изоляция строго по req.master.id. DELETE —
 * полное стирание клиента и его слотов (152-ФЗ, см. slotService.eraseClient).
 */

import { Router } from 'express';

import * as clientModel from '../models/client.js';
import * as slotModel from '../models/slot.js';
import { eraseClient } from '../services/slotService.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { sendError } from '../http/errors.js';
import { clientCreateSchema, clientUpdateSchema, formatIssues } from '../validation/cabinetSchemas.js';

export const clientsRouter = Router();

clientsRouter.use(requireAuth);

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

// GET /api/clients — список клиентов мастера.
clientsRouter.get('/clients', async (req, res, next) => {
  try {
    const rows = await clientModel.listByMaster(req.master.id);
    res.status(200).json({ clients: rows.map(clientModel.toPublic) });
  } catch (err) {
    next(err);
  }
});

// POST /api/clients — создание клиента.
clientsRouter.post('/clients', async (req, res, next) => {
  try {
    const data = parseBody(clientCreateSchema, req, res);
    if (!data) return;

    const created = await clientModel.create(req.master.id, data);
    res.status(201).json({ client: clientModel.toPublic(created) });
  } catch (err) {
    next(err);
  }
});

// GET /api/clients/:id — карточка клиента.
clientsRouter.get('/clients/:id', async (req, res, next) => {
  try {
    const row = await clientModel.findByIdForMaster(req.master.id, req.params.id);
    if (!row) {
      sendError(res, 404, 'not_found', 'Клиент не найден');
      return;
    }
    const slots = await slotModel.listByClient(req.master.id, req.params.id);
    res.status(200).json({ client: { ...clientModel.toPublic(row), slots: slots.map(slotModel.toPublic) } });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/clients/:id — изменение карточки.
clientsRouter.patch('/clients/:id', async (req, res, next) => {
  try {
    const data = parseBody(clientUpdateSchema, req, res);
    if (!data) return;

    const updated = await clientModel.update(req.master.id, req.params.id, data);
    if (!updated) {
      sendError(res, 404, 'not_found', 'Клиент не найден');
      return;
    }
    res.status(200).json({ client: clientModel.toPublic(updated) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/clients/:id — стирание клиента и его слотов (152-ФЗ).
clientsRouter.delete('/clients/:id', async (req, res, next) => {
  try {
    const erased = await eraseClient(req.master.id, req.params.id);
    if (!erased) {
      sendError(res, 404, 'not_found', 'Клиент не найден');
      return;
    }
    res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});
