<script setup lang="ts">
defineProps<{
  icon: string
  active?: boolean
  disabled?: boolean
  ariaLabel?: string
  /** `primary` is the light filled key, `filled` a quiet filled one; default has no fill until hovered. */
  tone?: 'primary' | 'filled' | 'ghost'
  size?: 'sm' | 'md' | 'lg'
  /** A circle instead of a rounded square: the play key. */
  round?: boolean
}>()
</script>

<template>
  <button
    class="icon-btn"
    :class="{
      'icon-btn--sm': size === 'sm',
      'icon-btn--lg': size === 'lg',
      'icon-btn--primary': tone === 'primary',
      'icon-btn--filled': tone === 'filled',
      'icon-btn--round': round,
      'is-active': active,
    }"
    :aria-label="ariaLabel"
    :disabled="disabled"
    type="button"
  >
    <span
      :class="icon"
      aria-hidden="true"
    />
    <slot />
  </button>
</template>
