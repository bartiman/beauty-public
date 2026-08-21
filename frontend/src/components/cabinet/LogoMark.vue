<script setup>
/**
 * Знак логотипа «Не забыл» (колокольчик + капля-бьюти + мятный звон) и словесная
 * часть. Перенесён из эталона concept-2. id градиента уникален на инстанс,
 * чтобы при нескольких логотипах на странице не было конфликта SVG-ссылок.
 *
 * Prop `white` включает белую версию знака и подписи — для размещения на
 * цветном фоне (арт-панель экрана входа).
 */
import { useId } from 'vue';

defineProps({
  /** Белая версия логотипа для цветного фона. */
  white: { type: Boolean, default: false },
});

const gradId = `nzBell-${useId()}`;
</script>

<template>
  <span class="logo" :class="{ 'logo-white': white }" aria-label="Не забыл">
    <span class="logo-mark">
      <svg viewBox="0 0 48 48" width="42" height="42" fill="none" aria-hidden="true">
        <defs>
          <linearGradient :id="gradId" x1="10" y1="6" x2="38" y2="34" gradientUnits="userSpaceOnUse">
            <stop stop-color="#FF6B6B" />
            <stop offset="1" stop-color="#FF9F45" />
          </linearGradient>
        </defs>
        <template v-if="white">
          <path d="M24 7c6.4 0 11 4.8 11 11.5 0 6.5 1.6 9.2 3.4 11.2.9 1 .3 2.8-1.4 2.8H11c-1.7 0-2.3-1.8-1.4-2.8 1.8-2 3.4-4.7 3.4-11.2C13 11.8 17.6 7 24 7Z" fill="#fff" opacity=".95" />
          <path d="M20.5 38a3.6 3.6 0 0 0 7 0Z" fill="#fff" />
          <path d="M24 14.5c2.6 2.4 4 4.6 4 6.8a4 4 0 1 1-8 0c0-2.2 1.4-4.4 4-6.8Z" fill="#FF6B6B" />
          <circle cx="35.5" cy="9.5" r="3" fill="#2DD4BF" />
        </template>
        <template v-else>
          <path d="M24 7c6.4 0 11 4.8 11 11.5 0 6.5 1.6 9.2 3.4 11.2.9 1 .3 2.8-1.4 2.8H11c-1.7 0-2.3-1.8-1.4-2.8 1.8-2 3.4-4.7 3.4-11.2C13 11.8 17.6 7 24 7Z" :fill="`url(#${gradId})`" />
          <path d="M20.5 38a3.6 3.6 0 0 0 7 0Z" :fill="`url(#${gradId})`" />
          <path d="M24 14.5c2.6 2.4 4 4.6 4 6.8a4 4 0 1 1-8 0c0-2.2 1.4-4.4 4-6.8Z" fill="#fff" opacity=".92" />
          <circle cx="35.5" cy="9.5" r="3" fill="#2DD4BF" />
        </template>
      </svg>
    </span>
    <span class="logo-word">Не&nbsp;<b>забыл</b></span>
  </span>
</template>
