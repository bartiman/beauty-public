<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import BaseButton from '../../components/ui/BaseButton.vue';
import BaseCard from '../../components/ui/BaseCard.vue';
import BaseIcon from '../../components/icons/BaseIcon.vue';
import BaseSwitch from '../../components/ui/BaseSwitch.vue';
import { fetchCascade, saveCascade } from '../../api/cascade.js';
import { extractApiError } from '../../api/errors.js';

/**
 * Экран «Каскад уведомлений»: порядок каналов задаётся перетаскиванием (нативный
 * HTML5 DnD) либо клавишами ↑/↓, тумблеры включают/выключают канал, селект задаёт
 * смещение напоминания до визита. Конфигурация грузится из GET /api/cascade
 * (вложенный вид {settings, steps}); «Сохранить» отправляет PUT /api/cascade и
 * отражает применённый ответ либо ошибки валидации инвариантов каскада.
 */
const { t } = useI18n();

/** Пресеты смещения «за N до визита» (минуты до визита). */
const OFFSET_OPTIONS = [1440, 1200, 720, 480, 240, 120, 60, 30];
/** Оформление канала доставки по его коду. */
const CHANNEL_META = {
  telegram: { name: 'Telegram', icon: 'i-tg', iconClass: 'ic-tg', descKey: 'cabinet.cascade.desc.tg' },
  email: { name: 'Email', icon: 'i-mail', iconClass: 'ic-mail', descKey: 'cabinet.cascade.desc.mail' },
};

const channels = reactive([]);
const fallback = reactive({ enabled: true, offset_minutes: 120, channel: 'email' });

const loading = ref(true);
const loadError = ref('');
const saving = ref(false);
const saveError = ref('');
const savedFlash = ref(false);

const dragId = ref(null);
const dragOverId = ref(null);

/** Первый включённый канал — отправляется первым и виден в превью. */
const leadChannel = computed(() => channels.find((c) => c.enabled) ?? null);

/** Опции смещения с учётом текущего значения (если оно не в пресетах). */
function offsetOptions(current) {
  const set = new Set(OFFSET_OPTIONS);
  if (current != null) set.add(current);
  return [...set].sort((a, b) => b - a);
}

/** Человекочитаемая подпись смещения «за N ч / мин до визита». */
function offsetLabel(minutes) {
  if (minutes % 60 === 0) return t('cabinet.cascade.offsetHours', { n: minutes / 60 });
  return t('cabinet.cascade.offsetMinutes', { n: minutes });
}

/** Загрузить конфигурацию каскада с backend. */
async function load() {
  loading.value = true;
  loadError.value = '';
  try {
    const { settings, steps } = await fetchCascade();
    channels.splice(
      0,
      channels.length,
      ...steps.map((s) => ({
        id: s.channel,
        ...CHANNEL_META[s.channel],
        enabled: s.enabled,
        offset_minutes: s.offset_minutes,
        gap_minutes: s.gap_minutes ?? null,
      })),
    );
    fallback.enabled = settings.fallback_enabled;
    fallback.offset_minutes = settings.fallback_offset_minutes;
    fallback.channel = settings.fallback_channel;
  } catch (err) {
    loadError.value = extractApiError(err).message;
  } finally {
    loading.value = false;
  }
}

function onDragStart(ch, e) {
  dragId.value = ch.id;
  e.dataTransfer.effectAllowed = 'move';
  try {
    e.dataTransfer.setData('text/plain', ch.id);
  } catch {
    /* некоторые браузеры запрещают setData вне доверенного события */
  }
}

function onDragOver(ch, e) {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  if (!dragId.value || ch.id === dragId.value) return;
  dragOverId.value = ch.id;
  const rect = e.currentTarget.getBoundingClientRect();
  const after = e.clientY - rect.top > rect.height / 2;
  moveBefore(dragId.value, ch.id, after);
}

/** Переставить канал fromId относительно targetId (after — поставить после). */
function moveBefore(fromId, targetId, after) {
  const from = channels.findIndex((c) => c.id === fromId);
  const [moved] = channels.splice(from, 1);
  let target = channels.findIndex((c) => c.id === targetId);
  if (after) target += 1;
  channels.splice(target, 0, moved);
}

function onDragEnd() {
  dragId.value = null;
  dragOverId.value = null;
}

/** Сдвиг канала клавишами с ручки: dir = -1 вверх, +1 вниз. */
function moveByKey(ch, dir) {
  const i = channels.findIndex((c) => c.id === ch.id);
  const j = i + dir;
  if (j < 0 || j >= channels.length) return;
  const [moved] = channels.splice(i, 1);
  channels.splice(j, 0, moved);
}

/** Сохранить конфигурацию: собрать плоский payload и отправить PUT. */
async function save() {
  if (saving.value) return;
  saveError.value = '';
  savedFlash.value = false;
  saving.value = true;
  try {
    const config = {
      settings: {
        fallback_enabled: fallback.enabled,
        fallback_offset_minutes: fallback.offset_minutes,
        fallback_channel: fallback.channel,
      },
      steps: channels.map((c, i) => ({
        channel: c.id,
        position: i + 1,
        enabled: c.enabled,
        offset_minutes: c.offset_minutes,
        gap_minutes: c.gap_minutes,
      })),
    };
    const { settings, steps } = await saveCascade(config);
    // Отражаем применённый backend ответ (нормализованный порядок/значения).
    channels.splice(
      0,
      channels.length,
      ...steps.map((s) => ({
        id: s.channel,
        ...CHANNEL_META[s.channel],
        enabled: s.enabled,
        offset_minutes: s.offset_minutes,
        gap_minutes: s.gap_minutes ?? null,
      })),
    );
    fallback.enabled = settings.fallback_enabled;
    fallback.offset_minutes = settings.fallback_offset_minutes;
    fallback.channel = settings.fallback_channel;
    savedFlash.value = true;
  } catch (err) {
    const apiError = extractApiError(err);
    const details = Array.isArray(apiError.details)
      ? apiError.details.map((d) => d.message).join('; ')
      : '';
    saveError.value = details ? `${apiError.message}: ${details}` : apiError.message;
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <section class="screen" aria-labelledby="casc-h">
    <div class="page-head">
      <div>
        <h1 id="casc-h">{{ t('cabinet.cascade.title') }}</h1>
        <p class="sub">{{ t('cabinet.cascade.sub') }}</p>
      </div>
      <BaseButton icon="i-check" :disabled="loading || saving" @click="save">
        {{ saving ? t('cabinet.cascade.saving') : t('cabinet.cascade.save') }}
      </BaseButton>
    </div>

    <p v-if="loading" class="an-state" role="status">{{ t('cabinet.cascade.loading') }}</p>
    <p v-else-if="loadError" class="an-state an-error" role="alert">{{ loadError }}</p>

    <template v-else>
      <div class="explain">
        <div class="ei"><BaseIcon name="i-flow" /></div>
        <p>
          {{ t('cabinet.cascade.explainBefore') }}
          <b>{{ t('cabinet.cascade.explainBold') }}</b>
          {{ t('cabinet.cascade.explainAfter') }}
        </p>
      </div>

      <p v-if="saveError" class="auth-error" role="alert" style="margin-bottom: 14px">{{ saveError }}</p>
      <p v-else-if="savedFlash" class="cascade-ok" role="status">{{ t('cabinet.cascade.saved') }}</p>

      <div class="cascade-grid">
        <div>
          <div class="chan-list">
            <div
              v-for="(ch, i) in channels"
              :key="ch.id"
              class="channel"
              :class="{ dragging: dragId === ch.id, 'drag-over': dragOverId === ch.id, disabled: !ch.enabled }"
              draggable="true"
              @dragstart="onDragStart(ch, $event)"
              @dragover="onDragOver(ch, $event)"
              @dragend="onDragEnd"
              @drop.prevent
            >
              <button
                class="grip"
                :aria-label="t('cabinet.cascade.gripAria', { name: ch.name })"
                @keydown.up.prevent="moveByKey(ch, -1)"
                @keydown.down.prevent="moveByKey(ch, 1)"
              >
                <BaseIcon name="i-grip" />
              </button>
              <div class="chan-num">{{ i + 1 }}</div>
              <div class="chan-ic" :class="ch.iconClass"><BaseIcon :name="ch.icon" /></div>
              <div class="chan-body">
                <div class="cn">{{ ch.name }}</div>
                <div class="cd">{{ t(ch.descKey) }}</div>
                <label class="sr-only" :for="`offset-${ch.id}`">{{ t('cabinet.cascade.delayLabel', { name: ch.name }) }}</label>
                <select :id="`offset-${ch.id}`" v-model.number="ch.offset_minutes" @mousedown.stop>
                  <option v-for="m in offsetOptions(ch.offset_minutes)" :key="m" :value="m">{{ offsetLabel(m) }}</option>
                </select>
              </div>
              <BaseSwitch v-model="ch.enabled" :label="t('cabinet.cascade.toggleAria', { name: ch.name })" @mousedown.stop />
            </div>
          </div>

          <BaseCard style="margin-top: 18px">
            <h3 class="section-title" style="margin-top: 0"><BaseIcon name="i-shield" />{{ t('cabinet.cascade.fallbackTitle') }}</h3>
            <div class="fallback">
              <div class="fi"><BaseIcon name="i-shield" /></div>
              <div class="fb-body">
                <div class="fh">
                  <b>{{ t('cabinet.cascade.notifyMaster') }}</b>
                  <BaseSwitch v-model="fallback.enabled" :label="t('cabinet.cascade.notifyMasterAria')" />
                </div>
                <p>{{ t('cabinet.cascade.fallbackNote') }}</p>
                <div class="fb-controls">
                  <div>
                    <label class="sr-only" for="fb-chan">{{ t('cabinet.cascade.masterChannel') }}</label>
                    <select id="fb-chan" v-model="fallback.channel">
                      <option value="telegram">{{ t('cabinet.cascade.masterTg') }}</option>
                      <option value="email">{{ t('cabinet.cascade.masterMail') }}</option>
                    </select>
                  </div>
                  <div>
                    <label class="sr-only" for="fb-offset">{{ t('cabinet.cascade.fallbackOffsetLabel') }}</label>
                    <select id="fb-offset" v-model.number="fallback.offset_minutes">
                      <option v-for="m in offsetOptions(fallback.offset_minutes)" :key="m" :value="m">{{ offsetLabel(m) }}</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>
          </BaseCard>
        </div>

        <BaseCard>
          <h3 class="section-title" style="margin-top: 0"><BaseIcon name="i-send" />{{ t('cabinet.cascade.previewTitle') }}</h3>
          <p style="color: var(--muted); font-size: 13.5px; margin: 0 0 4px">{{ t('cabinet.cascade.previewLead') }}</p>
          <div class="preview-msg">
            <div class="pm-head">
              <template v-if="leadChannel">
                <span class="chan-ic" :class="leadChannel.iconClass"><BaseIcon :name="leadChannel.icon" /></span>
                {{ t('cabinet.cascade.previewVia', { channel: leadChannel.name }) }}
              </template>
              <template v-else>{{ t('cabinet.cascade.previewNone') }}</template>
            </div>
            <div class="bubble">
              {{ t('cabinet.cascade.bubbleLine1') }}<br />
              {{ t('cabinet.cascade.bubbleLine2') }}<br /><br />
              {{ t('cabinet.cascade.bubbleLine3') }}
            </div>
          </div>
          <div style="margin-top: 16px; padding: 14px; background: #fff8f3; border-radius: 14px; font-size: 13px; color: var(--muted)">
            <b style="color: var(--ink)">{{ t('cabinet.cascade.hintTitle') }}</b> {{ t('cabinet.cascade.hintBody') }}
          </div>
        </BaseCard>
      </div>
    </template>
  </section>
</template>
