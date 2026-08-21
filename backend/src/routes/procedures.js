/**
 * Роутер процедур/услуг (/api/procedures) и справочника шаблонов
 * (/api/procedure-templates).
 *
 * Все маршруты под requireAuth, изоляция строго по req.master.id. Справочник
 * шаблонов глобален (общий для всех мастеров), но доступен только под сессией.
 */

import { Router } from 'express';

import * as procedureModel from '../models/procedure.js';
import * as procedureTemplateModel from '../models/procedureTemplate.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { sendError } from '../http/errors.js';
import {
  procedureCreateSchema,
  procedureUpdateSchema,
  formatIssues,
} from '../validation/cabinetSchemas.js';

export const proceduresRouter = Router();

proceduresRouter.use(requireAuth);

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

// GET /api/procedures — список процедур мастера.
proceduresRouter.get('/procedures', async (req, res, next) => {
  try {
    const rows = await procedureModel.listByMaster(req.master.id);
    res.status(200).json({ procedures: rows.map(procedureModel.toPublic) });
  } catch (err) {
    next(err);
  }
});

// POST /api/procedures — создание процедуры.
proceduresRouter.post('/procedures', async (req, res, next) => {
  try {
    const data = parseBody(procedureCreateSchema, req, res);
    if (!data) return;

    const created = await procedureModel.create(req.master.id, data);
    res.status(201).json({ procedure: procedureModel.toPublic(created) });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/procedures/:id — изменение процедуры.
proceduresRouter.patch('/procedures/:id', async (req, res, next) => {
  try {
    const data = parseBody(procedureUpdateSchema, req, res);
    if (!data) return;

    const updated = await procedureModel.update(req.master.id, req.params.id, data);
    if (!updated) {
      sendError(res, 404, 'not_found', 'Процедура не найдена');
      return;
    }
    res.status(200).json({ procedure: procedureModel.toPublic(updated) });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/procedures/:id — удаление процедуры (слоты сохраняются, SET NULL).
proceduresRouter.delete('/procedures/:id', async (req, res, next) => {
  try {
    const removed = await procedureModel.remove(req.master.id, req.params.id);
    if (!removed) {
      sendError(res, 404, 'not_found', 'Процедура не найдена');
      return;
    }
    res.status(200).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// GET /api/procedure-templates — отраслевой справочник услуг.
proceduresRouter.get('/procedure-templates', async (_req, res, next) => {
  try {
    const rows = await procedureTemplateModel.listActive();
    res.status(200).json({ templates: rows.map(procedureTemplateModel.toPublic) });
  } catch (err) {
    next(err);
  }
});
