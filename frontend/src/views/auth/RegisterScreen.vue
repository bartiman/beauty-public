<script setup>
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import AuthLayout from './AuthLayout.vue';
import BaseIcon from '../../components/icons/BaseIcon.vue';
import LogoMark from '../../components/cabinet/LogoMark.vue';
import { register } from '../../api/auth.js';
import { extractApiError } from '../../api/errors.js';
import { TIMEZONES, DEFAULT_TIMEZONE } from '../../data/timezones.js';

/**
 * Экран саморегистрации мастера. Создаёт аккаунт через POST /api/auth/register
 * (имя, email, пароль, таймзона) — backend открывает cookie-сессию и заводит
 * дефолтную конфигурацию каскада. При успехе наверх уходит событие `registered`
 * с профилем мастера (App открывает кабинет). Поле таймзоны предзаполнено
 * пояском браузера, если он есть в справочнике, иначе — Москвой.
 */
const emit = defineEmits(['registered', 'back']);
const { t } = useI18n();

/** Предзаполнить таймзону поясом браузера, если он в справочнике. */
function detectTimezone() {
  try {
    const guess = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (TIMEZONES.some((tz) => tz.value === guess)) return guess;
  } catch {
    /* среда без Intl/timeZone — берём дефолт */
  }
  return DEFAULT_TIMEZONE;
}

const name = ref('');
const email = ref('');
const password = ref('');
const timezone = ref(detectTimezone());
const showPassword = ref(false);

const submitting = ref(false);
const error = ref('');

/** Зарегистрировать мастера и передать профиль наверх. */
async function submit() {
  if (submitting.value) return;
  error.value = '';
  if (password.value.length < 8) {
    error.value = t('auth.register.tooShort');
    return;
  }
  submitting.value = true;
  try {
    const master = await register({
      name: name.value.trim(),
      email: email.value.trim(),
      password: password.value,
      timezone: timezone.value,
    });
    emit('registered', master);
  } catch (err) {
    error.value = extractApiError(err).message;
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <AuthLayout>
    <section class="auth-solo" aria-labelledby="reg-h">
      <div class="login-card">
        <LogoMark />

        <h1 id="reg-h">{{ t('auth.register.title') }}</h1>
        <p class="lead">{{ t('auth.register.lead') }}</p>

        <form @submit.prevent="submit">
          <div class="field">
            <label for="reg-name">{{ t('auth.register.nameLabel') }}</label>
            <div class="input-wrap">
              <BaseIcon name="i-user" />
              <input
                id="reg-name"
                v-model="name"
                type="text"
                autocomplete="name"
                :placeholder="t('auth.register.namePlaceholder')"
                required
                maxlength="120"
              />
            </div>
          </div>

          <div class="field">
            <label for="reg-email">{{ t('auth.register.emailLabel') }}</label>
            <div class="input-wrap">
              <BaseIcon name="i-mail" />
              <input
                id="reg-email"
                v-model="email"
                type="email"
                autocomplete="email"
                :placeholder="t('auth.register.emailPlaceholder')"
                required
              />
            </div>
          </div>

          <div class="field">
            <label for="reg-pass">{{ t('auth.register.passLabel') }}</label>
            <div class="input-wrap">
              <BaseIcon name="i-lock" />
              <input
                id="reg-pass"
                v-model="password"
                :type="showPassword ? 'text' : 'password'"
                autocomplete="new-password"
                :placeholder="t('auth.register.passPlaceholder')"
                required
                minlength="8"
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

          <div class="field">
            <label for="reg-tz">{{ t('auth.register.tzLabel') }}</label>
            <div class="input-wrap">
              <BaseIcon name="i-clock" />
              <select id="reg-tz" v-model="timezone" class="tz-select">
                <option v-for="tz in TIMEZONES" :key="tz.value" :value="tz.value">{{ tz.label }}</option>
              </select>
            </div>
          </div>

          <p v-if="error" class="auth-error" role="alert">{{ error }}</p>

          <button type="submit" class="btn btn-primary auth-full" :disabled="submitting">
            <BaseIcon name="i-check" />{{ submitting ? t('auth.register.submitting') : t('auth.register.submit') }}
          </button>
        </form>

        <p class="login-foot">
          {{ t('auth.register.haveAccount') }}
          <button type="button" class="link link-btn" @click="emit('back')">
            {{ t('auth.register.toLogin') }}
          </button>
        </p>
      </div>
    </section>
  </AuthLayout>
</template>
