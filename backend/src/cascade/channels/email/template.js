/**
 * Рендер писем email-канала (RU, светлая тема бренда «Не забыл»).
 *
 * Тело письма (минимизированное по ПД — услуга+время) приходит готовым из
 * messages.js; шаблон лишь оформляет его в text/html и добавляет две ссылки-
 * кнопки Подтвердить/Отменить для клиентского напоминания. Вся динамика в HTML
 * экранируется (escapeHtml) — защита от инъекции в разметку письма.
 */

const BRAND = 'Не забыл';

/**
 * Экранирует спецсимволы HTML в динамическом тексте.
 *
 * @param {string} value Исходная строка.
 * @returns {string} Экранированная строка, безопасная для вставки в HTML.
 */
export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Оборачивает содержимое письма в минимальную светлую вёрстку бренда.
 *
 * @param {string} innerHtml Готовый (уже экранированный) HTML тела письма.
 * @returns {string} Полный HTML-документ письма.
 */
function wrap(innerHtml) {
  return (
    `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"></head>` +
    `<body style="margin:0;padding:24px;background:#f5f6f8;` +
    `font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a;">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:520px;` +
    `margin:0 auto;background:#ffffff;border-radius:12px;border:1px solid #e6e8eb;">` +
    `<tr><td style="padding:24px 28px;">` +
    `<div style="font-size:18px;font-weight:600;color:#2563eb;margin-bottom:16px;">${BRAND}</div>` +
    `${innerHtml}` +
    `</td></tr></table>` +
    `</body></html>`
  );
}

/**
 * Рендерит кнопку-ссылку в светлой теме.
 *
 * @param {string} url URL действия (уже валидный).
 * @param {string} label Подпись кнопки.
 * @param {string} background Цвет фона кнопки.
 * @returns {string} HTML кнопки-ссылки.
 */
function button(url, label, background) {
  return (
    `<a href="${escapeHtml(url)}" ` +
    `style="display:inline-block;padding:12px 22px;margin:0 8px 8px 0;border-radius:8px;` +
    `background:${background};color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;">` +
    `${escapeHtml(label)}</a>`
  );
}

/**
 * Рендерит клиентское напоминание с двумя ссылками Подтвердить/Отменить.
 *
 * @param {object} params Параметры.
 * @param {string} params.subject Тема письма.
 * @param {string} params.body Готовый текст тела (из messages.js).
 * @param {{confirm: string, cancel: string}} params.links URL действий.
 * @returns {{subject: string, text: string, html: string}} Рендер письма.
 */
export function renderClientReminder({ subject, body, links }) {
  const text =
    `${body}\n\n` +
    `Подтвердить: ${links.confirm}\n` +
    `Отменить: ${links.cancel}\n`;

  const html = wrap(
    `<p style="font-size:15px;line-height:1.5;margin:0 0 20px;">${escapeHtml(body)}</p>` +
    `<div>${button(links.confirm, 'Подтвердить', '#16a34a')}${button(links.cancel, 'Отменить', '#dc2626')}</div>` +
    `<p style="font-size:12px;color:#8a8f98;margin:20px 0 0;">` +
    `Если кнопки не работают, скопируйте ссылку в браузер.</p>`,
  );

  return { subject, text, html };
}

/**
 * Рендерит информационное письмо мастеру (fallback) без ссылок.
 *
 * @param {object} params Параметры.
 * @param {string} params.subject Тема письма.
 * @param {string} params.body Готовый текст тела (из messages.js).
 * @returns {{subject: string, text: string, html: string}} Рендер письма.
 */
export function renderMasterFallback({ subject, body }) {
  const text = `${body}\n`;
  const html = wrap(`<p style="font-size:15px;line-height:1.5;margin:0;">${escapeHtml(body)}</p>`);
  return { subject, text, html };
}
