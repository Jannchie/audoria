<script setup lang="ts">
defineProps<{
  size?: number | string
}>()
</script>

<template>
  <!-- Five round-capped bars in the current text colour: the same shape as the
       waveform progress bar, so the mark needs no colour of its own. -->
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2.5"
    stroke-linecap="round"
    :width="size ?? 32"
    :height="size ?? 32"
    aria-hidden="true"
  >
    <path d="M4 10v4M8 6.5v11M12 3.5v17M16 7.5v9M20 10.5v3" />
  </svg>
</template>
