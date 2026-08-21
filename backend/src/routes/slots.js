/**
 * Роутер слотов-записей (/api/slots) — календарь и бронирование.
 *
 * Все маршруты под requireAuth, изоляция строго по req.master.id. Время визита
 * мастер задаёт в своей таймзоне (настенное), сервер переводит в UTC и сам
 * вычисляет ends_at по длительности процедуры либо явной duration_minutes.
 * Защита от double-booking — в slotService (§7).
 */

import { Router } from 'express';

import * as slotModel from '../models/slot.js';
import * as procedureModel from '../models/procedure.js';
import {
  createSlot,
  updateSlot,
  ACTIVE_STATUSES,
  SlotOverlapError,
  SlotRefError,
} from '../services/slotService.js';
import { cancelForSlot } from '../services/cascadeService.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { sendError } from '../http/errors.js';
import { wallTimeToUtc, normalizeWall, InvalidLocalTimeError } from '../utils/timezone.js';
import {
  slotCreateSchema,
  slotUpdateSchema,
  slotRangeSchema,
  slotOutcomeSchema,
  formatIssues,
} from '../validation/cabinetSchemas.js';

export const slotsRouter = Router();

slotsRouter.use(requireAuth);

const MS_PER_MINUTE = 60000;

/**
 * Применяет терминальный статус к слоту мастера с guard допустимых переходов и
 * единым маппингом ошибок: 404 если слот не найден, 409 если слот уже в
 * терминальном статусе (повторная отмена/исход) либо (при requireFinished)
 * визит ещё не завершился. При успехе гасит каскад.
 *
 * @param {import('express').Request} req Запрос (req.master, req.params.id).
 * @param {import('express').Response} res Ответ.
 * @param {string} status Целевой статус (cancelled/completed/no_show).
 * @param {object} [opts] Параметры перехода.
 * @param {boolean} [opts.requireFinished] Требовать завершившийся визит
 *   (ends_at <= серверный now()) — для ручного исхода (см. setStatus).
 * @returns {Promise<void>}
 */
async function applyTerminalStatus(req, res, status, opts = {}) {
  const requireFinished = opts.requireFinished === true;
  const slot = await slotModel.setStatus(req.master.id, req.params.id, status, ACTIVE_STATUSES, {
    requireFinished,
  });
  if (!slot) {
    // Разрешаем неоднозначность null: нет слота -> 404; неактивный статус ->
    // 409 недопустимый переход; активный, но визит ещё не наступил (только при
    // requireFinished) -> 409 slot_not_finished.
    const exists = await slotModel.findByIdForMaster(req.master.id, req.params.id);
    if (!exists) {
      sendError(res, 404, 'slot_not_found', 'Запись не найдена');
    } else if (!ACTIVE_STATUSES.includes(exists.status)) {
      sendError(
        res,
        409,
        'invalid_status_transition',
        'Недопустимый переход: запись уже отменена или завершена',
      );
    } else if (requireFinished && exists.ends_at.getTime() > Date.now()) {
      sendError(
        res,
        409,
        'slot_not_finished',
        'Нельзя проставить исход: визит ещё не завершился',
      );
    } else {
      // Активен и завершился, но UPDATE не прошёл — конкурентный переход в
      // терминальный статус между UPDATE и перечитыванием. Трактуем как
      // недопустимый переход (состояние уже изменено другим запросом).
      sendError(
        res,
        409,
        'invalid_status_transition',
        'Недопустимый переход: запись уже отменена или завершена',
      );
    }
    return;
  }
  // Терминальный статус → больше не напоминаем: гасим оставшиеся ступени
  // каскада. Сам переход статуса уже зафиксирован выше (UPDATE прошёл),
  // поэтому гашение — best-effort: его сбой не должен превращать успешную
  // операцию в 500 (рассогласование ответа и состояния). Осиротевшие ступени
  // безопасны — dispatch пропустит их по неактивному статусу слота. Сбой
  // логируем для наблюдаемости.
  try {
    await cancelForSlot(slot.id);
  } catch (err) {
    console.error(`[${req.requestId}] Не удалось погасить каскад слота ${slot.id}:`, err);
  }
  res.status(200).json({ slot: slotModel.toPublic(slot) });
}

const REF_ERROR_MESSAGES = {
  client_not_found: 'Клиент не найден',
  procedure_not_found: 'Процедура не найдена',
  slot_not_found: 'Запись не найдена',
};

/**
 * Парсит данные по zod-схеме, при ошибке отвечает 400 validation_error.
 *
 * @param {import('zod').ZodTypeAny} schema Схема валидации.
 * @param {*} payload Данные для проверки (тело или query).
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
 * Маппит доменные ошибки бронирования в HTTP-ответ.
 *
 * @param {import('express').Response} res Ответ.
 * @param {*} err Перехваченная ошибка.
 * @returns {boolean} true — ошибка обработана и ответ отправлен.
 */
function mapServiceError(res, err) {
  if (err instanceof InvalidLocalTimeError) {
    sendError(res, 400, 'validation_error', 'Некорректное или несуществующее локальное время', [
      { field: 'datetime', message: err.message },
    ]);
    return true;
  }
  if (err instanceof SlotOverlapError) {
    sendError(res, 409, 'slot_overlap', 'На это время уже есть запись');
    return true;
  }
  if (err instanceof SlotRefError) {
    sendError(res, 404, err.code, REF_ERROR_MESSAGES[err.code] ?? 'Не найдено');
    return true;
  }
  return false;
}

// GET /api/slots?from=&to= — слоты в диапазоне (для календаря).
//
// Интервал ПОЛУОТКРЫТЫЙ: [from, to) — слот попадает в выборку, если
// starts_at < to И ends_at > from. Время date-only (YYYY-MM-DD) трактуется как
// 00:00 этого дня в таймзоне мастера. Следствие для фронта: чтобы получить один
// день D, передавайте from=D, to=D+1 (следующий день). Запрос from==to (включая
// from=D&to=D) даёт ПУСТОЙ результат — это корректное поведение, а не ошибка.
slotsRouter.get('/slots', async (req, res, next) => {
  try {
    const range = parse(slotRangeSchema, req.query, res);
    if (!range) return;

    const tz = req.master.timezone;
    const fromUtc = wallTimeToUtc(normalizeWall(range.from), tz);
    const toUtc = wallTimeToUtc(normalizeWall(range.to), tz);

    const rows = await slotModel.listByMasterRange(req.master.id, fromUtc, toUtc);
    res.status(200).json({ slots: rows.map(slotModel.toPublic) });
  } catch (err) {
    if (mapServiceError(res, err)) return;
    next(err);
  }
});

// POST /api/slots — создание записи (сервер вычисляет ends_at).
slotsRouter.post('/slots', async (req, res, next) => {
  try {
    const data = parse(slotCreateSchema, req.body, res);
    if (!data) return;

    // Длительность: явная duration_minutes имеет приоритет, иначе берётся из
    // процедуры (которая проверяется на принадлежность мастеру).
    let durationMin = data.duration_minutes;
    if (durationMin === undefined) {
      const procedure = await procedureModel.findByIdForMaster(req.master.id, data.procedure_id);
      if (!procedure) {
        sendError(res, 404, 'procedure_not_found', 'Процедура не найдена');
        return;
      }
      durationMin = procedure.duration_minutes;
    }

    const startsAt = wallTimeToUtc(normalizeWall(data.starts_at), req.master.timezone);
    const endsAt = new Date(startsAt.getTime() + durationMin * MS_PER_MINUTE);

    const slot = await createSlot({
      masterId: req.master.id,
      clientId: data.client_id,
      procedureId: data.procedure_id ?? null,
      startsAt,
      endsAt,
    });
    // Ступени каскада материализуются атомарно внутри createSlot (§8.1).
    res.status(201).json({ slot: slotModel.toPublic(slot) });
  } catch (err) {
    if (mapServiceError(res, err)) return;
    next(err);
  }
});

// PATCH /api/slots/:id — перенос/изменение записи.
slotsRouter.patch('/slots/:id', async (req, res, next) => {
  try {
    const data = parse(slotUpdateSchema, req.body, res);
    if (!data) return;

    const current = await slotModel.findByIdForMaster(req.master.id, req.params.id);
    if (!current) {
      sendError(res, 404, 'slot_not_found', 'Запись не найдена');
      return;
    }

    const procedureProvided = Object.prototype.hasOwnProperty.call(data, 'procedure_id');

    // Новая длительность: явная > из новой процедуры > прежняя (ends-starts).
    let durationMin;
    if (data.duration_minutes !== undefined) {
      durationMin = data.duration_minutes;
    } else if (data.procedure_id) {
      const procedure = await procedureModel.findByIdForMaster(req.master.id, data.procedure_id);
      if (!procedure) {
        sendError(res, 404, 'procedure_not_found', 'Процедура не найдена');
        return;
      }
      durationMin = procedure.duration_minutes;
    } else {
      durationMin =
        (current.ends_at.getTime() - current.starts_at.getTime()) / MS_PER_MINUTE;
    }

    const startsAt =
      data.starts_at !== undefined
        ? wallTimeToUtc(normalizeWall(data.starts_at), req.master.timezone)
        : current.starts_at;
    const endsAt = new Date(startsAt.getTime() + durationMin * MS_PER_MINUTE);

    const slot = await updateSlot({
      masterId: req.master.id,
      slotId: req.params.id,
      procedureId: procedureProvided ? data.procedure_id ?? null : null,
      procedureProvided,
      startsAt,
      endsAt,
    });
    // Перепланирование каскада выполняется атомарно внутри updateSlot (§6.3).
    res.status(200).json({ slot: slotModel.toPublic(slot) });
  } catch (err) {
    if (mapServiceError(res, err)) return;
    next(err);
  }
});

// POST /api/slots/:id/cancel — отмена записи (освобождает время).
slotsRouter.post('/slots/:id/cancel', async (req, res, next) => {
  try {
    await applyTerminalStatus(req, res, 'cancelled');
  } catch (err) {
    next(err);
  }
});

// POST /api/slots/:id/outcome — ручной исход записи мастером.
// requireFinished: исход (completed/no_show) допустим только для завершившегося
// визита (ends_at <= серверный now()) — серверный бизнес-инвариант, чтобы нельзя
// было через API/devtools преждевременно погасить каскад напоминаний будущему
// визиту (отмена через /cancel такого ограничения не имеет — отменять можно и
// заранее).
slotsRouter.post('/slots/:id/outcome', async (req, res, next) => {
  try {
    const data = parse(slotOutcomeSchema, req.body, res);
    if (!data) return;

    await applyTerminalStatus(req, res, data.outcome, { requireFinished: true });
  } catch (err) {
    next(err);
  }
});
