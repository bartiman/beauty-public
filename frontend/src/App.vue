<script setup>
import { onMounted, ref } from 'vue';
import LoginScreen from './views/auth/LoginScreen.vue';
import RegisterScreen from './views/auth/RegisterScreen.vue';
import ForgotPasswordScreen from './views/auth/ForgotPasswordScreen.vue';
import ResetPasswordScreen from './views/auth/ResetPasswordScreen.vue';
import VerifyEmailScreen from './views/auth/VerifyEmailScreen.vue';
import CabinetShell from './views/cabinet/CabinetShell.vue';
import AuthLayout from './views/auth/AuthLayout.vue';
import { useI18n } from 'vue-i18n';
import { useAuth } from './composables/useAuth.js';
import { setUnauthorizedHandler } from './api/client.js';

/**
 * Корень SPA и гейт авторизации поверх реального backend. Состояния:
 *  - loading  — проверяем cookie-сессию (GET /api/auth/me) до первого экрана;
 *  - login    — экран входа;
 *  - register — саморегистрация мастера;
 *  - forgot   — запрос ссылки на сброс пароля;
 *  - reset    — установка нового пароля по токену из URL;
 *  - verify   — подтверждение email по токену из URL;
 *  - cabinet  — оболочка кабинета мастера (доступна только при живой сессии).
 *
 * Если приложение открыто по ссылке из письма (?token=…), токен извлечён и
 * вычищен из URL ещё в main.js (stripTokenFromUrl). Назначение токена различается
 * по пути ссылки (initialTokenMode): `/reset` → сброс пароля, `/verify` →
 * подтверждение email — это разные backend-операции, путать их нельзя.
 */
const props = defineProps({
  /** Одноразовый токен из URL (сброс или верификация) либо null. */
  initialToken: { type: String, default: null },
  /** Назначение токена: 'reset' | 'verify' | null. */
  initialTokenMode: { type: String, default: null },
});

const { t } = useI18n();
const { setMaster, loadSession } = useAuth();

/** Стартовый экран: по токену из письма — reset/verify, иначе проверка сессии. */
const view = ref(
  props.initialToken ? (props.initialTokenMode === 'verify' ? 'verify' : 'reset') : 'loading',
);

/**
 * Завершает вход: сохраняет профиль мастера и открывает кабинет.
 *
 * @param {object} master Профиль мастера из ответа login/register.
 * @returns {void}
 */
function enterCabinet(master) {
  setMaster(master);
  view.value = 'cabinet';
}

/** Определяет экран по наличию живой сессии (кабинет либо вход). */
async function resolveSession() {
  try {
    const master = await loadSession();
    view.value = master ? 'cabinet' : 'login';
  } catch {
    // Сеть/сервер недоступны — показываем вход, не блокируем приложение.
    view.value = 'login';
  }
}

onMounted(() => {
  // Истёкшая сессия на любом защищённом запросе кабинета должна вернуть мастера
  // на экран входа, а не оставлять его наедине с ошибками. Перехват 401 живёт в
  // apiClient (он не знает про Vue-состояние), поэтому здесь регистрируем реакцию
  // на потерю авторизации: сбрасываем профиль и переключаем экран на вход.
  setUnauthorizedHandler(() => {
    setMaster(null);
    view.value = 'login';
  });

  // При старте по ссылке из письма проверку сессии пропускаем — её выполнит
  // соответствующий экран (reset завершится входом, verify — resolveSession).
  if (props.initialToken) return;
  resolveSession();
});
</script>

<template>
  <AuthLayout v-if="view === 'loading'">
    <section class="auth-solo">
      <div class="login-card">
        <p class="lead" role="status">{{ t('auth.loadingSession') }}</p>
      </div>
    </section>
  </AuthLayout>

  <LoginScreen
    v-else-if="view === 'login'"
    @login="enterCabinet"
    @forgot="view = 'forgot'"
    @register="view = 'register'"
  />
  <RegisterScreen
    v-else-if="view === 'register'"
    @registered="enterCabinet"
    @back="view = 'login'"
  />
  <ForgotPasswordScreen
    v-else-if="view === 'forgot'"
    @back="view = 'login'"
  />
  <ResetPasswordScreen
    v-else-if="view === 'reset'"
    :token="initialToken"
    @done="view = 'login'"
  />
  <VerifyEmailScreen
    v-else-if="view === 'verify'"
    :token="initialToken"
    @done="resolveSession"
  />
  <CabinetShell
    v-else
    @logout="view = 'login'"
  />
</template>

<style>
html,
body {
  margin: 0;
  padding: 0;
  overflow-x: hidden;
}
</style>
