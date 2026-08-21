/**
 * Standalone-очистка протухших auth-данных под системный крон.
 *
 * Альтернатива in-process планировщику (src/index.js) для мульти-инстанс
 * деплоя: пусть один cron-job чистит БД, а инстансы приложения — нет.
 * Вызывает purgeExpiredAuth(), печатает итог и завершает процесс.
 *
 * Запуск: `npm run purge:auth` (или `node scripts/purge-expired-auth.js`).
 */

import { purgeExpiredAuth } from '../src/auth/maintenance.js';
import { closePool } from '../src/db/pool.js';

/**
 * Точка входа: один прогон очистки, лог результата, корректное закрытие пула.
 * Код выхода 0 — успех, 1 — ошибка.
 *
 * @returns {Promise<void>}
 */
async function main() {
  try {
    const { sessions, tokens } = await purgeExpiredAuth();
    console.log(`Очистка auth завершена: удалено сессий=${sessions}, токенов=${tokens}`);
  } catch (err) {
    console.error('Ошибка очистки auth-данных:', err);
    await closePool();
    process.exit(1);
  }
  await closePool();
  process.exit(0);
}

void main();
