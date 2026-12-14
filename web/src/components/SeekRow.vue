<script setup lang="ts">
import type { LyricLine } from '../composables/useLyrics'
import { computed, ref } from 'vue'
import { findLyricLineAtTime } from '../composables/useLyrics'
import { usePlaybackControls } from '../composables/usePlaybackControls'
import { usePlayerState } from '../composables/usePlayerState'
import { formatPlaybackTime } from '../utils/audio'
import WaveformProgress from './WaveformProgress.vue'

// The seek bar of the current track with its two times: where playback is and
// how long the track runs. It reads the player itself, so wherever it is put
// it shows and moves the same playback. The bar's height comes from outside,
// as --wave-h on this element.
const props = withDefaults(defineProps<{
  /**
   * Where the times go.
   * - `beside`: at the two ends of the bar, in the wide shell only. On a phone
   *   the row is the bar alone: there is no room beside it.
   * - `below`: under the two ends of the bar.
   */
  times?: 'beside' | 'below'
  /** The current track's lyric lines, for the lyric under the pointer. */
  lines?: LyricLine[] | null
  /** Whether touching the bar seeks, or only dragging it sideways. */
  tapToSeek?: boolean
}>(), {
  times: 'beside',
  lines: null,
  tapToSeek: true,
})

const { currentTime, duration } = usePlayerState()
const { resolvedCurrentTrackId, seekTo } = usePlaybackControls()

// The position under the pointer while the bar is dragged. Kept here, one per
// row, because a drag belongs to the bar it happens on: the time beside that
// bar follows the pointer, the other row keeps showing playback.
const scrubTime = ref<number | null>(null)

const shownTime = computed(() => scrubTime.value ?? currentTime.value)

function lyricAt(seconds: number): string | null {
  return findLyricLineAtTime(props.lines, seconds)?.text || null
}
</script>

<template>
  <div
    class="seek-row"
    :class="`seek-row--${times}`"
  >
    <span class="seek-row__time seek-row__time--now">{{ formatPlaybackTime(shownTime) }}</span>
    <WaveformProgress
      class="seek-row__wave"
      :track-id="resolvedCurrentTrackId"
      :current-time="currentTime"
      :duration="duration"
      :lyric-at="lyricAt"
      :tap-to-seek="tapToSeek"
      @seek="seekTo"
      @scrub="scrubTime = $event"
    />
    <span class="seek-row__time seek-row__time--total">{{ formatPlaybackTime(duration) }}</span>
  </div>
</template>

<style scoped>
.seek-row__time {
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

/* ── Times beside the bar ── */
.seek-row--beside {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.seek-row--beside .seek-row__wave {
  flex: 1;
}

/* A fixed width, each time set against the bar, so the bar does not move as
   the digits change. */
.seek-row--beside .seek-row__time {
  flex: 0 0 2.5rem;
  text-align: right;
}

.seek-row--beside .seek-row__time--total {
  text-align: left;
}

@media (--phone) {
  .seek-row--beside .seek-row__time {
    display: none;
  }
}

/* ── Times under the ends of the bar ── */
.seek-row--below {
  display: grid;
  grid-template:
    'wave wave' auto
    'now total' auto / 1fr 1fr;
  row-gap: 0.375rem;
}

.seek-row--below .seek-row__wave {
  grid-area: wave;
}

.seek-row--below .seek-row__time--now {
  grid-area: now;
}

.seek-row--below .seek-row__time--total {
  grid-area: total;
  text-align: right;
}
</style>
