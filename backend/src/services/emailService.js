/**
 * Сервис отправки писем (nodemailer) с graceful degradation.
 *
 * Если SMTP не сконфигурирован или NODE_ENV=test — используется jsonTransport
 * (письма не уходят наружу, ошибок нет). Для тестов экспортируется outbox с
 * отправленными письмами, чтобы доставать raw-токен из ссылки. В production
 * outbox не накапливается, секреты в общие логи не пишутся.
 */

import nodemailer from 'nodemailer';
import { appBaseUrl } from '../auth/authEnv.js';

/**
 * Тестовый перехватчик отправленных писем: { to, subject, text, html, link }.
 * Наполняется только вне production.
 */
export const outbox = [];

const isProduction = process.env.NODE_ENV === 'production';
const isTest = process.env.NODE_ENV === 'test';
const smtpConfigured = Boolean(process.env.SMTP_HOST);

let transportInstance = null;

/**
 * Лениво создаёт транспорт nodemailer. При отсутствии SMTP или в тестах —
 * jsonTransport (безопасная заглушка).
 *
 * @returns {import('nodemailer').Transporter} Транспорт nodemailer.
 */
function transport() {
  if (transportInstance) return transportInstance;
  if (isTest || !smtpConfigured) {
    transportInstance = nodemailer.createTransport({ jsonTransport: true });
  } else {
    transportInstance = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number.parseInt(process.env.SMTP_PORT ?? '587', 10),
      secure: process.env.SMTP_SECURE === 'true',
      auth: process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
        : undefined,
    });
  }
  return transportInstance;
}

/** Адрес отправителя из ENV с безопасным дефолтом. */
const fromAddress =
  process.env.SMTP_FROM ?? process.env.SMTP_USER ?? 'Не забыл <no-reply@nezabyl.local>';

/**
 * Отправляет письмо best-effort: не бросает наружу, пишет в outbox вне прода.
 *
 * @param {object} mail Письмо.
 * @param {string} mail.to Получатель.
 * @param {string} mail.subject Тема.
 * @param {string} mail.text Текст.
 * @param {string} mail.html HTML.
 * @param {string} [mail.link] Ссылка (для тестов).
 * @returns {Promise<boolean>} true — отправка не упала.
 */
async function send({ to, subject, text, html, link }) {
  try {
    await transport().sendMail({ from: fromAddress, to, subject, text, html });
    if (!isProduction) {
      outbox.push({ to, subject, text, html, link });
    }
    return true;
  } catch (err) {
    // Не раскрываем содержимое письма/токены в логах.
    console.error('Не удалось отправить письмо:', err.message);
    return false;
  }
}

/**
 * Отправляет письмо со ссылкой для сброса пароля.
 *
 * @param {string} to Email получателя.
 * @param {string} link Ссылка вида APP_BASE_URL/reset?token=...
 * @returns {Promise<boolean>} Результат отправки (best-effort).
 */
export function sendPasswordResetEmail(to, link) {
  const subject = '«Не забыл»: восстановление пароля';
  const text =
    `Вы запросили восстановление пароля.\n\n` +
    `Чтобы задать новый пароль, перейдите по ссылке:\n${link}\n\n` +
    `Ссылка действует ограниченное время. Если вы не запрашивали сброс — просто проигнорируйте письмо.`;
  const html =
    `<p>Вы запросили восстановление пароля.</p>` +
    `<p>Чтобы задать новый пароль, перейдите по ссылке:</p>` +
    `<p><a href="${link}">${link}</a></p>` +
    `<p>Ссылка действует ограниченное время. Если вы не запрашивали сброс — просто проигнорируйте письмо.</p>`;
  return send({ to, subject, text, html, link });
}

/**
 * Отправляет письмо со ссылкой для подтверждения email.
 *
 * @param {string} to Email получателя.
 * @param {string} link Ссылка вида APP_BASE_URL/verify?token=...
 * @returns {Promise<boolean>} Результат отправки (best-effort).
 */
export function sendVerificationEmail(to, link) {
  const subject = '«Не забыл»: подтверждение email';
  const text =
    `Добро пожаловать в «Не забыл»!\n\n` +
    `Подтвердите ваш email, перейдя по ссылке:\n${link}\n\n` +
    `Если вы не регистрировались — просто проигнорируйте письмо.`;
  const html =
    `<p>Добро пожаловать в «Не забыл»!</p>` +
    `<p>Подтвердите ваш email, перейдя по ссылке:</p>` +
    `<p><a href="${link}">${link}</a></p>` +
    `<p>Если вы не регистрировались — просто проигнорируйте письмо.</p>`;
  return send({ to, subject, text, html, link });
}

export { appBaseUrl };
