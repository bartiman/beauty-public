/**
 * Извлекает одноразовый токен (reset/verify) из query-строки и сразу удаляет
 * его из адресной строки через history.replaceState.
 *
 * Зачем: токен в URL утекает через заголовок Referer и историю браузера.
 * Страница reset/verify должна вызвать эту функцию на mount, забрать токен в
 * память и очистить URL до выполнения любых исходящих запросов/переходов.
 *
 * Функция чистая и не зависит от Vue/глобального window — работает с любым
 * переданным объектом-окном (удобно для тестирования).
 *
 * Назначение токена (reset/verify) различается по пути ссылки из письма:
 * backend шлёт `/reset?token=…` для сброса пароля и `/verify?token=…` для
 * подтверждения email. Эти токены не взаимозаменяемы (разные purpose на
 * backend), поэтому путь определяет, какой flow открыть.
 *
 * @param {{location: {pathname: string, search: string}, history: {replaceState: Function}}} win
 *   Объект-окно (обычно глобальный window).
 * @returns {{token: (string|null), mode: ('reset'|'verify'|null)}} Сырой токен и
 *   его назначение (mode=null, если токена нет).
 */
export function stripTokenFromUrl(win) {
  const params = new URLSearchParams(win.location.search);
  const token = params.get('token');
  if (token === null) return { token: null, mode: null };

  params.delete('token');
  const rest = params.toString();
  const cleanUrl = rest ? `${win.location.pathname}?${rest}` : win.location.pathname;
  win.history.replaceState({}, '', cleanUrl);
  // Путь /verify → подтверждение email; всё остальное (в т.ч. /reset) — сброс.
  const mode = win.location.pathname.includes('/verify') ? 'verify' : 'reset';
  return { token, mode };
}
