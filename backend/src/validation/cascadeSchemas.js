/**
 * Схемы валидации конфигурации каскада (zod, §6.5).
 *
 * Изоляция по мастеру — на уровне роута (master_id из сессии, не из тела).
 * SMS-канал в v1 не настраивается (задел v2, §13.1) — клиентские ступени и
 * fallback ограничены telegram|email. Инварианты порядка/таймингов проверяются
 * refine-правилами, чтобы fallback и эскалация не приходили «не по порядку».
 */

import { z } from 'zod';
import { formatIssues } from './authSchemas.js';

export { formatIssues };

const deliverableChannel = z.enum(['telegram', 'email']);

const offsetMinutes = z
  .number()
  .int('Смещение — целое число минут')
  .min(0, 'Смещение не отрицательное')
  .max(43200, 'Смещение не больше 30 суток');

const gapMinutes = z
  .number()
  .int('Интервал эскалации — целое число минут')
  .min(0, 'Интервал не отрицательный')
  .max(43200, 'Интервал не больше 30 суток');

/** Одна ступень каскада. */
const stepSchema = z.object({
  channel: deliverableChannel,
  position: z.number().int('Позиция — целое число').min(1, 'Позиция от 1'),
  enabled: z.boolean(),
  offset_minutes: offsetMinutes,
  gap_minutes: gapMinutes.nullable().optional(),
});

/**
 * Схема PUT /api/cascade: настройки fallback + упорядоченные ступени.
 * Инварианты (§6.5):
 *  (1) ≥1 включённая клиентская ступень ИЛИ включён fallback;
 *  (2) уникальность позиций и каналов;
 *  (3) при fallback_enabled: fallback_offset < min(offset включённых ступеней);
 *  (4) при fallback_enabled: для каждой включённой ступени с gap —
 *      offset − gap > fallback_offset (порядок при максимальном сдвиге).
 */
export const cascadePutSchema = z
  .object({
    fallback_enabled: z.boolean(),
    fallback_offset_minutes: offsetMinutes,
    fallback_channel: deliverableChannel,
    steps: z.array(stepSchema).max(8, 'Слишком много ступеней'),
  })
  .superRefine((cfg, ctx) => {
    const positions = cfg.steps.map((s) => s.position);
    if (new Set(positions).size !== positions.length) {
      ctx.addIssue({ code: 'custom', message: 'Позиции ступеней должны быть уникальны', path: ['steps'] });
    }
    const channels = cfg.steps.map((s) => s.channel);
    if (new Set(channels).size !== channels.length) {
      ctx.addIssue({ code: 'custom', message: 'Канал может встречаться только в одной ступени', path: ['steps'] });
    }

    const enabled = cfg.steps.filter((s) => s.enabled);
    if (enabled.length === 0 && !cfg.fallback_enabled) {
      ctx.addIssue({
        code: 'custom',
        message: 'Включите хотя бы одну ступень или fallback мастеру',
        path: ['steps'],
      });
    }

    if (cfg.fallback_enabled && enabled.length > 0) {
      const minOffset = Math.min(...enabled.map((s) => s.offset_minutes));
      if (cfg.fallback_offset_minutes >= minOffset) {
        ctx.addIssue({
          code: 'custom',
          message: 'Fallback должен срабатывать позже клиентских ступеней (меньшее смещение до визита)',
          path: ['fallback_offset_minutes'],
        });
      }
      for (const step of enabled) {
        if (step.gap_minutes != null && step.offset_minutes - step.gap_minutes <= cfg.fallback_offset_minutes) {
          ctx.addIssue({
            code: 'custom',
            message: `Интервал эскалации ступени (позиция ${step.position}) нарушает порядок относительно fallback`,
            path: ['steps'],
          });
        }
      }
    }
  });
