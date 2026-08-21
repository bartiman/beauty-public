<script setup>
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import BaseIcon from '../../components/icons/BaseIcon.vue';
import { useAuth } from '../../composables/useAuth.js';
import { updateSettings } from '../../api/auth.js';
import { extractApiError } from '../../api/errors.js';
import { TIMEZONES } from '../../data/timezones.js';

/**
 * Модальное окно настроек профиля мастера: имя и таймзона. Сохранение через
 * PATCH /api/auth/settings обновляет общий профиль в состоянии авторизации
 * (от него зависит, в какой таймзоне backend трактует настенное время слотов).
 * Если текущая таймзона мастера отсутствует в справочнике, она добавляется в
 * начало списка, чтобы выбор не «прыгал».
 */
const emit = defineEmits(['close']);
const { t } = useI18n();
const { state, setMaster } = useAuth();

const name = ref(state.master?.name ?? '');
const currentTz = state.master?.timezone ?? '';
const tzOptions = TIMEZONES.some((tz) => tz.value === currentTz)
  ? TIMEZONES
  : [{ value: currentTz, label: currentTz }, ...TIMEZONES];
const timezone = ref(currentTz);

const submitting = ref(false);
const error = ref('');
const savedFlash = ref(false);

/** Сохранить профиль: PATCH настроек и обновление состояния авторизации. */
async function save() {
  if (submitting.value) return;
  error.value = '';
  const trimmed = name.value.trim();
  if (trimmed.length === 0) {
    error.value = t('cabinet.settings.nameRequired');
    return;
  }
  submitting.value = true;
  try {
    const master = await updateSettings({ name: trimmed, timezone: timezone.value });
    setMaster(master);
    savedFlash.value = true;
    setTimeout(() => emit('close'), 600);
  } catch (err) {
    error.value = extractApiError(err).message;
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="nz-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="settings-h" @click.self="emit('close')">
    <div class="nz-modal">
      <div class="nz-modal-head">
        <h2 id="settings-h"><BaseIcon name="i-user" />{{ t('cabinet.settings.title') }}</h2>
        <button type="button" class="nz-modal-close" :aria-label="t('cabinet.settings.close')" @click="emit('close')">
          <BaseIcon name="i-x" />
        </button>
      </div>

      <form @submit.prevent="save">
        <div class="field">
          <label for="set-name">{{ t('cabinet.settings.nameLabel') }}</label>
          <div class="input-wrap">
            <BaseIcon name="i-user" />
            <input id="set-name" v-model="name" type="text" maxlength="120" required />
          </div>
        </div>

        <div class="field">
          <label for="set-tz">{{ t('cabinet.settings.tzLabel') }}</label>
          <div class="input-wrap">
            <BaseIcon name="i-clock" />
            <select id="set-tz" v-model="timezone" class="tz-select">
              <option v-for="tz in tzOptions" :key="tz.value" :value="tz.value">{{ tz.label }}</option>
            </select>
          </div>
          <p class="nz-modal-hint">{{ t('cabinet.settings.tzHint') }}</p>
        </div>

        <p v-if="error" class="auth-error" role="alert">{{ error }}</p>
        <p v-else-if="savedFlash" class="nz-modal-ok" role="status">{{ t('cabinet.settings.saved') }}</p>

        <div class="nz-modal-actions">
          <button type="button" class="btn btn-ghost" @click="emit('close')">{{ t('cabinet.settings.cancel') }}</button>
          <button type="submit" class="btn btn-primary" :disabled="submitting">
            <BaseIcon name="i-check" />{{ submitting ? t('cabinet.settings.saving') : t('cabinet.settings.save') }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>
