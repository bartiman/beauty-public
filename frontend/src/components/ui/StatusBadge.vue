<script setup>
/**
 * Бейдж статуса с цветной точкой. Цвет определяется ключом статуса:
 * ok (зелёный), wait (янтарный), err (красный) — по дизайн-системе concept-2.
 */
defineProps({
  /** Ключ статуса: ok | wait | err. */
  status: { type: String, default: 'ok' },
});
</script>

<template>
  <span class="badge" :class="`b-${status}`">
    <span class="dot" />
    <slot />
  </span>
</template>
