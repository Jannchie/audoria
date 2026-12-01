<script setup lang="ts">
// A thin track. It is as wide as its parent makes it.
defineProps<{
  /** 0 to 100, or `null` while the amount of work is not known. */
  percent: number | null
}>()
</script>

<template>
  <span
    class="progress-bar"
    role="progressbar"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-valuenow="percent ?? undefined"
  >
    <span
      class="progress-bar__fill"
      :class="{ 'progress-bar__fill--indeterminate': percent === null }"
      :style="{ width: `${percent ?? 35}%` }"
    />
  </span>
</template>

<style scoped>
.progress-bar {
  display: block;
  height: 4px;
  overflow: hidden;
  border-radius: var(--radius-full);
  background: var(--groove);
}

.progress-bar__fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  transition: width var(--duration-base) var(--ease);
}

/* With no percentage to show, a third of the track slides across it. */
.progress-bar__fill--indeterminate {
  animation: progress-bar-slide 1.4s linear infinite;
}

@keyframes progress-bar-slide {
  from {
    transform: translateX(-100%);
  }

  to {
    transform: translateX(300%);
  }
}
</style>
