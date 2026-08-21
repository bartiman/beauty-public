/**
 * Очередь и крон каскада на pg-boss (PostgreSQL, без Redis — §2, §3, §8.1).
 *
 * Назначение: надёжно и по расписанию запускать тик каскада. Крон-задача
 * cascade.tick ставится раз в минуту (singletonKey не даёт накапливать тики при
 * задержках/нескольких инстансах). Воркер тика выполняет cascadeService.runTick,
 * вся дисциплина отправки (захват, идемпотентность, ретраи, лог) — в движке и в
 * БД (§8.4). Реальная отправка по ступеням делается внутри тика; выделенная
 * очередь cascade.dispatch с native-ретраями pg-boss — задел масштабирования
 * (объём v1 низкий, надёжность обеспечена БД-захватом и счётчиком попыток).
 *
 * pg-boss подгружается динамически и стартует только в продакшн-обвязке
 * (src/index.js) — тесты движок не используют очередь, работают с runTick напрямую.
 *
 * Помимо тика каскада регистрируется отдельная очередь attendance.tick — крон
 * авто-вывода attendance (C3, §10): прошедшие подтверждённые слоты переводятся в
 * completed. Переиспользуем тот же cron, что и каскад, но с собственным
 * singletonKey, чтобы очереди не мешали друг другу.
 */

import { config } from '../config/env.js';
import { runTick } from '../services/cascadeService.js';
import { deriveAttendance } from '../services/attendanceService.js';

const TICK_QUEUE = 'cascade.tick';
const TICK_SINGLETON_KEY = 'cascade-tick';
const ATTENDANCE_QUEUE = 'attendance.tick';
const ATTENDANCE_SINGLETON_KEY = 'attendance-tick';

let boss = null;

/**
 * Запускает pg-boss, создаёт очередь тика, регистрирует воркер и расписание.
 * Идемпотентно по эффектам: createQueue/schedule обновляют существующее.
 *
 * @returns {Promise<object>} Экземпляр pg-boss.
 */
export async function startCascadeQueue() {
  const { PgBoss } = await import('pg-boss');
  boss = new PgBoss({ connectionString: config.databaseUrl, schema: 'pgboss' });
  boss.on('error', (err) => console.error('pg-boss ошибка:', err));
  await boss.start();
  await boss.createQueue(TICK_QUEUE);

  // Воркер тика: один проход каскада. Ошибки внутри ступеней не валят тик
  // (обрабатываются в runTick); ошибка тика приведёт к ретраю на следующем cron.
  await boss.work(TICK_QUEUE, async () => {
    await runTick({});
  });

  // Расписание тика; singletonKey исключает накопление тиков (анти-pileup).
  await boss.schedule(TICK_QUEUE, config.cascade.tickCron, null, {
    singletonKey: TICK_SINGLETON_KEY,
  });

  // Очередь авто-вывода attendance (C3, §10). Воркер заворачивает проход в
  // try/catch: сбой авто-вывода не должен ронять тик и копиться в очереди.
  await boss.createQueue(ATTENDANCE_QUEUE);
  await boss.work(ATTENDANCE_QUEUE, async () => {
    try {
      await deriveAttendance({});
    } catch (err) {
      console.error('attendance tick ошибка:', err);
    }
  });
  await boss.schedule(ATTENDANCE_QUEUE, config.cascade.tickCron, null, {
    singletonKey: ATTENDANCE_SINGLETON_KEY,
  });

  return boss;
}

/**
 * Останавливает pg-boss (graceful): дожидается активных задач и закрывает пул.
 *
 * @returns {Promise<void>}
 */
export async function stopCascadeQueue() {
  if (!boss) return;
  await boss.stop({ graceful: true });
  boss = null;
}
