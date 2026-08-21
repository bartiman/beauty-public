<script setup>
import BaseIcon from '../icons/BaseIcon.vue';

/**
 * Кнопка кабинета. Варианты и размер соответствуют дизайн-системе concept-2.
 * Иконка задаётся через prop `icon` (имя символа спрайта), подпись — слотом.
 */
defineProps({
  /** Визуальный вариант: primary | ghost | soft | danger. */
  variant: { type: String, default: 'primary' },
  /** Размер: md (по умолчанию) | sm. */
  size: { type: String, default: 'md' },
  /** Имя иконки из спрайта (необязательно). */
  icon: { type: String, default: '' },
  /** Тип нативной кнопки. */
  type: { type: String, default: 'button' },
});
</script>

<template>
  <button
    :type="type"
    class="btn"
    :class="[`btn-${variant}`, { 'btn-sm': size === 'sm' }]"
  >
    <BaseIcon v-if="icon" :name="icon" />
    <slot />
  </button>
</template>
