/**
 * Единый формат ошибок API: `{ error: { code, message, details? } }`.
 * Сообщения — на русском (см. §6 architecture.md).
 */

/**
 * Отправляет JSON-ошибку в едином формате.
 *
 * @param {import('express').Response} res Ответ Express.
 * @param {number} status HTTP-статус.
 * @param {string} code Машиночитаемый код ошибки.
 * @param {string} message Человекочитаемое сообщение (рус.).
 * @param {*} [details] Необязательные детали (например, ошибки валидации).
 * @returns {import('express').Response} Тот же res для цепочки.
 */
export function sendError(res, status, code, message, details) {
  const error = { code, message };
  if (details !== undefined) {
    error.details = details;
  }
  return res.status(status).json({ error });
}
