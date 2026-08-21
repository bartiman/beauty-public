<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import BaseButton from '../../components/ui/BaseButton.vue';
import BaseIcon from '../../components/icons/BaseIcon.vue';
import NewVisitModal from './NewVisitModal.vue';
import { fetchSlots } from '../../api/slots.js';
import { extractApiError } from '../../api/errors.js';
import { useAuth } from '../../composables/useAuth.js';

/**
 * Экран «Расписание»: недельная сетка слотов (десктоп/планшет) и список по дням
 * (мобайл). Данные грузятся из GET /api/slots за видимую неделю. Время слотов
 * раскладывается по дню/часу в таймзоне мастера (Intl с timeZone профиля), а не
 * в поясе браузера. Клик по слоту открывает карточку клиента; клик по пустой
 * ячейке или «Новый визит» — модалку создания визита.
 */
const emit = defineEmits(['open-client']);
const { t } = useI18n();
const { state } = useAuth();

/** Ключи дней недели (понедельник первый) для подписей i18n. */
const DOW_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
/** Сокращённые названия месяцев (для подписи недели). */
const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июня', 'июля', 'авг', 'сен', 'окт', 'ноя', 'дек'];
/** Палитра цветов слотов (циклично, стабильно по клиенту). */
const COLORS = ['s-coral', 's-mint', 's-plum', 's-yellow'];
/** Окно часов сетки по умолчанию (расширяется под реальные слоты). */
const DEFAULT_MIN_HOUR = 9;
const DEFAULT_MAX_HOUR = 19;
/**
 * Статусы, занимающие время в календаре (совпадают с ACTIVE_STATUSES backend).
 * Терминальные (cancelled/completed/no_show) по контракту освобождают слот,
 * поэтому в раскладке сетки не участвуют и не блокируют создание новой записи.
 */
const ACTIVE_STATUSES = new Set(['scheduled', 'confirmed']);

/** Таймзона мастера для раскладки времени (фолбэк — пояс браузера). */
const tz = computed(() => state.master?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone);

const weekOffset = ref(0);
const slots = ref([]);
const loading = ref(false);
const loadError = ref('');

const showModal = ref(false);
const modalDate = ref('');
const modalTime = ref('');

/** Полночь-полдень UTC указанной настенной даты — стабильная точка для арифметики дат. */
function ymdToUtcNoon(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12));
}

/** Прибавляет n дней к настенной дате 'YYYY-MM-DD' и возвращает новую дату-строку. */
function addDaysYmd(ymd, n) {
  const dt = ymdToUtcNoon(ymd);
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}

/** Индекс дня недели с понедельника (0=Пн … 6=Вс) для настенной даты. */
function mondayIndex(ymd) {
  return (ymdToUtcNoon(ymd).getUTCDay() + 6) % 7;
}

/** Текущая настенная дата 'YYYY-MM-DD' в таймзоне мастера. */
function todayYmd() {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz.value,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(new Date());
}

/** Разбирает ISO-таймстамп слота на настенные дату/час/минуту в таймзоне мастера. */
function partsInTz(iso) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz.value,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = Object.fromEntries(fmt.formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hour: Number(parts.hour),
    minute: Number(parts.minute),
  };
}

/** Стабильный цвет слота по идентификатору клиента. */
function colorFor(clientId) {
  let acc = 0;
  for (const ch of String(clientId)) acc = (acc + ch.charCodeAt(0)) % COLORS.length;
  return COLORS[acc];
}

/** Понедельник видимой недели 'YYYY-MM-DD' с учётом смещения. */
const weekStart = computed(() => {
  const today = todayYmd();
  return addDaysYmd(today, -mondayIndex(today) + weekOffset.value * 7);
});

/** Семь дней видимой недели для шапки сетки. */
const days = computed(() => {
  const today = todayYmd();
  return DOW_KEYS.map((d, i) => {
    const date = addDaysYmd(weekStart.value, i);
    return { date, d, n: Number(date.slice(8, 10)), today: date === today };
  });
});

/** Подпись видимой недели вида «16 июня — 22 июня». */
const weekLabel = computed(() => {
  const first = days.value[0];
  const last = days.value[6];
  const firstM = MONTHS[Number(first.date.slice(5, 7)) - 1];
  const lastM = MONTHS[Number(last.date.slice(5, 7)) - 1];
  return `${first.n} ${firstM} — ${last.n} ${lastM}`;
});

/** Слоты, разложенные в настенные координаты дня/часа в таймзоне мастера. */
const viewSlots = computed(() =>
  slots.value
    .filter((s) => ACTIVE_STATUSES.has(s.status))
    .map((s) => {
      const start = partsInTz(s.starts_at);
      const di = days.value.findIndex((d) => d.date === start.date);
      if (di === -1) return null; // вне видимой недели (граница диапазона)
      const durationMin = Math.max(
        0,
        Math.round((new Date(s.ends_at).getTime() - new Date(s.starts_at).getTime()) / 60000),
      );
      const endTotal = start.hour * 60 + start.minute + durationMin;
      // span — число часовых строк сетки, занятых слотом: от часа старта до
      // часа окончания (ceil). Считается по реальным границам, а не по
      // длительности — иначе визит 09:30–10:30 (span по длительности = 1) не
      // закрыл бы строку 10:00, и календарь предложил бы пересекающийся слот.
      const endHour = Math.ceil(endTotal / 60);
      return {
        id: s.id,
        clientId: s.client_id,
        di,
        startHour: start.hour,
        startMin: start.minute,
        endHour,
        span: Math.max(1, endHour - start.hour),
        time: `${String(start.hour).padStart(2, '0')}:${String(start.minute).padStart(2, '0')}`,
        name: s.client_name ?? '—',
        svc: s.procedure_name ?? t('cabinet.schedule.noService'),
        color: colorFor(s.client_id),
        status: s.status,
      };
    })
    .filter(Boolean),
);

/** Диапазон часов сетки: дефолт, расширенный под крайние слоты недели. */
const hourRange = computed(() => {
  let min = DEFAULT_MIN_HOUR;
  let max = DEFAULT_MAX_HOUR;
  for (const v of viewSlots.value) {
    if (v.startHour < min) min = v.startHour;
    if (v.endHour > max) max = v.endHour;
  }
  return { min, max: Math.min(23, Math.max(max, min + 1)) };
});

/** Часовые метки левой колонки сетки. */
const hours = computed(() => {
  const out = [];
  for (let h = hourRange.value.min; h <= hourRange.value.max; h += 1) {
    out.push({ h, label: `${String(h).padStart(2, '0')}:00` });
  }
  return out;
});

/** Слоты по ключу «деньИндекс_час» (несколько слотов в одной ячейке — стопкой). */
const slotsByCell = computed(() => {
  const map = new Map();
  for (const v of viewSlots.value) {
    const key = `${v.di}_${v.startHour}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(v);
  }
  return map;
});

/** Ячейки, перекрытые слотом, начавшимся выше (span>1) — пропускаются в раскладке. */
const coveredCells = computed(() => {
  const set = new Set();
  for (const v of viewSlots.value) {
    for (let h = v.startHour + 1; h < v.startHour + v.span; h += 1) {
      set.add(`${v.di}_${h}`);
    }
  }
  return set;
});

/** Плоский список ячеек сетки в порядке отрисовки (auto-flow grid). */
const gridCells = computed(() => {
  const cells = [{ kind: 'corner', key: 'corner' }];
  days.value.forEach((day, di) => cells.push({ kind: 'head', key: `h-${di}`, day }));
  hours.value.forEach(({ h, label }) => {
    cells.push({ kind: 'time', key: `t-${h}`, label });
    days.value.forEach((day, di) => {
      const key = `${di}_${h}`;
      if (coveredCells.value.has(key)) return; // ячейку занял span слота сверху
      const cellSlots = slotsByCell.value.get(key);
      if (cellSlots && cellSlots.length > 0) {
        cells.push({ kind: 'slot', key: `s-${key}`, slots: cellSlots, span: Math.max(...cellSlots.map((s) => s.span)) });
      } else {
        cells.push({ kind: 'empty', key: `e-${key}`, day, hour: label });
      }
    });
  });
  return cells;
});

/** Слоты по дням для мобильного списка (только дни с записями). */
const mobileDays = computed(() =>
  days.value
    .map((day, di) => ({
      day,
      visits: viewSlots.value.filter((v) => v.di === di).sort((a, b) => a.startHour * 60 + a.startMin - (b.startHour * 60 + b.startMin)),
    }))
    .filter((g) => g.visits.length > 0),
);

/** Цвета индикаторов мобильного списка. */
const BAR_COLORS = { 's-coral': '#FF6B6B', 's-mint': '#2DD4BF', 's-plum': '#A855F7', 's-yellow': '#FF9F45' };

/** Монотонный счётчик запросов — против устаревших ответов при быстрой смене недели. */
let loadSeq = 0;

/** Загрузить слоты видимой недели. */
async function load() {
  const seq = ++loadSeq;
  loading.value = true;
  loadError.value = '';
  try {
    const from = weekStart.value;
    const to = addDaysYmd(weekStart.value, 7);
    const rows = await fetchSlots(from, to);
    // Отбрасываем устаревший ответ: неделя уже переключена.
    if (seq !== loadSeq) return;
    slots.value = rows;
  } catch (err) {
    if (seq !== loadSeq) return;
    slots.value = [];
    loadError.value = extractApiError(err).message;
  } finally {
    // Снимаем индикатор только для актуального запроса.
    if (seq === loadSeq) loading.value = false;
  }
}

function prevWeek() {
  weekOffset.value -= 1;
  load();
}
function nextWeek() {
  weekOffset.value += 1;
  load();
}

/** Открыть модалку нового визита (опционально с предзаполненной ячейкой). */
function openNewVisit(date = '', hourLabel = '') {
  modalDate.value = date;
  modalTime.value = hourLabel;
  showModal.value = true;
}

/** Визит создан: закрыть модалку и перезагрузить неделю. */
function onCreated() {
  showModal.value = false;
  load();
}

onMounted(load);

// Смена таймзоны мастера (в настройках) меняет границы from/to, которые backend
// трактует в текущей таймзоне, — перезагружаем слоты, иначе видимая неделя
// останется на данных старого диапазона (пограничные записи разъедутся).
// Следим именно за таймзоной профиля и только между двумя залогиненными
// состояниями: при выходе (timezone → undefined) перезагрузку не делаем, иначе
// ушёл бы запрос без сессии (401).
watch(
  () => state.master?.timezone,
  (next, prev) => {
    if (next && prev && next !== prev) load();
  },
);
</script>

<template>
  <section class="screen" aria-labelledby="cal-h">
    <div class="page-head">
      <div>
        <h1 id="cal-h">{{ t('cabinet.schedule.title') }}</h1>
        <p class="sub">{{ weekLabel }}</p>
      </div>
      <BaseButton icon="i-plus" @click="openNewVisit()">
        {{ t('cabinet.schedule.newVisit') }}
      </BaseButton>
    </div>

    <div class="cal-toolbar">
      <div class="weeknav">
        <button :aria-label="t('cabinet.schedule.prevWeek')" @click="prevWeek">
          <BaseIcon name="i-arrow-l" />
        </button>
        <span class="wk">{{ weekLabel }}</span>
        <button :aria-label="t('cabinet.schedule.nextWeek')" @click="nextWeek">
          <BaseIcon name="i-arrow-r" />
        </button>
      </div>
      <div class="spacer" />
    </div>

    <p v-if="loading" class="an-state" role="status">{{ t('cabinet.schedule.loading') }}</p>
    <p v-else-if="loadError" class="an-state an-error" role="alert">{{ loadError }}</p>
    <p v-else-if="viewSlots.length === 0" class="an-state">{{ t('cabinet.schedule.empty') }}</p>

    <!-- сетка недели (десктоп/планшет) -->
    <div v-show="!loading && !loadError" class="calendar">
      <div class="cal-scroll">
        <div class="cal-grid">
          <template v-for="cell in gridCells" :key="cell.key">
            <div v-if="cell.kind === 'corner'" class="cal-head corner" />
            <div v-else-if="cell.kind === 'head'" class="cal-head cell" :class="{ today: cell.day.today }">
              <div class="d">{{ t(`cabinet.days.short.${cell.day.d}`) }}</div>
              <div class="n">{{ cell.day.n }}</div>
            </div>
            <div v-else-if="cell.kind === 'time'" class="cell col-time">{{ cell.label }}</div>
            <div v-else-if="cell.kind === 'slot'" class="cell" :style="{ gridRow: `span ${cell.span}` }">
              <div class="slot-wrap">
                <button
                  v-for="v in cell.slots"
                  :key="v.id"
                  class="slot"
                  :class="v.color"
                  :aria-label="t('cabinet.schedule.slotAria', { name: v.name, service: v.svc, time: v.time })"
                  @click="emit('open-client', v.clientId)"
                >
                  <span class="pin" />
                  <span class="t">{{ v.time }}</span>
                  <span class="nm">{{ v.name }}</span>
                  <span class="sv">{{ v.svc }}</span>
                </button>
              </div>
            </div>
            <div v-else class="cell">
              <button
                class="empty-slot"
                :aria-label="t('cabinet.schedule.emptyAria', { day: t(`cabinet.days.short.${cell.day.d}`), time: cell.hour })"
                @click="openNewVisit(cell.day.date, cell.hour)"
              >
                <BaseIcon name="i-plus" />
              </button>
            </div>
          </template>
        </div>
      </div>
    </div>

    <!-- список по дням (мобайл) -->
    <div v-show="!loading && !loadError" class="cal-mobile">
      <div v-for="group in mobileDays" :key="group.day.date" class="day-group">
        <h3>
          <span class="dnum">{{ group.day.n }}</span>
          {{ t(`cabinet.days.full.${group.day.d}`) }}
        </h3>
        <button
          v-for="v in group.visits"
          :key="v.id"
          class="mslot"
          @click="emit('open-client', v.clientId)"
        >
          <span class="tcol"><span class="tt">{{ v.time }}</span></span>
          <span class="bar" :style="{ background: BAR_COLORS[v.color] }" />
          <span class="info">
            <span class="nm">{{ v.name }}</span>
            <span class="sv">{{ v.svc }}</span>
          </span>
        </button>
      </div>
    </div>

    <NewVisitModal
      v-if="showModal"
      :initial-date="modalDate"
      :initial-time="modalTime"
      @close="showModal = false"
      @created="onCreated"
    />
  </section>
</template>
