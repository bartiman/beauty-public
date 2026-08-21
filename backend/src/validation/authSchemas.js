/**
 * Схемы валидации входных данных аутентификации (zod). Сообщения — на русском.
 */

import { z } from 'zod';

/**
 * Проверяет, что строка — валидная IANA-таймзона.
 *
 * @param {string} tz Имя таймзоны.
 * @returns {boolean} true — таймзона распознана средой.
 */
export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || tz.length === 0) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const timezoneSchema = z
  .string()
  .refine(isValidTimeZone, { message: 'Неизвестная таймзона (ожидается IANA, напр. Europe/Moscow)' });

const passwordSchema = z
  .string()
  .min(8, 'Пароль должен быть не короче 8 символов')
  .max(200, 'Пароль должен быть не длиннее 200 символов');

const emailSchema = z.string().email('Некорректный email');

/** Схема регистрации мастера. */
export const registerSchema = z.object({
  name: z.string().min(1, 'Имя обязательно').max(120, 'Имя не длиннее 120 символов'),
  email: emailSchema,
  password: passwordSchema,
  timezone: timezoneSchema.optional(),
});

/** Схема входа. Формат email на входе не раскрываем — достаточно непустых полей. */
export const loginSchema = z.object({
  email: z.string().min(1, 'Укажите email'),
  password: z.string().min(1, 'Укажите пароль'),
});

/** Схема запроса сброса пароля. */
export const forgotSchema = z.object({
  email: emailSchema,
});

/** Схема установки нового пароля по токену. */
export const resetSchema = z.object({
  token: z.string().min(1, 'Токен обязателен'),
  password: passwordSchema,
});

/** Схема подтверждения email по токену. */
export const verifySchema = z.object({
  token: z.string().min(1, 'Токен обязателен'),
});

/** Схема изменения настроек профиля. */
export const settingsSchema = z.object({
  name: z.string().min(1, 'Имя обязательно').max(120, 'Имя не длиннее 120 символов').optional(),
  timezone: timezoneSchema.optional(),
});

/**
 * Преобразует ошибки zod в массив деталей для тела ответа.
 *
 * @param {import('zod').ZodError} error Ошибка валидации.
 * @returns {Array<{field: string, message: string}>} Детали ошибок.
 */
export function formatIssues(error) {
  return error.issues.map((issue) => ({
    field: issue.path.join('.'),
    message: issue.message,
  }));
}
