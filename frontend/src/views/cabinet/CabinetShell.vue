<script setup>
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import IconSprite from '../../components/icons/IconSprite.vue';
import BaseIcon from '../../components/icons/BaseIcon.vue';
import LogoMark from '../../components/cabinet/LogoMark.vue';
import ScheduleScreen from './ScheduleScreen.vue';
import ClientCardScreen from './ClientCardScreen.vue';
import CascadeScreen from './CascadeScreen.vue';
import AnalyticsScreen from './AnalyticsScreen.vue';
import SettingsModal from './SettingsModal.vue';
import { useAuth } from '../../composables/useAuth.js';

/**
 * Оболочка кабинета мастера: десктоп-навигация, мобильный нижний таб-бар и
 * переключение четырёх экранов. Маршрутизация локальная (без vue-router).
 * Профиль мастера берётся из общего состояния авторизации; выход гасит сессию
 * на backend. Открытие карточки клиента происходит по client_id (из слота
 * расписания); сама карточка грузит данные клиента с API.
 */
const { t } = useI18n();
const emit = defineEmits(['logout']);
const { state, logout } = useAuth();

const SCREENS = {
  schedule: ScheduleScreen,
  client: ClientCardScreen,
  cascade: CascadeScreen,
  analytics: AnalyticsScreen,
};

/** Пункты навигации (порядок общий для десктопа и таб-бара). */
const NAV = [
  { key: 'schedule', icon: 'i-cal', navKey: 'cabinet.nav.schedule', tabKey: 'cabinet.tab.schedule' },
  { key: 'client', icon: 'i-user', navKey: 'cabinet.nav.client', tabKey: 'cabinet.tab.client' },
  { key: 'cascade', icon: 'i-bell', navKey: 'cabinet.nav.cascade', tabKey: 'cabinet.tab.cascade' },
  { key: 'analytics', icon: 'i-chart', navKey: 'cabinet.nav.analytics', tabKey: 'cabinet.tab.analytics' },
];

const active = ref('schedule');
/** Идентификатор клиента, чья карточка открыта (или null — нет выбранного). */
const selectedClientId = ref(null);
const settingsOpen = ref(false);

/** Имя мастера для шапки (или нейтральная подпись, пока профиль не загружен). */
const masterName = computed(() => state.master?.name ?? '');

/** Инициалы мастера для аватара (до двух букв из имени). */
const masterInitials = computed(() => {
  const parts = (state.master?.name ?? '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '—';
  const letters = parts.slice(0, 2).map((p) => p[0].toUpperCase());
  return letters.join('');
});

/** Переключить активный экран и прокрутить наверх. */
function go(key) {
  active.value = key;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/** Открыть карточку клиента по идентификатору. */
function openClient(clientId) {
  selectedClientId.value = clientId;
  go('client');
}

/** Выход из кабинета: гасим сессию на backend и в любом случае возвращаемся ко
 * входу — даже если запрос logout упал по сети, пользователь не должен застрять
 * в кабинете с уже очищенным профилем. */
async function onLogout() {
  try {
    await logout();
  } finally {
    emit('logout');
  }
}
</script>

<template>
  <div class="nz-app">
    <IconSprite />
    <div class="blobs" aria-hidden="true">
      <span class="blob b1" /><span class="blob b2" /><span class="blob b3" />
    </div>

    <header class="topbar">
      <div class="topbar-in">
        <LogoMark />

        <nav class="mainnav" :aria-label="t('cabinet.nav.aria')">
          <button
            v-for="item in NAV"
            :key="item.key"
            class="navlink"
            :class="{ active: active === item.key }"
            @click="go(item.key)"
          >
            <BaseIcon :name="item.icon" />{{ t(item.navKey) }}
          </button>
        </nav>

        <button class="who who-btn" :title="t('cabinet.settings.open')" @click="settingsOpen = true">
          <b>{{ masterName }}</b><span>{{ t('cabinet.role') }}</span>
        </button>
        <button class="avatar avatar-btn" :aria-label="t('cabinet.settings.open')" @click="settingsOpen = true">
          {{ masterInitials }}
        </button>
        <button class="navlink" :aria-label="t('cabinet.logout')" :title="t('cabinet.logoutShort')" style="margin: 0; padding: 11px" @click="onLogout">
          <BaseIcon name="i-logout" />
        </button>
      </div>
    </header>

    <main id="main" class="screens">
      <component
        :is="SCREENS[active]"
        :client-id="active === 'client' ? selectedClientId : undefined"
        @open-client="openClient"
        @back="go('schedule')"
      />
    </main>

    <nav class="tabbar" :aria-label="t('cabinet.tab.aria')">
      <div class="tabbar-in">
        <button
          v-for="item in NAV"
          :key="item.key"
          class="tab"
          :class="{ active: active === item.key }"
          @click="go(item.key)"
        >
          <span class="tab-ic"><BaseIcon :name="item.icon" /></span>{{ t(item.tabKey) }}
        </button>
      </div>
    </nav>

    <SettingsModal v-if="settingsOpen" @close="settingsOpen = false" />
  </div>
</template>
