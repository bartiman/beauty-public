import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';

/**
 * Конфигурация Vite. Dev-сервер слушает 0.0.0.0, порт берётся из ENV
 * FRONTEND_PORT (по умолчанию 8001), чтобы фронт был доступен извне среды.
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const port = Number.parseInt(env.FRONTEND_PORT ?? '8001', 10);

  return {
    plugins: [vue()],
    server: {
      host: '0.0.0.0',
      port,
    },
    preview: {
      host: '0.0.0.0',
      port,
    },
  };
});
