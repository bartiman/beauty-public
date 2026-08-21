<script setup>
/**
 * Иконка из общего SVG-спрайта (IconSprite). Размер задаётся через CSS
 * (width/height у родителя или класс), цвет наследуется currentColor.
 */
defineProps({
  /** Идентификатор символа в спрайте, например 'i-cal'. */
  name: { type: String, required: true },
});
</script>

<template>
  <svg aria-hidden="true" focusable="false"><use :href="`#${name}`" /></svg>
</template>

<style scoped>
svg {
  width: 1em;
  height: 1em;
  display: inline-block;
  vertical-align: middle;
}
</style>
