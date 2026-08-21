import { createApp } from 'vue';
import App from './App.vue';
import { i18n } from './i18n.js';
import { stripTokenFromUrl } from './auth/stripTokenFromUrl.js';
import './styles/cabinet.css';

// Извлекаем одноразовый токен сброса/верификации из URL и сразу вычищаем его из
// адресной строки — до монтирования приложения и любых исходящих запросов, чтобы
// токен не утёк через заголовок Referer и историю браузера. Назначение токена
// (reset/verify) определяется путём ссылки и передаётся в корень prop-ами: при
// наличии токена App стартует с соответствующего экрана.
const { token: initialToken, mode: initialTokenMode } = stripTokenFromUrl(window);

// Точка входа SPA: создаём приложение и подключаем i18n (ru по умолчанию).
createApp(App, { initialToken, initialTokenMode }).use(i18n).mount('#app');
