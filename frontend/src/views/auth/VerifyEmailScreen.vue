<script setup>
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import AuthLayout from './AuthLayout.vue';
import BaseIcon from '../../components/icons/BaseIcon.vue';
import LogoMark from '../../components/cabinet/LogoMark.vue';
import { verifyEmail } from '../../api/auth.js';

/**
 * Экран подтверждения email по токену из письма (ссылка `/verify?token=…`).
 * Токен извлечён и вычищен из URL ещё в main.js (stripTokenFromUrl) и приходит
 * prop-ом. На монтировании вызывается POST /api/auth/email/verify; показывается
 * статус (проверка/успех/ошибка). Кнопка «Продолжить» уводит дальше — App сам
 * решит, куда (кабинет при живой сессии или вход).
 */
const props = defineProps({
  /** Одноразовый токен подтверждения email (в памяти, не в адресной строке). */
  token: { type: String, default: null },
});
const emit = defineEmits(['done']);
const { t } = useI18n();

/** Статус: verifying — идёт проверка; success — подтверждено; error — неудача. */
const status = ref('verifying');

onMounted(async () => {
  if (!props.token) {
    status.value = 'error';
    return;
  }
  try {
    await verifyEmail(props.token);
    status.value = 'success';
  } catch {
    // Токен недействителен/просрочен/уже использован — backend вернул 400.
    status.value = 'error';
  }
});
</script>

<template>
  <AuthLayout>
    <section class="auth-solo" aria-labelledby="verify-h">
      <div class="login-card">
        <LogoMark />

        <template v-if="status === 'verifying'">
          <h1 id="verify-h">{{ t('auth.verify.checkingTitle') }}</h1>
          <p class="lead" role="status">{{ t('auth.verify.checkingNote') }}</p>
        </template>

        <template v-else-if="status === 'success'">
          <h1 id="verify-h">{{ t('auth.verify.successTitle') }}</h1>
          <p class="lead">{{ t('auth.verify.successNote') }}</p>
          <button type="button" class="btn btn-primary auth-full" @click="emit('done')">
            <BaseIcon name="i-check" />{{ t('auth.verify.continue') }}
          </button>
        </template>

        <template v-else>
          <h1 id="verify-h">{{ t('auth.verify.errorTitle') }}</h1>
          <p class="lead">{{ t('auth.verify.errorNote') }}</p>
          <button type="button" class="btn btn-primary auth-full" @click="emit('done')">
            {{ t('auth.verify.continue') }}
          </button>
        </template>
      </div>
    </section>
  </AuthLayout>
</template>
