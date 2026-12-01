<script setup lang="ts">
import { useElementSize } from '@vueuse/core'
import { computed, ref } from 'vue'
import { useWaveform } from '../composables/useWaveform'
import { resampleLevels } from '../utils/waveform'

// The picture of a progress bar: a row of thin round-capped bars, as tall as
// the track is loud at that point, the played part lit. It only draws;
// <WaveformProgress> adds seeking.
const props = withDefaults(defineProps<{
  /** Whose waveform to draw. Without one the bars keep a neutral shape. */
  trackId?: string | null
  /** Played share, 0–1. */
  progress: number
  /** Pointer position, 0–1, while it hovers the bar; null otherwise. */
  hover?: number | null
  /** Track length in seconds, when known: very long tracks are not measured. */
  duration?: number | null
  /** Whether the audio may be fetched to measure the real levels (see useWaveform). */
  load?: boolean
  /** Bar width and the space between bars, in px. */
  barWidth?: number
  gap?: number
}>(), {
  trackId: null,
  hover: null,
  duration: null,
  load: true,
  barWidth: 2,
  gap: 2,
})

const root = ref<HTMLElement | null>(null)
const { width } = useElementSize(root)
const { levels } = useWaveform(() => props.trackId, {
  load: () => props.load,
  duration: () => props.duration,
})

const count = computed(() => Math.max(0, Math.floor((width.value + props.gap) / (props.barWidth + props.gap))))
const heights = computed(() => resampleLevels(levels.value, count.value).map(level => `${Math.round(level * 100)}%`))

const layers = ['', 'played', 'hover'] as const

function percent(ratio: number): string {
  return `${Math.min(100, Math.max(0, ratio * 100))}%`
}

// Only these change while a track plays, so the bars themselves are left alone.
const rootStyle = computed(() => {
  const hover = props.hover
  return {
    '--wave-bar': `${props.barWidth}px`,
    '--wave-p': percent(props.progress),
    '--wave-from': percent(hover === null ? 0 : Math.min(hover, props.progress)),
    '--wave-to': percent(hover === null ? 0 : Math.max(hover, props.progress)),
  }
})
</script>

<template>
  <div
    ref="root"
    class="wave"
    :class="{
      'wave--hover': hover !== null,
      'wave--hover-back': hover !== null && hover < progress,
    }"
    :style="rootStyle"
    aria-hidden="true"
  >
    <!-- The same bars three times, told apart by colour and clip: at rest, played,
         and between the playhead and the pointer (what a click would add or take back). -->
    <div
      v-for="layer in layers"
      :key="layer"
      v-memo="[heights]"
      class="wave__layer"
      :class="layer && `wave__layer--${layer}`"
    >
      <i
        v-for="(height, index) in heights"
        :key="index"
        :style="{ height }"
      />
    </div>
  </div>
</template>

<style scoped>
/* Colours can be set from outside: --wave-rest, --wave-played, --wave-ahead, --wave-behind. */
.wave {
  position: relative;
  width: 100%;
  height: 100%;
  min-width: 0;
}

.wave__layer {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--wave-rest, var(--line-3));
}

.wave__layer > i {
  flex: 0 0 var(--wave-bar);
  min-height: var(--wave-bar);
  border-radius: var(--radius-full);
  background: currentColor;
  /* Placeholder to measured levels, one track to the next. */
  transition: height 320ms var(--ease);
}

.wave__layer--played {
  color: var(--wave-played, color-mix(in oklab, var(--track-c) 20%, var(--text)));
  clip-path: inset(0 calc(100% - var(--wave-p)) 0 0);
  transition: color var(--duration-base) var(--ease);
}

.wave__layer--hover {
  display: none;
  color: var(--wave-ahead, #5f5f69);
  clip-path: inset(0 calc(100% - var(--wave-to)) 0 var(--wave-from));
}

.wave--hover .wave__layer--hover {
  display: flex;
}

.wave--hover-back .wave__layer--hover {
  color: var(--wave-behind, #8e8e98);
}
</style>
