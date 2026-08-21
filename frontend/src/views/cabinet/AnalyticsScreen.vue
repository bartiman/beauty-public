<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import BaseCard from '../../components/ui/BaseCard.vue';
import BaseIcon from '../../components/icons/BaseIcon.vue';
import StatusBadge from '../../components/ui/StatusBadge.vue';
import { fetchMessages, fetchSummary, fetchTimeseries } from '../../api/analytics.js';

/**
 * Экран «Аналитика»: KPI-плитки, столбчатый график доходимости,
 * воронка напоминаний и лог отправок.
 *
 * KPI, график доходимости и лог отправок грузятся с backend API за выбранный
 * период. Числа, график и лог приходят ТОЛЬКО из API: до ответа показывается
 * индикатор загрузки, при ошибке — сообщение об ошибке, при пустом ответе —
 * пустые состояния. Моки как реальные данные не показываются.
 * Воронка (FUNNEL) пока остаётся на моках — это отдельная задача.
 */
const { t } = useI18n();

/**
 * Структурный шаблон KPI-плиток: иконка, акцент и ключ подписи/значения.
 * Числа берутся только из API (см. metrics); из шаблона — лишь оформление.
 */
const KPI_META = [
  { icon: 'i-cal', accent: 'k1', label: 'visits' },
  { icon: 'i-check', accent: 'k2', label: 'onTime' },
  { icon: 'i-x', accent: 'k3', label: 'missed' },
  { icon: 'i-send', accent: 'k4', label: 'reminders' },
];

/* Сырые числа сводки/лога за период — источник реальной воронки (только из API). */
const funnelRaw = ref(null);

/**
 * Воронка визитов из реальных данных: отправлено напоминаний → подтверждено
 * визитов → состоялось. Доли считаются от первой (наибольшей) ступени.
 * Агрегатов delivered/read в analytics API нет, поэтому показываем честные
 * стадии по доступным данным, а не выдуманные. Пустая, пока данных нет.
 */
const STAGE_GRADS = {
  reminders: 'linear-gradient(90deg,#FF6B6B,#FF9F45)',
  confirmed: 'linear-gradient(90deg,#2DD4BF,#14B8A6)',
  completed: 'linear-gradient(90deg,#A855F7,#C879F7)',
};
const funnel = computed(() => {
  const raw = funnelRaw.value;
  if (!raw) return [];
  const base = Math.max(raw.reminders, raw.confirmed, raw.completed, 1);
  return ['reminders', 'confirmed', 'completed'].map((key) => ({
    key,
    value: raw[key],
    width: Math.round((raw[key] / base) * 100),
    grad: STAGE_GRADS[key],
  }));
});

/* Реактивные данные — только из API; до ответа пустые/отсутствуют. */
const metrics = ref(null);
const weeks = ref([]);
const log = ref([]);

/* Состояния запроса: идёт загрузка и флаг ошибки последнего запроса. */
const loading = ref(false);
const loadError = ref(false);

/* Период: переключатель 'month' (30 дней) | 'quarter' (90 дней). */
const period = ref('month');

/** Палитра аватаров строк лога (циклично по индексу). */
const AV_PALETTE = ['#FF6B6B', '#A855F7', '#2DD4BF', '#FF9F45', '#FFC94D'];

/** Карта канал → подпись и классы иконки в логе. */
const CHANNEL_MAP = {
  telegram: { ch: 'Telegram', chc: 'ic-tg', chi: 'i-tg' },
  email: { ch: 'Email', chc: 'ic-mail', chi: 'i-mail' },
  sms: { ch: 'SMS', chc: 'ic-sms', chi: 'i-sms' },
};

/** Карта статус отправки → ключ статуса бейджа (ok|wait|err). */
const STATUS_MAP = {
  sent: 'ok',
  delivered: 'ok',
  queued: 'wait',
  failed: 'err',
  bounced: 'err',
};

/**
 * Высоты столбцов графика: динамический масштаб — максимум суммы
 * (came + miss) по всем столбцам соответствует 150px. При max=0 высоты нулевые.
 */
const bars = computed(() => {
  const max = weeks.value.reduce((m, wk) => Math.max(m, wk.came + wk.miss), 0);
  return weeks.value.map((wk) => ({
    ...wk,
    cameH: max > 0 ? Math.round((wk.came / max) * 150) : 0,
    missH: max > 0 ? Math.round((wk.miss / max) * 150) : 0,
  }));
});

/**
 * Форматирует Date в локальную дату 'YYYY-MM-DD' (настенные геттеры).
 *
 * @param {Date} d Дата.
 * @returns {string} Строка 'YYYY-MM-DD'.
 */
function ymd(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Вычисляет полуоткрытый диапазон [from, to) для периода.
 * `to` = сегодня + 1 день (чтобы включить сегодня), `from` = сегодня − N дней.
 *
 * @param {string} p Период: 'month' (30 дней) | 'quarter' (90 дней).
 * @returns {{from: string, to: string}} Границы периода 'YYYY-MM-DD'.
 */
function rangeFor(p) {
  const days = p === 'quarter' ? 90 : 30;
  const now = new Date();
  const to = new Date(now);
  to.setDate(to.getDate() + 1);
  const from = new Date(now);
  from.setDate(from.getDate() - days);
  return { from: ymd(from), to: ymd(to) };
}

/**
 * Форматирует ISO-дату дня 'YYYY-MM-DD' в подпись столбца 'DD.MM'.
 *
 * @param {string} day Дата дня 'YYYY-MM-DD'.
 * @returns {string} Подпись 'DD.MM'.
 */
function dayLabel(day) {
  const [, m, d] = day.split('-');
  return `${d}.${m}`;
}

/**
 * Форматирует ISO-таймстамп в локальную метку 'DD.MM, HH:MM'.
 *
 * @param {string} iso Таймстамп created_at.
 * @returns {string} Метка 'DD.MM, HH:MM'.
 */
function fmtDateTime(iso) {
  const dt = new Date(iso);
  const d = String(dt.getDate()).padStart(2, '0');
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const hh = String(dt.getHours()).padStart(2, '0');
  const mm = String(dt.getMinutes()).padStart(2, '0');
  return `${d}.${m}, ${hh}:${mm}`;
}

/** Монотонный счётчик запросов — защита от устаревших ответов при быстрой смене периода. */
let loadSeq = 0;

/**
 * Загружает данные аналитики за текущий период и обновляет источники.
 * Если до завершения запроса period сменился, ответ отбрасывается.
 * При ошибке выставляет флаг loadError и очищает данные — моки не
 * подставляются (ничего не выбрасывает наружу).
 *
 * @returns {Promise<void>}
 */
async function load() {
  const seq = ++loadSeq;
  loading.value = true;
  loadError.value = false;
  const { from, to } = rangeFor(period.value);
  try {
    const [summary, timeseries, messages] = await Promise.all([
      fetchSummary(from, to),
      fetchTimeseries(from, to, 'week'),
      fetchMessages(from, to),
    ]);

    // Отбрасываем устаревший ответ: период уже сменился.
    if (seq !== loadSeq) return;

    weeks.value = (timeseries.points ?? []).map((p) => ({
      w: dayLabel(p.day),
      came: p.completed,
      miss: p.no_show,
    }));

    const knownVisits = summary.completed + summary.no_show;
    const rate = knownVisits > 0 ? summary.completed / knownVisits : 0;
    metrics.value = {
      visits: String(summary.total),
      onTime: `${knownVisits > 0 ? Math.round(rate * 100) : 0}%`,
      missed: String(summary.no_show),
      reminders: String(messages.counts.total),
    };

    funnelRaw.value = {
      reminders: messages.counts.total,
      confirmed: summary.confirmed,
      completed: summary.completed,
    };

    log.value = (messages.messages ?? []).slice(0, 10).map((row, i) => {
      const chan = CHANNEL_MAP[row.channel] ?? { ch: row.channel, chc: '', chi: '' };
      const clientLabel = row.client_name ?? row.recipient ?? '';
      return {
        dt: fmtDateTime(row.created_at),
        cl: clientLabel,
        ini: clientLabel.slice(0, 2).toUpperCase(),
        av: AV_PALETTE[i % AV_PALETTE.length],
        ch: chan.ch,
        chc: chan.chc,
        chi: chan.chi,
        st: STATUS_MAP[row.status] ?? 'wait',
        visit: '',
      };
    });
    loading.value = false;
  } catch (err) {
    if (seq !== loadSeq) return;
    // Не показываем выдуманные данные: очищаем и помечаем ошибку.
    metrics.value = null;
    weeks.value = [];
    log.value = [];
    funnelRaw.value = null;
    loadError.value = true;
    loading.value = false;
    console.warn('Не удалось загрузить аналитику:', err);
  }
}

onMounted(load);
watch(period, load);
</script>

<template>
  <section class="screen" aria-labelledby="an-h">
    <div class="page-head">
      <div>
        <h1 id="an-h">{{ t('cabinet.analytics.title') }}</h1>
        <p class="sub">{{ t('cabinet.analytics.sub') }}</p>
      </div>
      <div class="viewtoggle" role="group" :aria-label="t('cabinet.analytics.periodGroup')">
        <button :class="{ on: period === 'month' }" :aria-pressed="period === 'month'" @click="period = 'month'">
          {{ t('cabinet.analytics.month') }}
        </button>
        <button :class="{ on: period === 'quarter' }" :aria-pressed="period === 'quarter'" @click="period = 'quarter'">
          {{ t('cabinet.analytics.quarter') }}
        </button>
      </div>
    </div>

    <div class="bento">
      <div v-for="(k, i) in KPI_META" :key="i" class="kpi" :class="k.accent">
        <div style="display: flex; justify-content: space-between; align-items: flex-start">
          <div class="ic"><BaseIcon :name="k.icon" /></div>
        </div>
        <div>
          <div class="num">{{ metrics ? metrics[k.label] : '—' }}</div>
          <div class="lab">{{ t(`cabinet.analytics.kpi.${k.label}`) }}</div>
        </div>
      </div>
    </div>

    <div class="an-grid">
      <BaseCard>
        <div class="chart-card">
          <h3>{{ t('cabinet.analytics.chartTitle') }}</h3>
          <p class="csub">{{ t('cabinet.analytics.chartSub') }}</p>
          <p v-if="loading" class="an-state">{{ t('cabinet.analytics.loading') }}</p>
          <p v-else-if="loadError" class="an-state an-error">{{ t('cabinet.analytics.loadError') }}</p>
          <p v-else-if="bars.length === 0" class="an-state">{{ t('cabinet.analytics.noData') }}</p>
          <div v-else class="bars" role="img" :aria-label="t('cabinet.analytics.chartAria')">
            <div v-for="(b, i) in bars" :key="i" class="barcol">
              <div class="barstack">
                <div class="bar miss" :style="{ height: `${b.missH}px` }" :title="t('cabinet.analytics.missTitle', { n: b.miss })" />
                <div class="bar came" :style="{ height: `${b.cameH}px` }" :title="t('cabinet.analytics.cameTitle', { n: b.came })" />
              </div>
              <span class="blab">{{ b.w }}</span>
            </div>
          </div>
          <div class="chart-legend">
            <span class="cl"><span class="sw" style="background: #14b8a6" />{{ t('cabinet.analytics.came') }}</span>
            <span class="cl"><span class="sw" style="background: #fb4e6d" />{{ t('cabinet.analytics.missed') }}</span>
          </div>
        </div>
      </BaseCard>

      <BaseCard>
        <h3 class="section-title" style="margin-top: 0"><BaseIcon name="i-flow" />{{ t('cabinet.analytics.funnelTitle') }}</h3>
        <p v-if="loading" class="an-state">{{ t('cabinet.analytics.loading') }}</p>
        <p v-else-if="loadError" class="an-state an-error">{{ t('cabinet.analytics.loadError') }}</p>
        <p v-else-if="funnel.length === 0" class="an-state">{{ t('cabinet.analytics.noData') }}</p>
        <div v-else class="funnel">
          <div v-for="f in funnel" :key="f.key" class="fn-row">
            <span class="fn-lab">{{ t(`cabinet.analytics.funnel.${f.key}`) }}</span>
            <div class="fn-bar">
              <div class="fn-fill" :style="{ width: `${Math.max(f.width, 8)}%`, background: f.grad }">{{ f.value }}</div>
            </div>
          </div>
        </div>
        <p style="margin: 16px 0 0; font-size: 13px; color: var(--muted)">{{ t('cabinet.analytics.funnelNote') }}</p>
      </BaseCard>
    </div>

    <BaseCard class="log-card">
      <div class="lh">
        <h3 class="section-title" style="margin: 0"><BaseIcon name="i-send" />{{ t('cabinet.analytics.logTitle') }}</h3>
        <div style="display: flex; gap: 8px; flex-wrap: wrap">
          <StatusBadge status="ok">{{ t('cabinet.analytics.delivered') }}</StatusBadge>
          <StatusBadge status="wait">{{ t('cabinet.analytics.read') }}</StatusBadge>
          <StatusBadge status="err">{{ t('cabinet.analytics.error') }}</StatusBadge>
        </div>
      </div>
      <div class="table-scroll">
        <table class="log">
          <thead>
            <tr>
              <th>{{ t('cabinet.analytics.col.datetime') }}</th>
              <th>{{ t('cabinet.analytics.col.client') }}</th>
              <th>{{ t('cabinet.analytics.col.channel') }}</th>
              <th>{{ t('cabinet.analytics.col.status') }}</th>
              <th>{{ t('cabinet.analytics.col.visit') }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="loading">
              <td colspan="5" class="an-state">{{ t('cabinet.analytics.loading') }}</td>
            </tr>
            <tr v-else-if="loadError">
              <td colspan="5" class="an-state an-error">{{ t('cabinet.analytics.loadError') }}</td>
            </tr>
            <tr v-else-if="log.length === 0">
              <td colspan="5" class="an-state">{{ t('cabinet.analytics.noMessages') }}</td>
            </tr>
            <template v-else>
              <tr v-for="(r, i) in log" :key="i">
                <td style="color: var(--muted)">{{ r.dt }}</td>
                <td>
                  <span class="cell-client">
                    <span class="mini-av" :style="{ background: r.av }">{{ r.ini }}</span>{{ r.cl }}
                  </span>
                </td>
                <td>
                  <span class="cell-chan">
                    <span class="ci" :class="r.chc"><BaseIcon :name="r.chi" /></span>{{ r.ch }}
                  </span>
                </td>
                <td><StatusBadge :status="r.st">{{ t(`cabinet.analytics.logStatus.${r.st}`) }}</StatusBadge></td>
                <td style="color: var(--muted)">{{ r.visit }}</td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
    </BaseCard>
  </section>
</template>
