<script setup lang="ts">
import { computed } from 'vue'
import { useSession } from '../session.js'

const session = useSession()
const { vocalsState, vocalsProgress, showVocals, t } = session

const label = computed(() => {
  const progress = vocalsProgress.value
  switch (vocalsState.value) {
    case 'loading': {
      return t.value.vocalsLoading
    }
    case 'separating': {
      return progress
        ? `${progress.phase === 'model' ? t.value.vocalsDownloading : t.value.vocalsSeparating} ${Math.round(progress.fraction * 100)}%`
        : t.value.vocalsSeparating
    }
    case 'ready': {
      return t.value.vocalsReady
    }
    case 'failed': {
      return t.value.vocalsFailed
    }
    default: {
      return t.value.vocalsSeparate
    }
  }
})

const busy = computed(() => vocalsState.value === 'loading' || vocalsState.value === 'separating')

function onClick(): void {
  if (vocalsState.value === 'ready') {
    showVocals.value = !showVocals.value
  }
  else {
    session.separateVocals()
  }
}
</script>

<template>
  <button
    v-if="vocalsState !== 'unavailable'"
    type="button"
    class="vc"
    :class="{
      'vc--on': vocalsState === 'ready' && showVocals,
      'vc--busy': busy,
      'vc--failed': vocalsState === 'failed',
    }"
    :disabled="busy"
    :title="vocalsState === 'ready' ? t.vocalsToggleHint : (session.vocalsError.value || t.vocalsSeparateHint)"
    :aria-pressed="vocalsState === 'ready' ? showVocals : undefined"
    @click="onClick"
  >
    <span
      class="vc-light"
      :style="vocalsProgress ? { '--p': vocalsProgress.fraction } : undefined"
    />
    {{ label }}
  </button>
</template>

<style scoped>
.vc {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.4375rem;
  height: 1.75rem;
  padding: 0 0.625rem;
  border: none;
  border-radius: var(--lte-radius);
  background: var(--lte-panel);
  color: var(--lte-muted);
  font-size: 0.8125rem;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  transition:
    background-color var(--lte-fast) var(--lte-ease),
    color var(--lte-fast) var(--lte-ease);
}
.vc:hover:not(:disabled) {
  background: var(--lte-hover);
  color: var(--lte-text);
}
/* Still readable while it reports progress. */
.vc:disabled {
  cursor: progress;
  opacity: 1;
}
/* The vocals' light: a dot, dim until they are shown, that fills round as they are separated. */
.vc-light {
  flex: none;
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 50%;
  background: var(--lte-line-hi);
}
/* Shown: the button takes the vocals' colour, as their waveform does. */
.vc--on,
.vc--on:hover:not(:disabled) {
  background: var(--lte-word-soft);
  color: var(--lte-word);
}
.vc--on:hover:not(:disabled) {
  background: color-mix(in srgb, var(--lte-word) 22%, transparent);
}
.vc--on .vc-light {
  background: var(--lte-word);
}
.vc--busy .vc-light {
  width: 0.625rem;
  height: 0.625rem;
  background: conic-gradient(var(--lte-word) calc(var(--p, 0) * 1turn), var(--lte-line-hi) 0);
}
.vc--failed {
  color: var(--lte-danger);
}
.vc--failed .vc-light {
  background: var(--lte-danger);
}

@media (pointer: coarse) {
  .vc {
    height: 2.5rem;
    padding: 0 0.875rem;
  }
}
</style>
