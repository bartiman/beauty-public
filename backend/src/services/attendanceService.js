/**
 * Сервис авто-вывода attendance из подтверждения клиента (C3, ARCHITECTURE §10).
 *
 * Безопасный дефолт §10: слот, чей визит уже прошёл (ends_at <= now) и который
 * клиент подтвердил (status = confirmed), без ручного исхода мастера —
 * автоматически помечается completed («пришёл»). no_show остаётся ИСКЛЮЧИТЕЛЬНО
 * ручным исходом; scheduled (клиент не подтвердил), а также отменённые и будущие
 * слоты не трогаются. Это и есть «attendance автоматически из подтверждения»:
 * переиспользуем существующий механизм подтверждения (recordClientResponse уже
 * поднимает scheduled→confirmed), не дублируя его.
 *
 * Запускается по крону (src/cascade/queue.js, очередь attendance.tick). Вся
 * дисциплина корректности — в модели (slotModel.deriveConfirmedToCompleted):
 * атомарный CAS confirmed→completed под FOR UPDATE SKIP LOCKED, поэтому
 * параллельные тики и ручной исход мастера не конфликтуют и не перезатираются.
 */

import { config } from '../config/env.js';
import { withTransaction } from '../db/pool.js';
import * as slotModel from '../models/slot.js';

/**
 * Выполняет fn в переданной транзакции (opts.db) либо в собственной.
 *
 * @param {{db?: import('pg').ClientBase}} opts Опции (необязательный клиент).
 * @param {(db: import('pg').ClientBase) => Promise<*>} fn Тело операции.
 * @returns {Promise<*>} Результат fn.
 */
function withDb(opts, fn) {
  if (opts && opts.db) return fn(opts.db);
  return withTransaction(fn);
}

/**
 * Один проход авто-вывода attendance: переводит созревшие confirmed-слоты в
 * completed (C3, §10). Оборачивает модель в транзакцию (или использует
 * переданный клиент). Идемпотентен: повторный вызов не найдёт уже переведённых.
 *
 * Grace-окно (§10): авто-вывод трогает только слоты, чей визит закончился раньше
 * (now - graceHours) — мастеру остаётся время на ручной исход (no_show). Cutoff
 * считается здесь и передаётся в модель как граница времени; крон берёт grace из
 * конфига (дефолт параметра).
 *
 * @param {object} [params] Параметры прохода.
 * @param {Date} [params.now] Текущий момент (UTC); отсчёт grace-окна от него.
 * @param {number} [params.limit] Размер батча (верхняя граница переходов).
 * @param {number} [params.graceHours] Grace-окно в часах; по умолчанию из конфига.
 * @param {{db?: import('pg').ClientBase}} [opts] Опции (клиент транзакции).
 * @returns {Promise<{derived: number, ids: Array<string>}>} Число и id переведённых слотов.
 */
export async function deriveAttendance(
  { now = new Date(), limit = 500, graceHours = config.attendance.autoCompleteGraceHours } = {},
  opts = {},
) {
  const cutoff = new Date(now.getTime() - graceHours * 60 * 60 * 1000);
  const rows = await withDb(opts, (db) => slotModel.deriveConfirmedToCompleted(db, cutoff, limit));
  return { derived: rows.length, ids: rows.map((r) => r.id) };
}
