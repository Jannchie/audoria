<script setup lang="ts">
import type { Peaks } from '../core/index.js'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useSession } from '../session.js'
import { formatTimecode } from '../time.js'

export interface LaneMarker {
  key: string
  at: number
  on: boolean
}

export interface LaneBlock {
  key: number
  label: string
  begin: number
  /** Undefined while the block's end is still open. */
  end?: number
  kind: 'word' | 'line'
  selected: boolean
  /** Another line's block: drawn faintly, still there to grab. */
  muted?: boolean
}

const props = defineProps<{
  /** Visible window, in ms. */
  start: number
  span: number
  blocks: LaneBlock[]
  /** Suggested times to preview, drawn as dashed lines; `on` ones are about to be applied. */
  markers?: LaneMarker[]
  /** Draws a line up from each block's start through the waveform, to see where words split. */
  guides?: boolean
}>()

const emit = defineEmits<{
  select: [key: number]
  /** A drag step: the block's edge (or the whole block) moved by `deltaMs` since the last step. */
  /** `detach`: Alt was held, to pull an edge apart from the neighbour it is shared with. */
  drag: [key: number, edge: 'begin' | 'end' | 'both', deltaMs: number, detach: boolean]
  seek: [ms: number]
  /** The lane was dragged or scrolled sideways: move the window by `deltaMs`. */
  pan: [deltaMs: number]
  /** A drag began or ended; the window should hold still meanwhile. */
  dragging: [active: boolean]
}>()

/** How far the window is zoomed in from its natural span; the lane's buttons and wheel change it. */
const zoom = defineModel<number>('zoom', { default: 1 })

const session = useSession()
const { now, peaks, peaksState, vocals, showVocals, t } = session

const root = ref<HTMLElement | null>(null)
const canvas = ref<HTMLCanvasElement | null>(null)
const ruler = ref<HTMLElement | null>(null)
const blockRow = ref<HTMLElement | null>(null)

const pct = (ms: number): number => (ms - props.start) / props.span * 100

/** The ruler's labelled step, and the unlabelled one between. */
const tickStep = computed(() => {
  if (props.span > 30_000) {
    return { major: 5000, minor: 1000 }
  }
  if (props.span > 12_000) {
    return { major: 2000, minor: 500 }
  }
  return props.span > 5000 ? { major: 1000, minor: 250 } : { major: 500, minor: 100 }
})

function ticksAt(step: number): number[] {
  const first = Math.ceil(props.start / step) * step
  return Array.from({ length: Math.max(0, Math.floor((props.start + props.span - first) / step) + 1) }, (_, i) => first + i * step)
}

const ticks = computed(() => ticksAt(tickStep.value.major))

// A narrow lane has no room to label every tick: it labels every second or third, so that no
// label runs into the next.
const TICK_LABEL_WIDTH = 44
const laneWidth = ref(0)
const labelledTicks = computed(() => {
  const step = tickStep.value.major
  const apart = laneWidth.value / (props.span / step)
  const every = apart > 0 ? Math.max(1, Math.ceil(TICK_LABEL_WIDTH / apart)) : 1
  return ticks.value.filter(tick => Math.round(tick / step) % every === 0)
})

const playhead = computed(() => pct(now.value))

const visibleMarkers = computed(() => props.markers?.filter(marker => marker.at >= props.start && marker.at <= props.start + props.span) ?? [])

// A canvas can't use CSS variables, so the lane's colours are read off the element as it mounts.
const palette = { grid: '#38383f', axis: '#38383f', tick: '#48484f', wave: '#ededf0', vocals: '#6fcbb2' }
function readPalette(): void {
  const style = getComputedStyle(root.value!)
  const read = (name: string, fallback: string): string => style.getPropertyValue(name).trim() || fallback
  // The lane's ground is a step lighter than the stage, so its rules are the stronger lines.
  palette.grid = read('--lte-line-strong', palette.grid)
  palette.axis = read('--lte-line-strong', palette.axis)
  palette.tick = read('--lte-line-hi', palette.tick)
  palette.wave = read('--lte-text', palette.wave)
  palette.vocals = read('--lte-word', palette.vocals)
}

const MINOR_TICK = 4

function draw(): void {
  const element = canvas.value
  const data = peaks.value
  if (!element) {
    return
  }
  const ratio = window.devicePixelRatio || 1
  const cssWidth = element.clientWidth
  const cssHeight = element.clientHeight
  const context = element.getContext('2d')
  if (!context) {
    return
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  context.clearRect(0, 0, cssWidth, cssHeight)
  // The waveform lies between the ruler and the blocks.
  const top = ruler.value?.offsetHeight ?? 0
  const bottom = blockRow.value?.offsetTop ?? cssHeight
  const middle = Math.round((top + bottom) / 2)
  const reach = (bottom - top) / 2 * 0.86

  // The grid: every labelled tick runs the lane's height, so a block's edge can be read against
  // the ruler; the ticks between only notch the ruler. Whole pixels keep the lines sharp.
  const at = (ms: number): number => Math.round((ms - props.start) / props.span * cssWidth)
  context.fillStyle = palette.tick
  for (const tick of ticksAt(tickStep.value.minor)) {
    context.fillRect(at(tick), top - 1 - MINOR_TICK, 1, MINOR_TICK)
  }
  for (const tick of ticks.value) {
    context.fillStyle = palette.tick
    context.fillRect(at(tick), 0, 1, top)
    context.fillStyle = palette.grid
    context.fillRect(at(tick), top, 1, cssHeight - top)
  }
  context.fillStyle = palette.axis
  context.fillRect(0, middle, cssWidth, 1)
  if (!data) {
    return
  }
  context.fillStyle = palette.wave
  context.globalAlpha = 0.3
  drawPeaks(context, data, cssWidth, middle, reach)
  // The separated vocals at the same scale, so they sit inside the song's waveform.
  if (vocals.value && showVocals.value) {
    context.fillStyle = palette.vocals
    context.globalAlpha = 0.7
    drawPeaks(context, vocals.value.peaks, cssWidth, middle, reach)
  }
  context.globalAlpha = 1
}

function drawPeaks(context: CanvasRenderingContext2D, data: Peaks, cssWidth: number, middle: number, reach: number): void {
  const bucketsPerPixel = props.span / 1000 * data.rate / cssWidth
  for (let x = 0; x < cssWidth; x++) {
    const from = Math.floor((props.start / 1000) * data.rate + x * bucketsPerPixel)
    const to = Math.max(from + 1, Math.floor((props.start / 1000) * data.rate + (x + 1) * bucketsPerPixel))
    let low = 0
    let high = 0
    for (let b = Math.max(0, from); b < Math.min(data.min.length, to); b++) {
      low = Math.min(low, data.min[b])
      high = Math.max(high, data.max[b])
    }
    const top = middle - high * reach
    const bottom = middle - low * reach
    context.fillRect(x, top, 1, Math.max(1, bottom - top))
  }
}

let observer: ResizeObserver | undefined
onMounted(() => {
  readPalette()
  // Resizing the backing store clears it, so it happens only when the element's size changes.
  observer = new ResizeObserver(() => {
    laneWidth.value = root.value?.clientWidth ?? 0
    const element = canvas.value
    if (element) {
      const ratio = window.devicePixelRatio || 1
      element.width = Math.round(element.clientWidth * ratio)
      element.height = Math.round(element.clientHeight * ratio)
    }
    draw()
  })
  if (root.value) {
    observer.observe(root.value)
  }
})
onBeforeUnmount(() => observer?.disconnect())
watch(() => [props.start, props.span, peaks.value, vocals.value, showVocals.value], draw)

// ── Dragging block edges, or whole blocks ──

let drag: { key: number, edge: 'begin' | 'end' | 'both', lastX: number, moved: boolean } | null = null

function startDrag(event: PointerEvent, key: number, edge: 'begin' | 'end' | 'both'): void {
  event.stopPropagation()
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  drag = { key, edge, lastX: event.clientX, moved: false }
  emit('select', key)
  emit('dragging', true)
}

function moveDrag(event: PointerEvent): void {
  if (!drag || !root.value) {
    return
  }
  const deltaMs = Math.round((event.clientX - drag.lastX) / root.value.clientWidth * props.span)
  if (deltaMs !== 0) {
    drag.lastX = event.clientX
    drag.moved = true
    emit('drag', drag.key, drag.edge, deltaMs, event.altKey)
  }
}

function endDrag(): void {
  if (drag) {
    drag = null
    emit('dragging', false)
  }
}

function zoomBy(factor: number): void {
  zoom.value = Math.min(8, Math.max(0.25, zoom.value * factor))
}

const msPerPixel = (): number => props.span / (root.value?.clientWidth || 1)

// A sideways scroll (trackpad, or Shift with a wheel) pans; an upright one zooms.
function onWheel(event: WheelEvent): void {
  const sideways = event.shiftKey ? event.deltaY : event.deltaX
  if (Math.abs(sideways) > Math.abs(event.deltaY) || event.shiftKey) {
    emit('pan', sideways * msPerPixel())
  }
  else {
    zoomBy(event.deltaY < 0 ? 1.15 : 1 / 1.15)
  }
}

// ── Panning the lane, or a click on it to seek ──

let pan: { startX: number, lastX: number, moved: boolean } | null = null

function startPan(event: PointerEvent): void {
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
  pan = { startX: event.clientX, lastX: event.clientX, moved: false }
}

function movePan(event: PointerEvent): void {
  if (!pan) {
    return
  }
  // A few pixels of jitter still count as a click.
  pan.moved ||= Math.abs(event.clientX - pan.startX) > 3
  if (pan.moved) {
    emit('pan', (pan.lastX - event.clientX) * msPerPixel())
    pan.lastX = event.clientX
  }
}

function endPan(event: PointerEvent): void {
  if (pan && !pan.moved) {
    const rect = root.value!.getBoundingClientRect()
    emit('seek', props.start + (event.clientX - rect.left) / rect.width * props.span)
  }
  pan = null
}

function cancelPan(): void {
  pan = null
}
</script>

<template>
  <div
    ref="root"
    class="wl"
    @pointerdown="startPan"
    @pointermove="movePan"
    @pointerup="endPan"
    @pointercancel="cancelPan"
    @wheel.prevent="onWheel"
  >
    <canvas
      ref="canvas"
      class="wl-wave"
    />
    <div
      ref="ruler"
      class="wl-ruler"
    >
      <span
        v-for="tick in labelledTicks"
        :key="tick"
        class="wl-tick lte-timecode"
        :style="{ left: `${pct(tick)}%` }"
      >{{ formatTimecode(tick).replace(/\.\d+$/, '') }}<template v-if="tick % 1000">.5</template></span>
      <div
        class="wl-zoom"
        @pointerdown.stop
        @click.stop
      >
        <button
          type="button"
          class="lte-icon-btn wl-zoom-btn"
          :title="t.zoomOut"
          :aria-label="t.zoomOut"
          @click="zoomBy(1 / 1.5)"
        >
          <svg
            class="lte-glyph"
            viewBox="0 0 24 24"
            aria-hidden="true"
          ><path d="M6 12h12" /></svg>
        </button>
        <button
          type="button"
          class="wl-zoom-span lte-timecode"
          :title="t.zoomReset"
          @click="zoom = 1"
        >
          {{ (span / 1000).toFixed(span < 10_000 ? 1 : 0) }}s
        </button>
        <button
          type="button"
          class="lte-icon-btn wl-zoom-btn"
          :title="t.zoomIn"
          :aria-label="t.zoomIn"
          @click="zoomBy(1.5)"
        >
          <svg
            class="lte-glyph"
            viewBox="0 0 24 24"
            aria-hidden="true"
          ><path d="M6 12h12M12 6v12" /></svg>
        </button>
      </div>
    </div>
    <p
      v-if="peaksState === 'loading' || peaksState === 'failed'"
      class="wl-state"
    >
      {{ peaksState === 'loading' ? t.waveLoading : t.waveFailed }}
    </p>
    <div
      ref="blockRow"
      class="wl-blocks"
    >
      <div
        v-for="block in blocks"
        :key="block.key"
        class="wl-block"
        :class="[`wl-block--${block.kind}`, { 'wl-block--selected': block.selected, 'wl-block--open': block.end === undefined, 'wl-block--muted': block.muted }]"
        :style="{
          left: `${pct(block.begin)}%`,
          width: `${Math.max(0.6, ((block.end ?? block.begin + 300) - block.begin) / span * 100)}%`,
        }"
        @pointerdown="startDrag($event, block.key, 'both')"
        @pointermove="moveDrag"
        @pointerup="endDrag"
        @pointercancel="endDrag"
        @click.stop
      >
        <span
          class="wl-edge wl-edge--begin"
          @pointerdown="startDrag($event, block.key, 'begin')"
          @pointermove="moveDrag"
          @pointerup="endDrag"
        />
        <span class="wl-label">{{ block.label }}</span>
        <span
          v-if="block.end !== undefined"
          class="wl-edge wl-edge--end"
          @pointerdown="startDrag($event, block.key, 'end')"
          @pointermove="moveDrag"
          @pointerup="endDrag"
        />
      </div>
    </div>
    <template v-if="guides">
      <span
        v-for="block in blocks"
        :key="`guide:${block.key}`"
        class="wl-guide"
        :class="{ 'wl-guide--selected': block.selected, 'wl-guide--muted': block.muted }"
        :style="{ left: `${pct(block.begin)}%` }"
      />
    </template>
    <span
      v-for="marker in visibleMarkers"
      :key="marker.key"
      class="wl-marker"
      :class="{ 'wl-marker--on': marker.on }"
      :style="{ left: `${pct(marker.at)}%` }"
    />
    <span
      class="wl-playhead"
      :style="{ left: `${playhead}%`, opacity: playhead >= 0 && playhead <= 100 ? 1 : 0 }"
    />
  </div>
</template>

<style scoped>
/* The timeline: a card on the stage, the ruler along its top and the blocks along its foot. */
.wl {
  --wl-ground: var(--lte-panel);
  --wl-ruler: 1.5rem;
  --wl-blocks: 2.25rem;
  --wl-foot: 0.5rem;

  position: relative;
  height: 11rem;
  margin-inline: var(--lte-pad);
  overflow: hidden;
  border-radius: var(--lte-radius-lg);
  background: var(--wl-ground);
  cursor: grab;
  touch-action: pan-y;
  user-select: none;
}
.wl:active {
  cursor: grabbing;
}
/* Grid, ruler ticks and waveform, under everything else. */
.wl-wave {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.wl-ruler {
  position: absolute;
  inset: 0 0 auto;
  height: var(--wl-ruler);
}
.wl-tick {
  position: absolute;
  top: 0.4rem;
  padding-left: 0.3rem;
  color: var(--lte-faint);
  font-size: 0.625rem;
  line-height: 1;
  white-space: nowrap;
}
/* A small pill in the ruler's corner, a step up from the card it floats on. */
.wl-zoom {
  position: absolute;
  top: 0.25rem;
  right: 0.25rem;
  z-index: 3;
  display: flex;
  align-items: center;
  padding: 0 0.125rem;
  border-radius: var(--lte-radius-sm);
  background: var(--lte-raised);
  cursor: default;
}
.wl-zoom-btn {
  width: 1.25rem;
  height: 1.25rem;
  border-radius: 4px;
}
.wl-zoom-btn:hover:not(:disabled) {
  background: var(--lte-line-hi);
}
.wl-zoom-btn .lte-glyph {
  width: 0.75rem;
  height: 0.75rem;
}
/* The pill stays a ruler's height; under a finger its buttons reach past it instead. */
@media (pointer: coarse) {
  .wl-zoom-btn,
  .wl-zoom-span {
    position: relative;
    width: 1.75rem;
    height: 1.25rem;
  }
  .wl-zoom-span {
    width: auto;
  }
  .wl-zoom-btn::after,
  .wl-zoom-span::after {
    content: '';
    position: absolute;
    inset: -0.5rem 0 -0.875rem;
  }
}
.wl-zoom-span {
  min-width: 2.75rem;
  height: 1.25rem;
  padding: 0 0.25rem;
  border: none;
  border-radius: 4px;
  background: none;
  color: var(--lte-muted);
  font-size: 0.625rem;
  line-height: 1;
  transition: color var(--lte-fast) var(--lte-ease);
}
.wl-zoom-span:hover {
  color: var(--lte-text);
}
.wl-state {
  position: absolute;
  top: calc(var(--wl-ruler) + 0.75rem);
  left: 0;
  right: 0;
  margin: 0;
  color: var(--lte-muted);
  font-size: 0.75rem;
  text-align: center;
  pointer-events: none;
}
.wl-blocks {
  position: absolute;
  left: 0;
  right: 0;
  bottom: var(--wl-foot);
  height: var(--wl-blocks);
}
/*
 * A block is a filled, rounded stretch of the timeline. Its sides are a clear border the fill
 * stops short of, so two blocks that meet are still seen as two.
 */
.wl-block {
  position: absolute;
  top: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  min-width: 5px;
  border: solid transparent;
  border-width: 0 1px;
  border-radius: 7px;
  background-clip: padding-box;
  color: var(--lte-text);
  cursor: grab;
  touch-action: none;
}
.wl-block:active {
  cursor: grabbing;
}
/* Mixed with the lane's own ground, so the grid doesn't show through a block's label. */
.wl-block--word {
  background-color: color-mix(in srgb, var(--lte-word) 26%, var(--wl-ground));
}
.wl-block--line {
  background-color: color-mix(in srgb, var(--lte-whole) 26%, var(--wl-ground));
}
/* Its end not set yet: it fades out towards where that will be. */
.wl-block--open {
  mask-image: linear-gradient(90deg, #000 35%, transparent);
}
.wl-block--selected {
  z-index: 1;
  background-color: var(--lte-accent);
  color: var(--lte-on-accent);
}
.wl-label {
  flex: 1;
  overflow: hidden;
  padding: 0 0.4rem;
  font-size: 0.875rem;
  white-space: nowrap;
  pointer-events: none;
}
.wl-block--selected .wl-label {
  font-weight: 500;
}
.wl-edge {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 9px;
  cursor: ew-resize;
}
/* The grip: a short round-ended stroke just inside the edge. */
.wl-edge::after {
  content: '';
  position: absolute;
  top: 28%;
  bottom: 28%;
  width: 2px;
  border-radius: var(--lte-radius-full);
  background: currentColor;
  opacity: 0;
  transition: opacity var(--lte-fast) var(--lte-ease);
}
.wl-block:hover .wl-edge::after,
.wl-block--selected .wl-edge::after {
  opacity: 0.55;
}
.wl-edge--begin {
  left: -4px;
}
.wl-edge--begin::after {
  left: 6px;
}
.wl-edge--end {
  right: -4px;
}
.wl-edge--end::after {
  right: 6px;
}
.wl-block--muted {
  opacity: 0.45;
}
.wl-block--muted:hover {
  opacity: 0.75;
}
/* From the ruler down to the blocks, through the waveform, at each word's start. */
.wl-guide {
  position: absolute;
  top: var(--wl-ruler);
  bottom: calc(var(--wl-foot) + var(--wl-blocks));
  width: 0;
  border-left: 1px solid var(--lte-word-line);
  pointer-events: none;
  z-index: 1;
}
.wl-guide--muted {
  border-left-color: var(--lte-line-hi);
}
.wl-guide--selected {
  border-left-color: var(--lte-accent);
}
.wl-marker {
  position: absolute;
  top: var(--wl-ruler);
  bottom: 0;
  width: 0;
  border-left: 1px dashed var(--lte-faint);
  pointer-events: none;
  z-index: 2;
}
.wl-marker--on {
  border-left-color: var(--lte-word);
}
/* Where the song is: a hairline the lane's height, with a round head in the ruler. */
.wl-playhead {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--lte-accent);
  pointer-events: none;
  z-index: 2;
}
.wl-playhead::before {
  content: '';
  position: absolute;
  top: 3px;
  left: -3px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--lte-accent);
}
</style>
