<script setup>
/**
 * Общая оболочка экранов авторизации (вход, восстановление, сброс пароля).
 * Монтирует корень дизайн-системы кабинета (.nz-app) с токенами, спрайтом
 * иконок и фоновыми «блобами». Содержимое конкретного экрана — через слот.
 *
 * В каждый момент времени смонтирован только один auth-экран, поэтому дубля
 * спрайта иконок с кабинетом не возникает.
 */
import IconSprite from '../../components/icons/IconSprite.vue';
</script>

<template>
  <div class="nz-app">
    <IconSprite />
    <div class="blobs" aria-hidden="true">
      <span class="blob b1" /><span class="blob b2" /><span class="blob b3" />
    </div>
    <slot />
  </div>
</template>
