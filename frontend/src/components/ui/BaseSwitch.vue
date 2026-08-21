<script setup>
/**
 * Тумблер вкл/выкл с двусторонним связыванием через v-model.
 * Доступная подпись передаётся prop `label` (озвучивается скринридером).
 */
const model = defineModel({ type: Boolean });

defineProps({
  /** Доступное имя элемента управления (aria-label). */
  label: { type: String, default: '' },
});
</script>

<template>
  <label class="switch">
    <input v-model="model" type="checkbox" :aria-label="label" />
    <span class="track" />
  </label>
</template>
