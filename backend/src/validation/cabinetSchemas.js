/**
 * Схемы валидации кабинета мастера (zod): клиенты, процедуры, слоты.
 * Сообщения — на русском. Изоляция по мастеру обеспечивается на уровне роутов,
 * master_id из тела/параметров не принимается.
 */

import { z } from 'zod';
import { formatIssues } from './authSchemas.js';

export { formatIssues };

const channelEnum = z.enum(['telegram', 'email', 'sms']);

/** Схема создания клиента. */
export const clientCreateSchema = z.object({
  name: z.string().min(1, 'Имя обязательно').max(120, 'Имя не длиннее 120 символов'),
  phone: z.string().max(32, 'Телефон не длиннее 32 символов').optional(),
  email: z.string().email('Некорректный email').optional(),
  telegram_username: z.string().max(64, 'Ник не длиннее 64 символов').optional(),
  preferred_channel: channelEnum.optional(),
});

/**
 * Схема обновления клиента: все поля optional, объект не должен быть пустым.
 * PII-поля (phone/email/telegram_username) nullable — явный null затирает их в
 * NULL (152-ФЗ, право на исправление). name остаётся NOT NULL.
 */
export const clientUpdateSchema = z
  .object({
    name: z.string().min(1, 'Имя обязательно').max(120, 'Имя не длиннее 120 символов').optional(),
    phone: z.string().max(32, 'Телефон не длиннее 32 символов').nullable().optional(),
    email: z.string().email('Некорректный email').nullable().optional(),
    telegram_username: z.string().max(64, 'Ник не длиннее 64 символов').nullable().optional(),
    preferred_channel: channelEnum.optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, { message: 'Нет полей для обновления' });

/** Схема создания процедуры. */
export const procedureCreateSchema = z.object({
  name: z.string().min(1, 'Название обязательно').max(160, 'Название не длиннее 160 символов'),
  duration_minutes: z
    .number()
    .int('Длительность — целое число минут')
    .min(1, 'Длительность не меньше 1 минуты')
    .max(1440, 'Длительность не больше 1440 минут'),
  price: z.number().min(0, 'Цена не отрицательная').max(1e7, 'Слишком большая цена').optional(),
});

/**
 * Схема обновления процедуры: все поля optional, объект не должен быть пустым.
 * price nullable — явный null сбрасывает цену в NULL. name и duration_minutes
 * остаются NOT NULL (duration имеет дефолт в БД, но через API не обнуляется).
 */
export const procedureUpdateSchema = z
  .object({
    name: z.string().min(1, 'Название обязательно').max(160, 'Название не длиннее 160 символов').optional(),
    duration_minutes: z
      .number()
      .int('Длительность — целое число минут')
      .min(1, 'Длительность не меньше 1 минуты')
      .max(1440, 'Длительность не больше 1440 минут')
      .optional(),
    price: z.number().min(0, 'Цена не отрицательная').max(1e7, 'Слишком большая цена').nullable().optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, { message: 'Нет полей для обновления' });

/** Настенное время мастера: date-only или date-time без оффсета. */
export const wallDateTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/, 'Ожидается YYYY-MM-DD или YYYY-MM-DDTHH:mm');

/** Схема создания слота: длительность задаётся процедурой ИЛИ явно. */
export const slotCreateSchema = z
  .object({
    client_id: z.string().uuid('Некорректный идентификатор клиента'),
    procedure_id: z.string().uuid('Некорректный идентификатор процедуры').optional(),
    starts_at: wallDateTime,
    duration_minutes: z
      .number()
      .int('Длительность — целое число минут')
      .min(1, 'Длительность не меньше 1 минуты')
      .max(1440, 'Длительность не больше 1440 минут')
      .optional(),
  })
  .refine((obj) => obj.procedure_id !== undefined || obj.duration_minutes !== undefined, {
    message: 'Укажите процедуру или длительность',
  });

/** Схема обновления/переноса слота: непустой объект. */
export const slotUpdateSchema = z
  .object({
    procedure_id: z.string().uuid('Некорректный идентификатор процедуры').nullable().optional(),
    starts_at: wallDateTime.optional(),
    duration_minutes: z
      .number()
      .int('Длительность — целое число минут')
      .min(1, 'Длительность не меньше 1 минуты')
      .max(1440, 'Длительность не больше 1440 минут')
      .optional(),
  })
  .refine((obj) => Object.keys(obj).length > 0, { message: 'Нет полей для обновления' });

/**
 * Схема диапазона выборки слотов (для req.query). Интервал полуоткрытый
 * [from, to); для выборки одного дня D передавайте from=D, to=D+1 (см. подробно
 * GET /api/slots в routes/slots.js).
 */
export const slotRangeSchema = z.object({
  from: wallDateTime,
  to: wallDateTime,
});

/** Схема ручного исхода слота мастером. */
export const slotOutcomeSchema = z.object({
  outcome: z.enum(['completed', 'no_show']),
});
