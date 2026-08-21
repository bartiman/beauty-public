/**
 * Роутер аналитики кабинета (/api/analytics, §6.6, §11).
 *
 * Все маршруты под requireAuth, изоляция строго по req.master.id. Диапазон
 * from/to мастер задаёт в своей таймзоне (настенное время), сервер переводит в
 * UTC; интервал полуоткрытый [from, to). Производные показатели (confirmed_rate,
 * counts.total) считаются здесь, модели отдают сырые агрегаты.
 */

import { Router } from 'express';

import * as analyticsModel from '../models/analytics.js';
import * as messageLogModel from '../models/messageLog.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { sendError } from '../http/errors.js';
import { wallTimeToUtc, normalizeWall, InvalidLocalTimeError } from '../utils/timezone.js';
import {
  summaryQuerySchema,
  timeseriesQuerySchema,
  messagesQuerySchema,
  formatIssues,
} from '../validation/analyticsSchemas.js';

export const analyticsRouter = Router();

analyticsRouter.use(requireAuth);

/**
 * Парсит query по zod-схеме, при ошибке отвечает 400 validation_error.
 *
 * @param {import('zod').ZodTypeAny} schema Схема валидации.
 * @param {*} payload Данные query.
 * @param {import('express').Response} res Ответ.
 * @returns {object|null} Валидные данные либо null (ответ уже отправлен).
 */
function parse(schema, payload, res) {
  const result = schema.safeParse(payload ?? {});
  if (!result.success) {
    sendError(res, 400, 'validation_error', 'Проверьте корректность данных', formatIssues(result.error));
    return null;
  }
  return result.data;
}

/**
 * Переводит настенный диапазон from/to мастера в границы UTC.
 *
 * @param {{from: string, to: string}} range Диапазон (настенное время).
 * @param {string} tz IANA-таймзона мастера.
 * @returns {{fromUtc: Date, toUtc: Date}} Границы периода в UTC.
 */
function rangeToUtc(range, tz) {
  return {
    fromUtc: wallTimeToUtc(normalizeWall(range.from), tz),
    toUtc: wallTimeToUtc(normalizeWall(range.to), tz),
  };
}

/**
 * Маппит ошибку некорректного локального времени в 400 validation_error.
 *
 * @param {import('express').Response} res Ответ.
 * @param {*} err Перехваченная ошибка.
 * @returns {boolean} true — ошибка обработана и ответ отправлен.
 */
function mapTimeError(res, err) {
  if (err instanceof InvalidLocalTimeError) {
    sendError(res, 400, 'validation_error', 'Некорректное или несуществующее локальное время', [
      { field: 'datetime', message: err.message },
    ]);
    return true;
  }
  return false;
}

// GET /api/analytics/summary?from=&to= — сводка по слотам за период.
analyticsRouter.get('/analytics/summary', async (req, res, next) => {
  try {
    const range = parse(summaryQuerySchema, req.query, res);
    if (!range) return;

    const { fromUtc, toUtc } = rangeToUtc(range, req.master.timezone);
    const row = await analyticsModel.slotSummary(req.master.id, fromUtc, toUtc);
    const confirmedRate = row.total > 0 ? Math.round((row.client_confirmed / row.total) * 100) / 100 : null;
    res.status(200).json({
      total: row.total,
      completed: row.completed,
      no_show: row.no_show,
      cancelled: row.cancelled,
      confirmed: row.confirmed,
      scheduled: row.scheduled,
      confirmed_rate: confirmedRate,
    });
  } catch (err) {
    if (mapTimeError(res, err)) return;
    next(err);
  }
});

// GET /api/analytics/messages?from=&to=&channel=&limit=&offset= — журнал отправок.
analyticsRouter.get('/analytics/messages', async (req, res, next) => {
  try {
    const params = parse(messagesQuerySchema, req.query, res);
    if (!params) return;

    const { fromUtc, toUtc } = rangeToUtc(params, req.master.timezone);
    const channel = params.channel ?? null;

    const [rows, total, byChannel] = await Promise.all([
      messageLogModel.listByMasterFiltered(req.master.id, {
        fromUtc,
        toUtc,
        channel,
        limit: params.limit,
        offset: params.offset,
      }),
      messageLogModel.countByMasterFiltered(req.master.id, { fromUtc, toUtc, channel }),
      messageLogModel.channelCounts(req.master.id, { fromUtc, toUtc }),
    ]);

    res.status(200).json({
      messages: rows.map(messageLogModel.toPublic),
      total,
      limit: params.limit,
      offset: params.offset,
      counts: {
        total: byChannel.telegram + byChannel.email + byChannel.sms,
        byChannel,
      },
    });
  } catch (err) {
    if (mapTimeError(res, err)) return;
    next(err);
  }
});

// GET /api/analytics/timeseries?from=&to=&granularity= — ряд по дням/неделям.
analyticsRouter.get('/analytics/timeseries', async (req, res, next) => {
  try {
    const params = parse(timeseriesQuerySchema, req.query, res);
    if (!params) return;

    const tz = req.master.timezone;
    const { fromUtc, toUtc } = rangeToUtc(params, tz);
    const points = await analyticsModel.slotTimeseries(
      req.master.id,
      fromUtc,
      toUtc,
      tz,
      params.granularity,
    );
    res.status(200).json({ granularity: params.granularity, points });
  } catch (err) {
    if (mapTimeError(res, err)) return;
    next(err);
  }
});
