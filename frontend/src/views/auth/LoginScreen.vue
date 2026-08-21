<script setup>
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import AuthLayout from './AuthLayout.vue';
import BaseIcon from '../../components/icons/BaseIcon.vue';
import LogoMark from '../../components/cabinet/LogoMark.vue';
import { login } from '../../api/auth.js';
import { extractApiError } from '../../api/errors.js';

/**
 * Экран входа мастера (concept-2 #scr-login): арт-панель слева, форма входа
 * справа. Сабмит вызывает POST /api/auth/login; при успехе наверх уходит
 * событие `login` с профилем мастера, при ошибке показывается сообщение.
 * Ссылка «Забыли пароль?» — событие `forgot`, «Создать кабинет» — `register`.
 */
const emit = defineEmits(['login', 'forgot', 'register']);
const { t } = useI18n();

const email = ref('');
const password = ref('');
const remember = ref(true);
const showPassword = ref(false);

const submitting = ref(false);
const error = ref('');

/** Преимущества сервиса для арт-панели (иконка + ключ подписи). */
const ARTS = [
  { icon: 'i-cal', key: 'auth.login.art1' },
  { icon: 'i-bell', key: 'auth.login.art2' },
  { icon: 'i-trend', key: 'auth.login.art3' },
];

/** Выполнить вход: вызвать API и передать профиль мастера наверх. */
async function submit() {
  if (submitting.value) return;
  error.value = '';
  submitting.value = true;
  try {
    const master = await login({ email: email.value, password: password.value });
    emit('login', master);
  } catch (err) {
    error.value = extractApiError(err).message;
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <AuthLayout>
    <section class="login-wrap" aria-labelledby="login-h">
      <div class="login-art" aria-hidden="true">
        <span class="a-blob ab1" /><span class="a-blob ab2" />
        <LogoMark white />
        <p class="art-quote">{{ t('auth.login.quote') }}</p>
        <div class="art-list">
          <div v-for="a in ARTS" :key="a.icon" class="it">
            <span><BaseIcon :name="a.icon" /></span>{{ t(a.key) }}
          </div>
        </div>
      </div>

      <div class="login-form-side">
        <form class="login-card" @submit.prevent="submit">
          <LogoMark />

          <h1 id="login-h">{{ t('auth.login.title') }}</h1>
          <p class="lead">{{ t('auth.login.lead') }}</p>

          <div class="field">
            <label for="login-email">{{ t('auth.login.emailLabel') }}</label>
            <div class="input-wrap">
              <BaseIcon name="i-mail" />
              <input
                id="login-email"
                v-model="email"
                type="email"
                autocomplete="email"
                :placeholder="t('auth.login.emailPlaceholder')"
                required
              />
            </div>
          </div>

          <div class="field">
            <label for="login-pass">{{ t('auth.login.passLabel') }}</label>
            <div class="input-wrap">
              <BaseIcon name="i-lock" />
              <input
                id="login-pass"
                v-model="password"
                :type="showPassword ? 'text' : 'password'"
                autocomplete="current-password"
                :placeholder="t('auth.login.passPlaceholder')"
                required
              />
              <button
                type="button"
                class="pw-toggle"
                :aria-label="showPassword ? t('auth.login.hidePass') : t('auth.login.showPass')"
                :aria-pressed="showPassword"
                @click="showPassword = !showPassword"
              >
                <BaseIcon :name="showPassword ? 'i-eye-off' : 'i-eye'" />
              </button>
            </div>
          </div>

          <div class="row-between">
            <label class="check">
              <input v-model="remember" type="checkbox" />
              <span class="box"><BaseIcon name="i-check" /></span>
              {{ t('auth.login.remember') }}
            </label>
            <button type="button" class="link link-btn" @click="emit('forgot')">
              {{ t('auth.login.forgot') }}
            </button>
          </div>

          <p v-if="error" class="auth-error" role="alert">{{ error }}</p>

          <button type="submit" class="btn btn-primary" :disabled="submitting">
            <BaseIcon name="i-logout" />{{ submitting ? t('auth.login.submitting') : t('auth.login.submit') }}
          </button>

          <p class="login-foot">
            {{ t('auth.login.noAccount') }}
            <button type="button" class="link link-btn" @click="emit('register')">
              {{ t('auth.login.toRegister') }}
            </button>
          </p>
        </form>
      </div>
    </section>
  </AuthLayout>
</template>
