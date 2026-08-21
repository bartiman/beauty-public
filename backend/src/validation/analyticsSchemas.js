/**
 * Схемы валидации эндпоинтов аналитики (zod): сводка, временной ряд, журнал
 * сообщений. Диапазон from/to — настенное время мастера (как в слотах);
 * перевод в UTC и изоляция по мастеру — на уровне роута.
 */

import { z } from 'zod';
import { wallDateTime, formatIssues } from './cabinetSchemas.js';

export { formatIssues };

const channelEnum = z.enum(['telegram', 'email', 'sms']);

// Сообщение и путь ошибки для проверки порядка диапазона (общие для всех схем).
const RANGE_ORDER_MESSAGE = 'Начало периода (from) должно быть раньше конца (to)';
const orderedRange = (o) => o.from < o.to;
const rangeRefineOpts = { message: RANGE_ORDER_MESSAGE, path: ['to'] };

/** Схема диапазона сводки: обязательные from/to (настенное время мастера). */
export const summaryQuerySchema = z
  .object({
    from: wallDateTime,
    to: wallDateTime,
  })
  .refine(orderedRange, rangeRefineOpts);

/** Схема временного ряда: диапазон + шаг группировки (по умолчанию день). */
export const timeseriesQuerySchema = z
  .object({
    from: wallDateTime,
    to: wallDateTime,
    granularity: z.enum(['day', 'week']).default('day'),
  })
  .refine(orderedRange, rangeRefineOpts);

/** Схема выборки журнала сообщений: диапазон, опц. канал, пагинация. */
export const messagesQuerySchema = z
  .object({
    from: wallDateTime,
    to: wallDateTime,
    channel: channelEnum.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .refine(orderedRange, rangeRefineOpts);
