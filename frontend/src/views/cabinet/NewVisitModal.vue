<script setup>
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import BaseIcon from '../../components/icons/BaseIcon.vue';
import { fetchClients, createClient } from '../../api/clients.js';
import { createSlot } from '../../api/slots.js';
import { fetchProcedures } from '../../api/procedures.js';
import { extractApiError } from '../../api/errors.js';

/**
 * Модальное окно создания визита. Мастер выбирает клиента из списка (или заводит
 * нового тут же), задаёт дату/время в своей таймзоне и длительность, после чего
 * создаётся слот через POST /api/slots. Конфликт времени (409 slot_overlap)
 * показывается понятным сообщением. Дата/время предзаполняются из кликнутой
 * ячейки календаря, если она передана.
 */
const props = defineProps({
  /** Предзаполненная дата визита 'YYYY-MM-DD' (из ячейки календаря) или ''. */
  initialDate: { type: String, default: '' },
  /** Предзаполненное время визита 'HH:MM' (из ячейки календаря) или ''. */
  initialTime: { type: String, default: '' },
});
const emit = defineEmits(['close', 'created']);
const { t } = useI18n();

/** Пресеты длительности визита (минуты). */
const DURATIONS = [30, 45, 60, 90, 120, 180];

const clients = ref([]);
const clientsLoading = ref(true);
const clientsError = ref(false);

/* Процедуры мастера для выбора услуги визита. */
const procedures = ref([]);
/** Выбранная процедура ('' — визит без привязки к услуге, только длительность). */
const selectedProcedureId = ref('');

/** Режим клиента: 'existing' (выбор из списка) | 'new' (создать нового). */
const clientMode = ref('existing');
const selectedClientId = ref('');

/* Поля нового клиента. */
const newName = ref('');
const newPhone = ref('');
const newTelegram = ref('');

/* Поля визита. */
const date = ref(props.initialDate);
const time = ref(props.initialTime || '10:00');
const duration = ref(60);

const submitting = ref(false);
const error = ref('');

/**
 * Опции длительности: пресеты плюс текущее значение, если оно вне пресетов
 * (например, подставленное из процедуры или заданное вручную) — чтобы выбранная
 * длительность всегда отображалась и оставалась переопределяемой.
 */
const durationOptions = computed(() => {
  const set = new Set(DURATIONS);
  if (duration.value) set.add(duration.value);
  return [...set].sort((a, b) => a - b);
});

/** Подставляет длительность выбранной процедуры (мастер может переопределить). */
function applyProcedureDuration() {
  const proc = procedures.value.find((p) => p.id === selectedProcedureId.value);
  if (proc) duration.value = proc.duration_minutes;
}

onMounted(async () => {
  // Процедуры грузим параллельно и независимо: их отсутствие/сбой не должны
  // мешать создать визит по одной длительности (выбор услуги — необязателен).
  fetchProcedures()
    .then((rows) => {
      procedures.value = rows;
    })
    .catch(() => {
      procedures.value = [];
    });

  try {
    const fetched = await fetchClients();
    // Мерж, а не перезапись: если пользователь успел создать клиента, пока шёл
    // этот GET, уже добавленный локально клиент не должен потеряться, а выбор —
    // сброситься. Дедуп по id, локально созданные сохраняются.
    const known = new Set(clients.value.map((c) => c.id));
    clients.value = [...clients.value, ...fetched.filter((c) => !known.has(c.id))];
    if (clients.value.length === 0) {
      // Нет клиентов — сразу предлагаем завести нового.
      clientMode.value = 'new';
    } else if (!selectedClientId.value) {
      selectedClientId.value = clients.value[0].id;
    }
  } catch {
    clientsError.value = true;
    if (clients.value.length === 0) clientMode.value = 'new';
  } finally {
    clientsLoading.value = false;
  }
});

/** Создать визит: при необходимости завести клиента, затем создать слот. */
async function submit() {
  if (submitting.value) return;
  error.value = '';

  if (!date.value || !time.value) {
    error.value = t('cabinet.newVisit.needDateTime');
    return;
  }

  submitting.value = true;
  try {
    let clientId = selectedClientId.value;
    if (clientMode.value === 'new') {
      const name = newName.value.trim();
      if (name.length === 0) {
        error.value = t('cabinet.newVisit.needClientName');
        submitting.value = false;
        return;
      }
      const payload = { name };
      if (newPhone.value.trim()) payload.phone = newPhone.value.trim();
      if (newTelegram.value.trim()) payload.telegram_username = newTelegram.value.trim();
      const created = await createClient(payload);
      // Клиент заведён — сразу переключаемся в режим выбора с ним. Если
      // следующий createSlot упадёт (например, 409), повторная отправка
      // переиспользует уже созданного клиента: ни дубля, ни «потерянных» правок
      // полей нового клиента (форма нового клиента больше не показывается).
      clients.value = [created, ...clients.value.filter((c) => c.id !== created.id)];
      selectedClientId.value = created.id;
      clientMode.value = 'existing';
      clientId = created.id;
    }

    if (!clientId) {
      error.value = t('cabinet.newVisit.needClient');
      submitting.value = false;
      return;
    }

    const slotPayload = {
      client_id: clientId,
      starts_at: `${date.value}T${time.value}`,
      // Длительность шлём всегда (она имеет приоритет на backend): мастер мог
      // переопределить подставленную из процедуры. procedure_id — только если
      // услуга выбрана, чтобы привязать визит к процедуре в карточке/аналитике.
      duration_minutes: duration.value,
    };
    if (selectedProcedureId.value) slotPayload.procedure_id = selectedProcedureId.value;
    await createSlot(slotPayload);
    emit('created');
  } catch (err) {
    const apiError = extractApiError(err);
    // Понятное сообщение о конфликте времени (анти-двойное бронирование).
    error.value =
      apiError.code === 'slot_overlap' ? t('cabinet.newVisit.overlap') : apiError.message;
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="nz-modal-overlay" role="dialog" aria-modal="true" aria-labelledby="nv-h" @click.self="emit('close')">
    <div class="nz-modal">
      <div class="nz-modal-head">
        <h2 id="nv-h"><BaseIcon name="i-plus" />{{ t('cabinet.newVisit.title') }}</h2>
        <button type="button" class="nz-modal-close" :aria-label="t('cabinet.newVisit.close')" @click="emit('close')">
          <BaseIcon name="i-x" />
        </button>
      </div>

      <form @submit.prevent="submit">
        <!-- выбор клиента -->
        <div class="nv-tabs" role="group" :aria-label="t('cabinet.newVisit.clientGroup')">
          <button
            type="button"
            :class="{ on: clientMode === 'existing' }"
            :disabled="clients.length === 0"
            @click="clientMode = 'existing'"
          >
            {{ t('cabinet.newVisit.existingClient') }}
          </button>
          <button type="button" :class="{ on: clientMode === 'new' }" @click="clientMode = 'new'">
            {{ t('cabinet.newVisit.newClient') }}
          </button>
        </div>

        <template v-if="clientMode === 'existing'">
          <div class="field">
            <label for="nv-client">{{ t('cabinet.newVisit.clientLabel') }}</label>
            <div class="input-wrap">
              <BaseIcon name="i-user" />
              <select id="nv-client" v-model="selectedClientId" class="tz-select" :disabled="clientsLoading">
                <option v-for="c in clients" :key="c.id" :value="c.id">{{ c.name }}</option>
              </select>
            </div>
          </div>
        </template>

        <template v-else>
          <div class="field">
            <label for="nv-name">{{ t('cabinet.newVisit.nameLabel') }}</label>
            <div class="input-wrap">
              <BaseIcon name="i-user" />
              <input id="nv-name" v-model="newName" type="text" maxlength="120" :placeholder="t('cabinet.newVisit.namePlaceholder')" />
            </div>
          </div>
          <div class="nv-row">
            <div class="field">
              <label for="nv-phone">{{ t('cabinet.newVisit.phoneLabel') }}</label>
              <div class="input-wrap">
                <BaseIcon name="i-phone" />
                <input id="nv-phone" v-model="newPhone" type="tel" maxlength="32" :placeholder="t('cabinet.newVisit.phonePlaceholder')" />
              </div>
            </div>
            <div class="field">
              <label for="nv-tg">Telegram</label>
              <div class="input-wrap">
                <BaseIcon name="i-tg" />
                <input id="nv-tg" v-model="newTelegram" type="text" maxlength="64" placeholder="@username" />
              </div>
            </div>
          </div>
        </template>

        <!-- услуга: выбор процедуры из реестра автоподставляет длительность -->
        <div v-if="procedures.length > 0" class="field">
          <label for="nv-proc">{{ t('cabinet.newVisit.procedureLabel') }}</label>
          <div class="input-wrap">
            <BaseIcon name="i-check" />
            <select
              id="nv-proc"
              v-model="selectedProcedureId"
              class="tz-select"
              @change="applyProcedureDuration"
            >
              <option value="">{{ t('cabinet.newVisit.procedureNone') }}</option>
              <option v-for="p in procedures" :key="p.id" :value="p.id">
                {{ t('cabinet.newVisit.procedureOption', { name: p.name, n: p.duration_minutes }) }}
              </option>
            </select>
          </div>
        </div>

        <!-- дата/время/длительность -->
        <div class="nv-row">
          <div class="field">
            <label for="nv-date">{{ t('cabinet.newVisit.dateLabel') }}</label>
            <div class="input-wrap">
              <BaseIcon name="i-cal" />
              <input id="nv-date" v-model="date" type="date" required />
            </div>
          </div>
          <div class="field">
            <label for="nv-time">{{ t('cabinet.newVisit.timeLabel') }}</label>
            <div class="input-wrap">
              <BaseIcon name="i-clock" />
              <input id="nv-time" v-model="time" type="time" step="300" required />
            </div>
          </div>
        </div>

        <div class="field">
          <label for="nv-dur">{{ t('cabinet.newVisit.durationLabel') }}</label>
          <div class="input-wrap">
            <BaseIcon name="i-clock" />
            <select id="nv-dur" v-model.number="duration" class="tz-select">
              <option v-for="d in durationOptions" :key="d" :value="d">{{ t('cabinet.newVisit.minutes', { n: d }) }}</option>
            </select>
          </div>
        </div>

        <p v-if="error" class="auth-error" role="alert">{{ error }}</p>

        <div class="nz-modal-actions">
          <button type="button" class="btn btn-ghost" @click="emit('close')">{{ t('cabinet.newVisit.cancel') }}</button>
          <button type="submit" class="btn btn-primary" :disabled="submitting">
            <BaseIcon name="i-check" />{{ submitting ? t('cabinet.newVisit.saving') : t('cabinet.newVisit.save') }}
          </button>
        </div>
      </form>
    </div>
  </div>
</template>
