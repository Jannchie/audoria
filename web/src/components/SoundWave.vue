<script setup lang="ts">
// The "now playing" mark: three small bars in the row's `--c` (the current
// track's colour when the row sets none), moving while audio plays.
defineProps<{
  playing?: boolean
}>()
</script>

<template>
  <span
    class="sound-wave"
    :class="{ 'sound-wave--playing': playing }"
    aria-hidden="true"
  >
    <i /><i /><i />
  </span>
</template>

<style scoped>
.sound-wave {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  gap: 2px;
  width: 0.875rem;
  height: 0.75rem;
}

.sound-wave > i {
  width: 2px;
  height: 100%;
  border-radius: var(--radius-full);
  background: var(--c, var(--track-c));
  transform: scaleY(0.35);
}

.sound-wave > i:nth-child(2) {
  transform: scaleY(0.8);
}

.sound-wave > i:nth-child(3) {
  transform: scaleY(0.55);
}

.sound-wave--playing > i {
  animation: sound-wave-beat 900ms ease-in-out infinite;
}

.sound-wave--playing > i:nth-child(2) {
  animation-duration: 720ms;
  animation-delay: -240ms;
}

.sound-wave--playing > i:nth-child(3) {
  animation-duration: 1080ms;
  animation-delay: -520ms;
}

@keyframes sound-wave-beat {
  0%, 100% { transform: scaleY(0.3); }
  40% { transform: scaleY(1); }
  70% { transform: scaleY(0.55); }
}
</style>
