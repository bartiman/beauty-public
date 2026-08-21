/**
 * Обслуживание auth-данных: очистка протухших серверных сессий и
 * одноразовых токенов.
 *
 * Назначение — ограничить рост таблиц core.session/core.auth_token и
 * соблюсти 152-ФЗ (минимизация хранения ПДн). Поля ip/user_agent в
 * core.session СОХРАНЯЕМ намеренно — они заложены архитектурой §5.1 для
 * аудита безопасности и сценария «выход со всех устройств». Но теперь их
 * хранение ОГРАНИЧЕНО сроком жизни сессии: истёкшие записи удаляются этой
 * очисткой, а logout и сброс пароля гасят сессии раньше. Бессрочного
 * хранения больше нет — это и закрывает находку [3].
 */

import { query } from '../db/pool.js';

/**
 * Удаляет истёкшие сессии и протухшие/использованные токены.
 *
 * Идемпотентна: повторный вызов на уже очищенных данных удаляет 0 записей.
 *
 * @returns {Promise<{sessions: number, tokens: number}>} Счётчики удалённых строк.
 */
export async function purgeExpiredAuth() {
  const sessions = await query('DELETE FROM core.session WHERE expires_at < now()');

  // Два раздельных DELETE вместо одного с OR: каждый бьёт по своему индексу
  // (auth_token(expires_at) и partial auth_token(used_at) WHERE used_at IS NOT NULL),
  // тогда как OR заставил бы планировщик идти seq scan'ом. Условия не
  // пересекаются по строкам: первый удаляет истёкшие, поэтому истёкший И
  // использованный токен посчитается ровно один раз — суммарный счётчик
  // совпадает с прежним вариантом.
  const expiredTokens = await query('DELETE FROM core.auth_token WHERE expires_at < now()');
  const usedTokens = await query('DELETE FROM core.auth_token WHERE used_at IS NOT NULL');

  return {
    sessions: sessions.rowCount,
    tokens: expiredTokens.rowCount + usedTokens.rowCount,
  };
}
