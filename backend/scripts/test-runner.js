/**
 * Обёртка прогона тестов с изоляцией БД per-прогон.
 *
 * Проблема: все тест-файлы используют одну БД ne_zabyl_test, а beforeEach делает
 * truncateAll. При параллельном запуске `npm test` из разных процессов прогоны
 * стирают данные друг друга. Решение: на каждый прогон генерируем уникальное имя
 * БД, создаём её и накатываем миграции ОДИН раз здесь, в родителе, затем спавним
 * `node --test` с этим именем в env. Дети наследуют DATABASE_URL/TEST_DATABASE_URL
 * и флаг TEST_DB_READY=1 (чтобы не пересоздавать БД и не дублировать миграции).
 * По завершении (в т.ч. по сигналу) БД всегда дропается.
 */

import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { ensureTestDatabase, runMigrations, dropTestDatabase } from '../test/helpers/db.js';

// Номера POSIX-сигналов для расчёта кода выхода 128+N по соглашению shell.
const SIGNALS = { SIGINT: 2, SIGTERM: 15 };

// Уникальное имя БД на прогон. Префикс-буква + hex гарантируют соответствие
// регэкспу идентификатора ^[a-zA-Z_][a-zA-Z0-9_]*$.
const dbName = `ne_zabyl_test_${randomBytes(8).toString('hex')}`;

const base =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL ??
  'postgres://dev:dev@db:5432/ne_zabyl_test';

const parsed = new URL(base);
parsed.pathname = `/${dbName}`;
const uniqueUrl = parsed.toString();

process.env.DATABASE_URL = uniqueUrl;
process.env.TEST_DATABASE_URL = uniqueUrl;

let exitCode = 0;
let child = null;
let cleanupPromise = null;

/**
 * Идемпотентно дропает уникальную тестовую БД, не маскируя результат тестов.
 * Идемпотентность — через общий мемоизированный промис: первый вызов запускает
 * дроп, все последующие (в т.ч. конкурентные сигналы) ждут ОДИН и тот же дроп и
 * не выходят раньше его завершения. Ошибку дропа логируем в stderr, но не пробрасываем.
 *
 * @returns {Promise<boolean>} true — БД удалена; false — дроп упал.
 */
function cleanup() {
  if (cleanupPromise === null) {
    cleanupPromise = (async () => {
      try {
        await dropTestDatabase();
        return true;
      } catch (err) {
        process.stderr.write(`Не удалось удалить тестовую БД ${dbName}: ${err.stack ?? err}\n`);
        return false;
      }
    })();
  }
  return cleanupPromise;
}

/**
 * Обработчик сигналов завершения. Регистрируется ДО подготовки БД, чтобы сигнал,
 * пришедший во время ensureTestDatabase/runMigrations (когда дочернего процесса
 * ещё нет), не оставил эфемерную БД висящей: в этом случае дропаем БД сами и
 * выходим с кодом 128+N. Если ребёнок уже запущен — лишь пробрасываем сигнал ему,
 * а финальную зачистку сделает finally после его close.
 *
 * @param {string} signal Имя сигнала (SIGINT/SIGTERM).
 * @returns {Promise<void>}
 */
async function onSignal(signal) {
  if (child) {
    child.kill(signal);
    return;
  }
  await cleanup();
  process.exit(128 + (SIGNALS[signal] ?? 0));
}

process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);

// Создание БД и миграции — один раз в родителе. Если упало до спавна,
// БД могла успеть создаться, поэтому в любом случае пытаемся дропнуть.
try {
  await ensureTestDatabase();
  await runMigrations();
} catch (err) {
  process.stderr.write(`Подготовка тестовой БД провалилась: ${err.stack ?? err}\n`);
  await cleanup();
  process.exit(1);
}

try {
  child = spawn(
    process.execPath,
    ['--test', '--test-concurrency=1', '--import', './test/setup.js', 'test/**/*.test.js'],
    {
      stdio: 'inherit',
      env: {
        ...process.env,
        TEST_DATABASE_URL: uniqueUrl,
        DATABASE_URL: uniqueUrl,
        TEST_DB_READY: '1',
      },
    },
  );

  const { code, signal } = await new Promise((resolve) => {
    child.on('close', (code, signal) => resolve({ code, signal }));
  });

  // Ребёнок уже мёртв: обнуляем ссылку ДО возможного позднего сигнала, чтобы
  // тот ушёл в ветку onSignal без child (cleanup + exit 128+N), а не в child.kill,
  // где сигнал к завершённому процессу был бы молча проглочен.
  child = null;

  exitCode = code ?? (signal ? 128 + (SIGNALS[signal] ?? 0) : 1);
} finally {
  const dropped = await cleanup();
  // Утечка эфемерной БД при зелёных тестах должна делать прогон красным:
  // незачищенная БД — это инфраструктурный сбой, который нельзя проглатывать.
  if (exitCode === 0 && !dropped) {
    exitCode = 1;
  }
}

process.exit(exitCode);
