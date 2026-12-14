<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatPlaybackTime } from '../utils/audio'
import ProgressPreviewTooltip from './ProgressPreviewTooltip.vue'
import WaveformBars from './WaveformBars.vue'

// The seek bar: the track's waveform, played part lit. Click or drag to seek,
// hover for the time (and lyric) under the pointer, arrow keys to step.
// It owns no playback state: it reports where the user wants to go.
const props = withDefaults(defineProps<{
  /** Whose waveform to draw. */
  trackId?: string | null
  /** Seconds. */
  currentTime: number
  duration: number
  /** The lyric line sung at a position, shown in the hover tooltip. */
  lyricAt?: (seconds: number) => string | null | undefined
  /** Bar width and the space between bars, in px. */
  barWidth?: number
  gap?: number
  /**
   * Whether a finger seeks by touching the bar. When false, a touch seeks only
   * once it has moved sideways, so a tap on its way elsewhere leaves the song
   * alone. A mouse always seeks on a click.
   */
  tapToSeek?: boolean
}>(), {
  trackId: null,
  lyricAt: undefined,
  barWidth: 2,
  gap: 2,
  tapToSeek: true,
})

const emit = defineEmits<{
  /** The user chose a position: a click, the end of a drag, or a key. */
  seek: [seconds: number]
  /** The position under the pointer while dragging, null when the drag ends. */
  scrub: [seconds: number | null]
}>()

const { t } = useI18n()

const KEY_STEP_SECONDS = 5
const KEY_STEP_SECONDS_FAST = 10
// How far a finger moves sideways before it is dragging the bar, in px.
const DRAG_START_PX = 8

const track = ref<HTMLElement | null>(null)
const isScrubbing = ref(false)
const isHovered = ref(false)
const pointerRatio = ref<number | null>(null)
// Where a touch went down while it is not yet a drag (only without tapToSeek).
let pendingStartX: number | null = null
// Where the last seek went, held until playback reports a time again, so the
// bar does not fall back to the old position for a moment.
const committedTime = ref<number | null>(null)

const hasDuration = computed(() => Number.isFinite(props.duration) && props.duration > 0)

const shownTime = computed(() => {
  if (isScrubbing.value && pointerRatio.value !== null) {
    return pointerRatio.value * props.duration
  }
  return committedTime.value ?? props.currentTime
})

const progress = computed(() => hasDuration.value ? Math.min(1, Math.max(0, shownTime.value / props.duration)) : 0)
const hoverRatio = computed(() => isHovered.value && !isScrubbing.value ? pointerRatio.value : null)
const pointerTime = computed(() => pointerRatio.value === null ? null : pointerRatio.value * props.duration)
const tooltipVisible = computed(() => hasDuration.value && pointerRatio.value !== null && (isScrubbing.value || isHovered.value))
const tooltipLyric = computed(() => pointerTime.value === null ? null : props.lyricAt?.(pointerTime.value))

watch(() => props.currentTime, () => {
  committedTime.value = null
})

watch(() => props.trackId, () => {
  committedTime.value = null
})

function ratioAt(event: PointerEvent): number {
  const rect = track.value?.getBoundingClientRect()
  if (!rect || rect.width === 0) {
    return 0
  }
  return Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
}

function isInside(event: PointerEvent): boolean {
  const rect = track.value?.getBoundingClientRect()
  return Boolean(rect)
    && event.clientX >= rect!.left
    && event.clientX <= rect!.right
    && event.clientY >= rect!.top
    && event.clientY <= rect!.bottom
}

function commit(seconds: number): void {
  const clamped = Math.min(props.duration, Math.max(0, seconds))
  committedTime.value = clamped
  emit('seek', clamped)
}

function startScrub(event: PointerEvent): void {
  isScrubbing.value = true
  isHovered.value = true
  pointerRatio.value = ratioAt(event)
  emit('scrub', pointerRatio.value * props.duration)
}

function stopListening(): void {
  globalThis.removeEventListener('pointermove', handleDragMove)
  globalThis.removeEventListener('pointerup', handleDragEnd)
  globalThis.removeEventListener('pointercancel', handleDragCancel)
}

function handlePointerDown(event: PointerEvent): void {
  if (!hasDuration.value || (event.pointerType === 'mouse' && event.button !== 0)) {
    return
  }
  if (!props.tapToSeek && event.pointerType !== 'mouse') {
    pendingStartX = event.clientX
  }
  else {
    startScrub(event)
  }
  globalThis.addEventListener('pointermove', handleDragMove)
  globalThis.addEventListener('pointerup', handleDragEnd)
  globalThis.addEventListener('pointercancel', handleDragCancel)
}

function handleDragMove(event: PointerEvent): void {
  if (pendingStartX !== null) {
    if (Math.abs(event.clientX - pendingStartX) < DRAG_START_PX) {
      return
    }
    pendingStartX = null
    startScrub(event)
    return
  }
  pointerRatio.value = ratioAt(event)
  emit('scrub', pointerRatio.value * props.duration)
}

function endDrag(event: PointerEvent): void {
  stopListening()
  pendingStartX = null
  isScrubbing.value = false
  emit('scrub', null)
  // A mouse may still be over the bar; a lifted finger is not.
  if (event.pointerType === 'mouse' && isInside(event)) {
    pointerRatio.value = ratioAt(event)
  }
  else {
    isHovered.value = false
    pointerRatio.value = null
  }
}

function handleDragEnd(event: PointerEvent): void {
  // A touch that never moved far enough was a tap: it seeks nowhere.
  if (pendingStartX !== null) {
    stopListening()
    pendingStartX = null
    return
  }
  commit(ratioAt(event) * props.duration)
  endDrag(event)
}

function handleDragCancel(event: PointerEvent): void {
  endDrag(event)
}

function handleHover(event: PointerEvent): void {
  if (isScrubbing.value || event.pointerType !== 'mouse' || !hasDuration.value) {
    return
  }
  isHovered.value = true
  pointerRatio.value = ratioAt(event)
}

function handleLeave(): void {
  if (isScrubbing.value) {
    return
  }
  isHovered.value = false
  pointerRatio.value = null
}

function handleKeydown(event: KeyboardEvent): void {
  if (!hasDuration.value) {
    return
  }
  const step = event.shiftKey ? KEY_STEP_SECONDS_FAST : KEY_STEP_SECONDS
  let next: number
  switch (event.key) {
    case 'ArrowLeft':
    case 'ArrowDown': {
      next = shownTime.value - step
      break
    }
    case 'ArrowRight':
    case 'ArrowUp': {
      next = shownTime.value + step
      break
    }
    case 'Home': {
      next = 0
      break
    }
    case 'End': {
      next = props.duration
      break
    }
    default: {
      return
    }
  }
  event.preventDefault()
  commit(next)
}

onUnmounted(stopListening)
</script>

<template>
  <div
    ref="track"
    class="wave-progress"
    :class="{ 'wave-progress--idle': !hasDuration }"
    role="slider"
    tabindex="0"
    :aria-label="t('common.actions.seek')"
    :aria-valuemin="0"
    :aria-valuemax="Math.max(1, Math.round(duration || 0))"
    :aria-valuenow="Math.round(shownTime)"
    :aria-valuetext="t('player.progressValue', { current: formatPlaybackTime(shownTime), total: formatPlaybackTime(duration) })"
    @pointerdown.prevent="handlePointerDown"
    @pointerenter="handleHover"
    @pointermove="handleHover"
    @pointerleave="handleLeave"
    @keydown="handleKeydown"
  >
    <WaveformBars
      :track-id="trackId"
      :progress="progress"
      :hover="hoverRatio"
      :bar-width="barWidth"
      :gap="gap"
    />
    <ProgressPreviewTooltip
      :lyric="tooltipLyric"
      :ratio="pointerRatio"
      :time-label="formatPlaybackTime(pointerTime)"
      :track-element="track"
      :visible="tooltipVisible"
    />
  </div>
</template>

<style scoped>
/* Height comes from outside: set --wave-h, or size the element with a class. */
.wave-progress {
  position: relative;
  width: 100%;
  min-width: 0;
  height: var(--wave-h, 1.5rem);
  border-radius: var(--radius-sm);
  cursor: pointer;
  touch-action: none;
  user-select: none;
}

/* A little more to grab above and below the bars. */
.wave-progress::before {
  position: absolute;
  inset: -0.375rem 0;
  content: '';
}

.wave-progress:focus-visible {
  outline-offset: 4px;
}

.wave-progress--idle {
  cursor: default;
}
</style>
