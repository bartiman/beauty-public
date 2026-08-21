/**
 * Middleware аутентификации: пускает дальше только при живой сессии.
 */

import { masterFromRequest } from '../auth/sessions.js';
import { sendError } from '../http/errors.js';

/**
 * Проверяет сессию из cookie. При успехе кладёт мастера в req.master и
 * передаёт управление дальше, иначе отвечает 401 unauthorized.
 *
 * @param {import('express').Request} req Запрос Express.
 * @param {import('express').Response} res Ответ Express.
 * @param {import('express').NextFunction} next Следующий обработчик.
 * @returns {Promise<void>}
 */
export async function requireAuth(req, res, next) {
  try {
    const master = await masterFromRequest(req);
    if (!master) {
      sendError(res, 401, 'unauthorized', 'Требуется авторизация');
      return;
    }
    req.master = master;
    next();
  } catch (err) {
    next(err);
  }
}
