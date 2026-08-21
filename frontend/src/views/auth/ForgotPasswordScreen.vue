<script setup>
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import AuthLayout from './AuthLayout.vue';
import BaseIcon from '../../components/icons/BaseIcon.vue';
import LogoMark from '../../components/cabinet/LogoMark.vue';
import { forgotPassword } from '../../api/auth.js';
import { extractApiError } from '../../api/errors.js';

/**
 * Экран «Восстановление пароля»: мастер вводит email, backend (anti-enumeration)
 * всегда отвечает одинаково и, если адрес зарегистрирован, шлёт письмо с
 * одноразовым токеном. Ссылка из письма открывает экран сброса пароля
 * (ResetPasswordScreen) с токеном в URL. Подтверждение показывается независимо
 * от существования адреса — существование email не раскрываем.
 */
const emit = defineEmits(['back']);
const { t } = useI18n();

const email = ref('');
const sent = ref(false);
const submitting = ref(false);
const error = ref('');

/** Запросить сброс через API; при успехе показать нейтральное подтверждение. */
async function submit() {
  if (submitting.value) return;
  error.value = '';
  submitting.value = true;
  try {
    await forgotPassword(email.value.trim());
    sent.value = true;
  } catch (err) {
    error.value = extractApiError(err).message;
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <AuthLayout>
    <section class="auth-solo" aria-labelledby="forgot-h">
      <div class="login-card">
        <LogoMark />

        <template v-if="!sent">
          <h1 id="forgot-h">{{ t('auth.forgot.title') }}</h1>
          <p class="lead">{{ t('auth.forgot.lead') }}</p>

          <form @submit.prevent="submit">
            <div class="field">
              <label for="forgot-email">{{ t('auth.forgot.emailLabel') }}</label>
              <div class="input-wrap">
                <BaseIcon name="i-mail" />
                <input
                  id="forgot-email"
                  v-model="email"
                  type="email"
                  autocomplete="email"
                  :placeholder="t('auth.forgot.emailPlaceholder')"
                  required
                />
              </div>
            </div>

            <p v-if="error" class="auth-error" role="alert">{{ error }}</p>

            <button type="submit" class="btn btn-primary auth-full" :disabled="submitting">
              <BaseIcon name="i-send" />{{ submitting ? t('auth.forgot.submitting') : t('auth.forgot.submit') }}
            </button>
          </form>
        </template>

        <template v-else>
          <h1 id="forgot-h">{{ t('auth.forgot.sentTitle') }}</h1>
          <p class="lead">{{ t('auth.forgot.sentNote', { email }) }}</p>
        </template>

        <p class="login-foot">
          <button type="button" class="link link-btn" @click="emit('back')">
            <BaseIcon name="i-back" />{{ t('auth.forgot.back') }}
          </button>
        </p>
      </div>
    </section>
  </AuthLayout>
</template>
