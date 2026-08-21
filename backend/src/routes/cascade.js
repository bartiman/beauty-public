/**
 * Роутер конфигурации каскада (/api/cascade, §6.5).
 *
 * Мастер настраивает порядок каналов (drag-and-drop), вкл/выкл и тайминги, а
 * также fallback мастеру. Изоляция строго по req.master.id: master_id берётся
 * из сессии, из тела не принимается. Замена конфигурации — атомарно в транзакции.
 */

import { Router } from 'express';

import * as cascadeSettingsModel from '../models/cascadeSettings.js';
import { withTransaction } from '../db/pool.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { sendError } from '../http/errors.js';
import { cascadePutSchema, formatIssues } from '../validation/cascadeSchemas.js';

export const cascadeRouter = Router();

cascadeRouter.use(requireAuth);

/**
 * Приводит строку настроек к публичному виду (без master_id/служебных полей).
 *
 * @param {object|null} row Строка cascade_settings.
 * @returns {object} Публичные настройки fallback.
 */
function settingsToPublic(row) {
  return {
    fallback_enabled: row?.fallback_enabled ?? true,
    fallback_offset_minutes: row?.fallback_offset_minutes ?? 120,
    fallback_channel: row?.fallback_channel ?? 'email',
  };
}

/**
 * Приводит строку ступени к публичному виду.
 *
 * @param {object} row Строка cascade_step.
 * @returns {object} Публичная ступень.
 */
function stepToPublic(row) {
  return {
    channel: row.channel,
    position: row.position,
    enabled: row.enabled,
    offset_minutes: row.offset_minutes,
    gap_minutes: row.gap_minutes,
  };
}

// GET /api/cascade — текущая конфигурация каскада мастера.
cascadeRouter.get('/cascade', async (req, res, next) => {
  try {
    const [settings, steps] = await Promise.all([
      cascadeSettingsModel.getSettings(req.master.id),
      cascadeSettingsModel.listSteps(req.master.id),
    ]);
    res.status(200).json({
      settings: settingsToPublic(settings),
      steps: steps.map(stepToPublic),
    });
  } catch (err) {
    next(err);
  }
});

// PUT /api/cascade — замена конфигурации (порядок/вкл-выкл/тайминги + fallback).
cascadeRouter.put('/cascade', async (req, res, next) => {
  try {
    const result = cascadePutSchema.safeParse(req.body ?? {});
    if (!result.success) {
      sendError(res, 400, 'validation_error', 'Проверьте корректность данных', formatIssues(result.error));
      return;
    }
    const data = result.data;

    await withTransaction((db) =>
      cascadeSettingsModel.replaceConfig(db, req.master.id, {
        settings: {
          fallback_enabled: data.fallback_enabled,
          fallback_offset_minutes: data.fallback_offset_minutes,
          fallback_channel: data.fallback_channel,
        },
        steps: data.steps,
      }),
    );

    const [settings, steps] = await Promise.all([
      cascadeSettingsModel.getSettings(req.master.id),
      cascadeSettingsModel.listSteps(req.master.id),
    ]);
    res.status(200).json({
      settings: settingsToPublic(settings),
      steps: steps.map(stepToPublic),
    });
  } catch (err) {
    next(err);
  }
});
