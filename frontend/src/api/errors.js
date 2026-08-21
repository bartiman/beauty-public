/**
 * Разбор ошибок API в единый вид для UI.
 *
 * Backend отвечает в формате `{ error: { code, message, details? } }` (см.
 * http/errors.js). Сетевые сбои/таймауты axios приходят без тела — для них
 * возвращаем код 'network' с человекочитаемым сообщением.
 */

/** Сообщение по умолчанию для неопознанных/сетевых ошибок. */
const FALLBACK_MESSAGE = 'Что-то пошло не так. Попробуйте ещё раз.';

/**
 * Приводит перехваченную ошибку axios к виду `{ code, message, details, status }`.
 *
 * @param {*} err Ошибка из catch (обычно AxiosError).
 * @returns {{code: string, message: string, details?: Array<object>, status: (number|null)}} Нормализованная ошибка.
 */
export function extractApiError(err) {
  const status = err?.response?.status ?? null;
  const apiError = err?.response?.data?.error;
  if (apiError && typeof apiError === 'object') {
    return {
      code: apiError.code ?? 'error',
      message: apiError.message ?? FALLBACK_MESSAGE,
      details: apiError.details,
      status,
    };
  }
  // Нет тела ошибки: сеть/таймаут/CORS или неожиданный ответ.
  const isTimeout = err?.code === 'ECONNABORTED';
  return {
    code: status ? 'http_error' : 'network',
    message: isTimeout
      ? 'Сервер не отвечает. Проверьте соединение и попробуйте снова.'
      : status
        ? FALLBACK_MESSAGE
        : 'Нет связи с сервером. Проверьте подключение к интернету.',
    status,
  };
}
