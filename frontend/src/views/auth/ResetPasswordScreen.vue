<script setup>
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import AuthLayout from './AuthLayout.vue';
import BaseIcon from '../../components/icons/BaseIcon.vue';
import LogoMark from '../../components/cabinet/LogoMark.vue';
import { resetPassword } from '../../api/auth.js';
import { extractApiError } from '../../api/errors.js';

/**
 * Экран «Сброс пароля по токену»: открывается, когда в URL присутствует
 * одноразовый токен (?token=…). Токен извлекается и вычищается из адресной
 * строки в main.js (stripTokenFromUrl) ещё до монтирования — чтобы не утёк
 * через Referer/историю — и приходит сюда prop-ом `token`.
 *
 * Здесь только вёрстка и клиентская валидация совпадения паролей; фактическая
 * установка нового пароля с этим токеном — backend-задача.
 */
const props = defineProps({
  /** Одноразовый токен сброса из URL (в памяти, не в адресной строке). */
  token: { type: String, default: null },
});
const emit = defineEmits(['done']);
const { t } = useI18n();

const password = ref('');
const confirm = ref('');
const showPassword = ref(false);
const done = ref(false);
const error = ref('');
const submitting = ref(false);

/** Токен отсутствует/пуст — ссылка недействительна. */
const invalidToken = computed(() => !props.token);

/** Сохранить новый пароль: клиентская валидация, затем POST /password/reset. */
async function submit() {
  if (submitting.value) return;
  error.value = '';
  if (password.value.length < 8) {
    error.value = t('auth.reset.tooShort');
    return;
  }
  if (password.value !== confirm.value) {
    error.value = t('auth.reset.mismatch');
    return;
  }
  submitting.value = true;
  try {
    await resetPassword({ token: props.token, password: password.value });
    done.value = true;
  } catch (err) {
    error.value = extractApiError(err).message;
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <AuthLayout>
    <section class="auth-solo" aria-labelledby="reset-h">
      <div class="login-card">
        <LogoMark />

        <template v-if="invalidToken">
          <h1 id="reset-h">{{ t('auth.reset.invalidTitle') }}</h1>
          <p class="lead">{{ t('auth.reset.invalidNote') }}</p>
          <button type="button" class="btn btn-primary auth-full" @click="emit('done')">
            {{ t('auth.reset.toLogin') }}
          </button>
        </template>

        <template v-else-if="done">
          <h1 id="reset-h">{{ t('auth.reset.successTitle') }}</h1>
          <p class="lead">{{ t('auth.reset.successNote') }}</p>
          <button type="button" class="btn btn-primary auth-full" @click="emit('done')">
            <BaseIcon name="i-logout" />{{ t('auth.reset.toLogin') }}
          </button>
        </template>

        <template v-else>
          <h1 id="reset-h">{{ t('auth.reset.title') }}</h1>
          <p class="lead">{{ t('auth.reset.lead') }}</p>

          <form @submit.prevent="submit">
            <div class="field">
              <label for="reset-pass">{{ t('auth.reset.passLabel') }}</label>
              <div class="input-wrap">
                <BaseIcon name="i-lock" />
                <input
                  id="reset-pass"
                  v-model="password"
                  :type="showPassword ? 'text' : 'password'"
                  autocomplete="new-password"
                  :placeholder="t('auth.reset.passPlaceholder')"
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

            <div class="field">
              <label for="reset-confirm">{{ t('auth.reset.confirmLabel') }}</label>
              <div class="input-wrap">
                <BaseIcon name="i-lock" />
                <input
                  id="reset-confirm"
                  v-model="confirm"
                  :type="showPassword ? 'text' : 'password'"
                  autocomplete="new-password"
                  :placeholder="t('auth.reset.confirmPlaceholder')"
                  required
                />
              </div>
            </div>

            <p v-if="error" class="auth-error" role="alert">{{ error }}</p>

            <button type="submit" class="btn btn-primary auth-full" :disabled="submitting">
              <BaseIcon name="i-check" />{{ submitting ? t('auth.reset.submitting') : t('auth.reset.submit') }}
            </button>
          </form>
        </template>
      </div>
    </section>
  </AuthLayout>
</template>
