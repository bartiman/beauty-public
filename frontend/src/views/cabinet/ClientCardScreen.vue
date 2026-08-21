<script setup>
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import BaseButton from '../../components/ui/BaseButton.vue';
import BaseCard from '../../components/ui/BaseCard.vue';
import BaseIcon from '../../components/icons/BaseIcon.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import { fetchClient, updateClient } from '../../api/clients.js';
import { setSlotOutcome } from '../../api/slots.js';
import { extractApiError } from '../../api/errors.js';
import { useAuth } from '../../composables/useAuth.js';

/**
 * Экран «Карточка клиента»: контактные данные клиента и история его визитов.
 * Данные грузятся из GET /api/clients/:id (клиент + слоты). Режим редактирования
 * сохраняет изменения через PATCH /api/clients/:id. Если клиент не выбран
 * (вход на вкладку напрямую), показывается приглашение выбрать визит в
 * расписании.
 */
const props = defineProps({
  /** Идентификатор открытого клиента (из слота расписания) или null. */
  clientId: { type: String, default: null },
});
const emit = defineEmits(['back']);
const { t } = useI18n();
const { state } = useAuth();

/** Сокращённые названия месяцев для дат истории. */
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июня', 'июля', 'авг', 'сен', 'окт', 'ноя', 'дек'];
/** Каналы связи для выбора предпочитаемого. */
const CHANNELS = [
  { value: 'telegram', key: 'cabinet.client.channel.telegram' },
  { value: 'email', key: 'cabinet.client.channel.email' },
  { value: 'sms', key: 'cabinet.client.channel.sms' },
];

const client = ref(null);
const loading = ref(false);
const loadError = ref('');

const editing = ref(false);
const saving = ref(false);
const saveError = ref('');

/** Черновик редактируемых полей карточки. */
const draft = reactive({ name: '', phone: '', email: '', telegram_username: '', preferred_channel: '' });

/** Инициалы клиента для аватара. */
const initials = computed(() => {
  const parts = (client.value?.name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '—';
  return parts.slice(0, 2).map((p) => p[0].toUpperCase()).join('');
});

/** Активные статусы слота, для которых мастер может проставить исход вручную. */
const OUTCOME_SETTABLE = new Set(['scheduled', 'confirmed']);

/** Состояние запроса исхода по слотам: id → выполняется ли запрос. */
const outcomePending = reactive({});
/** Ошибка проставления исхода по слотам: id → сообщение (пустое — нет ошибки). */
const outcomeError = reactive({});

/**
 * Реактивная «текущая минута»: служит порогом «визит завершился» для показа
 * кнопок исхода. Тикает раз в минуту, поэтому кнопки появляются сами по
 * наступлении ends_at, даже если карточка открыта заранее (Date.now() в computed
 * был бы нереактивен и обновлялся бы только при перезагрузке данных).
 */
const now = ref(Date.now());
let nowTimer = null;
onMounted(() => {
  nowTimer = setInterval(() => {
    now.value = Date.now();
  }, 60000);
});
onUnmounted(() => {
  if (nowTimer) clearInterval(nowTimer);
});

/** История визитов клиента из слотов (новые сверху). */
const history = computed(() => {
  const nowMs = now.value;
  return (client.value?.slots ?? []).map((s) => ({
    id: s.id,
    dt: formatDate(s.starts_at),
    service: s.procedure_name ?? t('cabinet.client.noService'),
    status: s.status,
    came: s.status === 'completed',
    missed: s.status === 'no_show',
    // Исход проставляется вручную только для уже ЗАВЕРШИВШИХСЯ визитов (ends_at в
    // прошлом) в активном статусе — иначе мастер мог бы пометить визит
    // состоявшимся/неявкой ещё до его окончания и преждевременно погасить каскад
    // напоминаний (backend проверяет только статус, не время). Будущие и
    // терминальные (completed/no_show/cancelled) слоты кнопок не получают.
    canSetOutcome: OUTCOME_SETTABLE.has(s.status) && new Date(s.ends_at).getTime() <= nowMs,
  }));
});

/**
 * Проставляет ручной исход визита и обновляет статус слота в истории по ответу
 * backend. Конкурентные клики по одному слоту игнорируются. Ошибку (в т.ч. 409
 * недопустимого перехода) показываем под строкой понятным сообщением.
 *
 * @param {string} slotId Идентификатор слота.
 * @param {'completed'|'no_show'} outcome Исход визита.
 * @returns {Promise<void>}
 */
async function markOutcome(slotId, outcome) {
  if (outcomePending[slotId]) return;
  outcomePending[slotId] = true;
  outcomeError[slotId] = '';
  try {
    const updated = await setSlotOutcome(slotId, outcome);
    const slots = client.value?.slots ?? [];
    const idx = slots.findIndex((s) => s.id === slotId);
    if (idx !== -1) {
      const next = slots.slice();
      next[idx] = { ...next[idx], status: updated.status };
      client.value = { ...client.value, slots: next };
    }
  } catch (err) {
    outcomeError[slotId] = extractApiError(err).message;
  } finally {
    outcomePending[slotId] = false;
  }
}

/** Доходимость клиента: доля состоявшихся среди завершённых визитов. */
const attendance = computed(() => {
  const known = history.value.filter((h) => h.came || h.missed);
  if (known.length === 0) return null;
  const came = known.filter((h) => h.came).length;
  return Math.round((came / known.length) * 100);
});

/** Форматирует ISO-таймстамп в «DD MMM, HH:MM» в таймзоне мастера. */
function formatDate(iso) {
  const tz = state.master?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const p = Object.fromEntries(fmt.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${Number(p.day)} ${MONTHS[Number(p.month) - 1]}, ${p.hour}:${p.minute}`;
}

/** Ключ статуса для бейджа истории. */
function statusBadge(status) {
  if (status === 'completed' || status === 'confirmed') return 'ok';
  if (status === 'no_show' || status === 'cancelled') return 'err';
  return 'wait';
}

/** Загрузить карточку клиента по идентификатору. */
async function load() {
  if (!props.clientId) {
    client.value = null;
    return;
  }
  editing.value = false;
  loading.value = true;
  loadError.value = '';
  try {
    client.value = await fetchClient(props.clientId);
  } catch (err) {
    client.value = null;
    loadError.value = extractApiError(err).message;
  } finally {
    loading.value = false;
  }
}

/** Войти в режим редактирования: заполнить черновик текущими данными. */
function startEdit() {
  saveError.value = '';
  draft.name = client.value.name ?? '';
  draft.phone = client.value.phone ?? '';
  draft.email = client.value.email ?? '';
  draft.telegram_username = client.value.telegram_username ?? '';
  draft.preferred_channel = client.value.preferred_channel ?? '';
  editing.value = true;
}

/** Отменить редактирование без сохранения. */
function cancelEdit() {
  editing.value = false;
  saveError.value = '';
}

/**
 * Сохранить карточку: отправляем только изменившиеся поля. Очищенные PII-поля
 * передаются явным null (backend затирает их в NULL, 152-ФЗ). Пустой канал не
 * отправляем — preferred_channel в схеме не nullable.
 */
async function save() {
  if (saving.value) return;
  saveError.value = '';
  const name = draft.name.trim();
  if (name.length === 0) {
    saveError.value = t('cabinet.client.nameRequired');
    return;
  }

  const patch = {};
  if (name !== (client.value.name ?? '')) patch.name = name;
  syncPii(patch, 'phone');
  syncPii(patch, 'email');
  syncPii(patch, 'telegram_username');
  // preferred_channel можно только задать/сменить на конкретный канал; обнуление
  // backend не поддерживает (см. select в шаблоне), поэтому пустое значение не шлём.
  if (draft.preferred_channel && draft.preferred_channel !== client.value.preferred_channel) {
    patch.preferred_channel = draft.preferred_channel;
  }

  if (Object.keys(patch).length === 0) {
    editing.value = false;
    return;
  }

  saving.value = true;
  try {
    client.value = { ...client.value, ...(await updateClient(props.clientId, patch)) };
    editing.value = false;
  } catch (err) {
    saveError.value = extractApiError(err).message;
  } finally {
    saving.value = false;
  }
}

/** Добавляет в patch PII-поле: новое значение, либо null если очищено. */
function syncPii(patch, field) {
  const next = draft[field].trim();
  const current = client.value[field] ?? '';
  if (next === current) return;
  patch[field] = next === '' ? null : next;
}

watch(() => props.clientId, load, { immediate: true });
</script>

<template>
  <section class="screen" aria-labelledby="client-h">
    <BaseButton variant="ghost" size="sm" icon="i-back" style="margin-bottom: 18px" @click="emit('back')">
      {{ t('cabinet.client.back') }}
    </BaseButton>

    <p v-if="!clientId" class="an-state">{{ t('cabinet.client.noSelection') }}</p>
    <p v-else-if="loading" class="an-state" role="status">{{ t('cabinet.client.loading') }}</p>
    <p v-else-if="loadError" class="an-state an-error" role="alert">{{ loadError }}</p>

    <div v-else-if="client" class="client-grid">
      <BaseCard>
        <div class="visit-head">
          <div class="client-avatar" aria-hidden="true">{{ initials }}</div>
          <div class="meta">
            <h2 id="client-h">{{ client.name }}</h2>
            <div class="when">
              <BaseIcon name="i-clock" />
              <span>{{ t('cabinet.client.visitsCount', { n: history.length }) }}</span>
            </div>
          </div>
          <div v-if="!editing" class="actions">
            <BaseButton variant="ghost" size="sm" icon="i-edit" @click="startEdit">
              {{ t('cabinet.client.edit') }}
            </BaseButton>
          </div>
        </div>

        <!-- просмотр -->
        <div v-if="!editing" class="detail-grid">
          <div class="detail">
            <div class="k"><BaseIcon name="i-phone" />{{ t('cabinet.client.phone') }}</div>
            <div class="v">{{ client.phone || '—' }}</div>
          </div>
          <div class="detail">
            <div class="k"><BaseIcon name="i-mail" />Email</div>
            <div class="v">{{ client.email || '—' }}</div>
          </div>
          <div class="detail">
            <div class="k"><BaseIcon name="i-tg" />Telegram</div>
            <div class="v">{{ client.telegram_username || '—' }}</div>
          </div>
          <div class="detail">
            <div class="k"><BaseIcon name="i-bell" />{{ t('cabinet.client.preferred') }}</div>
            <div class="v">{{ client.preferred_channel ? t(`cabinet.client.channel.${client.preferred_channel}`) : '—' }}</div>
          </div>
        </div>

        <!-- редактирование -->
        <form v-else @submit.prevent="save">
          <div class="field">
            <label for="cl-name">{{ t('cabinet.client.nameLabel') }}</label>
            <div class="input-wrap">
              <BaseIcon name="i-user" />
              <input id="cl-name" v-model="draft.name" type="text" maxlength="120" required />
            </div>
          </div>
          <div class="nv-row">
            <div class="field">
              <label for="cl-phone">{{ t('cabinet.client.phone') }}</label>
              <div class="input-wrap">
                <BaseIcon name="i-phone" />
                <input id="cl-phone" v-model="draft.phone" type="tel" maxlength="32" />
              </div>
            </div>
            <div class="field">
              <label for="cl-email">Email</label>
              <div class="input-wrap">
                <BaseIcon name="i-mail" />
                <input id="cl-email" v-model="draft.email" type="email" />
              </div>
            </div>
          </div>
          <div class="nv-row">
            <div class="field">
              <label for="cl-tg">Telegram</label>
              <div class="input-wrap">
                <BaseIcon name="i-tg" />
                <input id="cl-tg" v-model="draft.telegram_username" type="text" maxlength="64" placeholder="@username" />
              </div>
            </div>
            <div class="field">
              <label for="cl-chan">{{ t('cabinet.client.preferred') }}</label>
              <div class="input-wrap">
                <BaseIcon name="i-bell" />
                <!-- «Не выбран» — только плейсхолдер для клиента без канала и
                     недоступен для выбора: backend не умеет обнулять
                     preferred_channel (схема обновления не nullable), поэтому UI
                     не предлагает несбыточную очистку — канал можно только задать. -->
                <select id="cl-chan" v-model="draft.preferred_channel" class="tz-select">
                  <option value="" disabled>{{ t('cabinet.client.channelNone') }}</option>
                  <option v-for="c in CHANNELS" :key="c.value" :value="c.value">{{ t(c.key) }}</option>
                </select>
              </div>
            </div>
          </div>

          <p v-if="saveError" class="auth-error" role="alert">{{ saveError }}</p>

          <div class="actions" style="display: flex; gap: 11px; margin-top: 8px; flex-wrap: wrap">
            <BaseButton icon="i-check" :disabled="saving" @click="save">
              {{ saving ? t('cabinet.client.saving') : t('cabinet.client.save') }}
            </BaseButton>
            <BaseButton variant="ghost" icon="i-x" @click="cancelEdit">
              {{ t('cabinet.client.cancel') }}
            </BaseButton>
          </div>
        </form>
      </BaseCard>

      <BaseCard>
        <div class="history">
          <h3 class="section-title" style="margin-top: 0"><BaseIcon name="i-clock" />{{ t('cabinet.client.historyTitle') }}</h3>

          <p v-if="history.length === 0" class="an-state">{{ t('cabinet.client.noHistory') }}</p>
          <template v-else>
            <div v-for="h in history" :key="h.id" class="hitem">
              <div class="hrow">
                <span class="hdot" :style="{ background: h.missed ? '#FB4E6D' : h.came ? '#14B8A6' : '#F59E0B' }" />
                <span class="ht">{{ h.dt }}</span>
                <span class="hs">{{ h.service }}</span>
                <StatusBadge :status="statusBadge(h.status)">{{ t(`cabinet.client.slotStatus.${h.status}`) }}</StatusBadge>
                <span v-if="h.canSetOutcome" class="hact">
                  <BaseButton
                    variant="soft"
                    size="sm"
                    icon="i-check"
                    :disabled="outcomePending[h.id]"
                    @click="markOutcome(h.id, 'completed')"
                  >
                    {{ t('cabinet.client.came') }}
                  </BaseButton>
                  <BaseButton
                    variant="ghost"
                    size="sm"
                    icon="i-x"
                    :disabled="outcomePending[h.id]"
                    @click="markOutcome(h.id, 'no_show')"
                  >
                    {{ t('cabinet.client.missed') }}
                  </BaseButton>
                </span>
              </div>
              <p v-if="outcomeError[h.id]" class="auth-error" role="alert">{{ outcomeError[h.id] }}</p>
            </div>

            <div v-if="attendance !== null" style="margin-top: 18px; padding: 15px; background: #fff8f3; border-radius: 16px">
              <div style="display: flex; justify-content: space-between; font-size: 13px; color: var(--muted); margin-bottom: 6px">
                <span>{{ t('cabinet.client.attendance') }}</span><b style="color: #0f766e">{{ attendance }}%</b>
              </div>
              <div style="height: 10px; border-radius: 999px; background: #ffe4e9; overflow: hidden">
                <div :style="{ height: '100%', width: `${attendance}%`, background: 'linear-gradient(90deg,#2dd4bf,#14b8a6)', borderRadius: '999px' }" />
              </div>
            </div>
          </template>
        </div>
      </BaseCard>
    </div>
  </section>
</template>
