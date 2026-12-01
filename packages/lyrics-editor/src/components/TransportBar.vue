<script setup lang="ts">
import { computed, ref } from 'vue'
import { cueStart } from '../core/index.js'
import { useSession } from '../session.js'
import { formatTimecode } from '../time.js'

// Kept apart from the editor shell: it follows the playhead every frame, and on its own it
// re-renders alone.

const RATES = [0.5, 0.75, 1, 1.25]

const session = useSession()
const { doc, now, playing, duration, rate, t } = session

const scrub = ref<HTMLElement | null>(null)

function seekFromPointer(event: PointerEvent): void {
  const rect = scrub.value!.getBoundingClientRect()
  session.seek(Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * duration.value)
}
function onScrubDown(event: PointerEvent): void {
  scrub.value?.setPointerCapture(event.pointerId)
  seekFromPointer(event)
}
function onScrubMove(event: PointerEvent): void {
  if (scrub.value?.hasPointerCapture(event.pointerId)) {
    seekFromPointer(event)
  }
}

const lineMarks = computed(() => duration.value > 0
  ? doc.value.cues.flatMap((cue) => {
      const start = cueStart(cue)
      return start === undefined || cue.words.length === 0 ? [] : [start / duration.value * 100]
    })
  : [])
</script>

<template>
  <footer class="tb">
    <button
      type="button"
      class="tb-play"
      :aria-label="playing ? t.pause : t.play"
      @click="session.togglePlay()"
    >
      <svg
        v-if="playing"
        viewBox="1.25 1.25 21.5 21.5"
        aria-hidden="true"
      ><path d="M11.25 17A2.75 2.75 0 018.53 19.75 2.75 2.75 0 015.75 17V7A2.75 2.75 0 018.47 4.25 2.75 2.75 0 0111.25 7V17zm7 0a2.75 2.75 0 01-2.72 2.75A2.75 2.75 0 0112.75 17V7a2.75 2.75 0 012.72-2.75A2.75 2.75 0 0118.25 7V17z" /></svg>
      <svg
        v-else
        viewBox="1.25 1.25 21.5 21.5"
        aria-hidden="true"
      ><path d="M7.75 7a1.91 1.91 0 012.86-1.65l8.66 5a1.91 1.91 0 010 3.3l-8.66 5A1.91 1.91 0 017.75 17V7z" /></svg>
    </button>
    <span class="tb-clock lte-timecode">{{ formatTimecode(now) }}</span>
    <div
      ref="scrub"
      class="tb-scrub"
      @pointerdown="onScrubDown"
      @pointermove="onScrubMove"
    >
      <span
        v-for="(mark, i) in lineMarks"
        :key="i"
        class="tb-mark"
        :style="{ left: `${mark}%` }"
      />
      <span
        class="tb-fill"
        :style="{ width: `${duration ? now / duration * 100 : 0}%` }"
      />
    </div>
    <span class="tb-clock tb-clock--total lte-timecode">{{ formatTimecode(duration) }}</span>
    <div
      class="tb-rates"
      role="group"
      :aria-label="t.rate"
    >
      <button
        v-for="value in RATES"
        :key="value"
        type="button"
        class="tb-rate"
        :aria-pressed="rate === value"
        @click="session.setRate(value)"
      >
        {{ value }}×
      </button>
    </div>
  </footer>
</template>

<style scoped>
/* The editor's foot, ruled off from the stage above it. */
.tb {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  padding: 0.5rem var(--lte-pad);
  border-top: 1px solid var(--lte-line);
}
/* Round, and filled a step up rather than light: the light button is each stage's own action. */
.tb-play {
  display: grid;
  flex: none;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: var(--lte-raised);
  color: var(--lte-text);
  transition: background-color var(--lte-fast) var(--lte-ease);
}
.tb-play:hover {
  background: var(--lte-line-hi);
}
.tb-play svg {
  width: 1rem;
  height: 1rem;
  fill: currentColor;
}
.tb-clock {
  min-width: 8.5ch;
  font-size: 0.875rem;
}
.tb-clock--total {
  min-width: 0;
  color: var(--lte-faint);
  font-size: 0.75rem;
}
.tb-scrub {
  position: relative;
  flex: 1;
  height: 1.75rem;
  cursor: pointer;
  touch-action: none;
}
.tb-scrub::before {
  content: '';
  position: absolute;
  inset: 50% 0 auto;
  height: 4px;
  margin-top: -2px;
  border-radius: var(--lte-radius-full);
  background: var(--lte-raised);
}
.tb-fill {
  position: absolute;
  top: 50%;
  left: 0;
  /* Never shorter than its own round end. */
  min-width: 4px;
  height: 4px;
  margin-top: -2px;
  border-radius: var(--lte-radius-full);
  background: var(--lte-accent);
  pointer-events: none;
}
/* The thumb. */
.tb-fill::after {
  content: '';
  position: absolute;
  top: 50%;
  right: -6px;
  width: 12px;
  height: 12px;
  margin-top: -6px;
  border-radius: 50%;
  background: var(--lte-accent);
}
/* Where each line starts: ticks over the track. */
.tb-mark {
  position: absolute;
  bottom: calc(50% + 5px);
  width: 2px;
  height: 4px;
  margin-left: -1px;
  border-radius: var(--lte-radius-full);
  background: var(--lte-line-hi);
  pointer-events: none;
}
/* A segmented control: the rate in use is a filled block in its well. */
.tb-rates {
  display: flex;
  flex: none;
  gap: 2px;
  padding: 2px;
  border-radius: var(--lte-radius);
  background: var(--lte-panel);
}
.tb-rate {
  height: 1.375rem;
  padding: 0 0.5rem;
  border: none;
  border-radius: var(--lte-radius-sm);
  background: none;
  color: var(--lte-muted);
  font-size: 0.75rem;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  transition:
    background-color var(--lte-fast) var(--lte-ease),
    color var(--lte-fast) var(--lte-ease);
}
.tb-rate:hover {
  color: var(--lte-text);
}
.tb-rate:focus-visible {
  outline-offset: -2px;
}
.tb-rate[aria-pressed='true'] {
  background: var(--lte-raised);
  color: var(--lte-text);
}

@media (pointer: coarse) {
  .tb-play {
    width: 2.75rem;
    height: 2.75rem;
  }
}

@media (max-width: 720px) {
  .tb-clock--total,
  .tb-rates {
    display: none;
  }
}
</style>
