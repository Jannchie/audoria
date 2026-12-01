<script setup lang="ts">
import type { TimingSuggestion } from '../vocals/suggest.js'
import type { LaneBlock, LaneMarker } from './WaveformLane.vue'
import { cueText } from '@audoria/lyrics-core'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { cueStart, incompleteLines, isCreditLine, isSung, lineAt, lineStatus, nextLine, setLineEnd, shiftLine } from '../core/index.js'
import { scrollWithin } from '../scroll.js'
import { useSession, useStageKeys } from '../session.js'
import { formatTimecode } from '../time.js'
import { applyTimingSuggestions, suggestLineTiming } from '../vocals/suggest.js'
import WaveformLane from './WaveformLane.vue'

const session = useSession()
const { doc, now, playing, t, cursor } = session

const target = computed(() => cursor.value.cue)
const listEl = ref<HTMLElement | null>(null)

const playingIndex = computed(() => lineAt(doc.value, now.value))
const remaining = computed(() => incompleteLines(doc.value).length)

// ── Lane: a stretch of the song around the playhead, with what lies ahead in view ──

const LANE_SPAN = 10_000
const LANE_LEAD = 0.3

const zoom = ref(1)
const laneSpan = computed(() => LANE_SPAN / zoom.value)

// Playing, the lane follows the playhead. Paused, it stays where it was, and moves only to bring
// into view a line that is picked, or a place that is sought, outside it.
const pausedCenter = ref(now.value)
const laneCenter = computed(() => playing.value ? now.value : pausedCenter.value)

// Held still while a block is dragged, so the pointer keeps its place on the time axis.
const heldStart = ref<number | null>(null)
// How far the lane has been panned away from where it would sit.
const panOffset = ref(0)
const laneStart = computed(() => heldStart.value ?? Math.max(0, laneCenter.value - laneSpan.value * LANE_LEAD + panOffset.value))

function bringIntoView(ms: number | undefined): void {
  if (ms !== undefined && (ms < laneStart.value || ms > laneStart.value + laneSpan.value)) {
    pausedCenter.value = ms
    panOffset.value = 0
  }
}

watch(playing, (isPlaying) => {
  if (isPlaying) {
    panOffset.value = 0
  }
  else {
    pausedCenter.value = now.value
  }
})
watch(target, (index) => {
  if (playing.value) {
    panOffset.value = 0
  }
  else {
    bringIntoView(cueStart(doc.value.cues[index] ?? { words: [] }))
  }
})
watch(now, (ms) => {
  if (!playing.value) {
    bringIntoView(ms)
  }
})

/** Timed lines in view; a line without an end runs until the next timed line starts. */
const blocks = computed<LaneBlock[]>(() => {
  const timed = doc.value.cues.flatMap((cue, index) => {
    const begin = cue.words.length > 0 ? cueStart(cue) : undefined
    return begin === undefined ? [] : [{ index, cue, begin }]
  })
  const from = laneStart.value
  const to = from + laneSpan.value
  return timed.flatMap(({ index, cue, begin }, i) => {
    const end = cue.end ?? timed[i + 1]?.begin
    return begin < to && (end ?? begin + 300) > from
      ? [{ key: index, label: cueText(cue), begin, end, kind: 'line' as const, selected: index === target.value }]
      : []
  })
})

function onDrag(index: number, edge: 'begin' | 'end' | 'both', deltaMs: number): void {
  if (edge !== 'end') {
    session.apply(shiftLine(doc.value, index, deltaMs), `drag-line:${index}`)
    return
  }
  // Only a line timed as a whole has an end of its own; a word-timed line ends with its last word.
  const end = blocks.value.find(block => block.key === index)?.end
  if (lineStatus(doc.value.cues[index]) === 'line' && end !== undefined) {
    session.apply(setLineEnd(doc.value, index, end + deltaMs), `drag-line-end:${index}`)
  }
}

function onDragging(active: boolean): void {
  heldStart.value = active ? laneStart.value : null
}

// Marks made here, newest last. Backspace takes the last one back through the history and
// replays from just before it.
const marks = ref<Array<{ cue: number, ms: number }>>([])

function stamp(): void {
  const index = target.value
  if (!doc.value.cues[index]?.words.length) {
    return
  }
  session.stampLineNow(index, isSung)
  marks.value.push({ cue: index, ms: session.lastStamp.value!.ms })
}

/** Ends the line being heard now, for a break before the next line starts. */
function stampEnd(): void {
  const index = playingIndex.value
  const cue = doc.value.cues[index]
  const ms = session.currentMs()
  if (cue && lineStatus(cue) === 'line' && ms > cue.begin!) {
    session.apply(setLineEnd(doc.value, index, ms))
    session.markStamp(index, undefined, ms)
    marks.value.push({ cue: index, ms })
    // The line is done: if it was still the one to mark, move on, as a start mark does.
    const next = target.value <= index ? nextLine(doc.value, index, 1, isSung) : null
    if (next !== null) {
      session.selectLine(next)
    }
  }
}

function undoStamp(): void {
  const last = marks.value.pop()
  if (last) {
    session.undo()
    session.selectLine(last.cue)
    session.seek(last.ms - 3000)
  }
}

function replayTarget(): void {
  const previous = nextLine(doc.value, target.value, -1)
  const from = doc.value.cues[target.value]?.begin ?? (previous === null ? undefined : doc.value.cues[previous].begin)
  if (from !== undefined) {
    session.seek(from - 1000)
  }
  session.play()
}

function playFrom(index: number): void {
  const begin = doc.value.cues[index]?.begin
  if (begin !== undefined) {
    session.seek(begin)
    session.play()
  }
}

// ── Suggestions from the vocals, reviewed before they are applied ──

// Null while not reviewing; an empty list says the vocals agree with the timing as it is.
const review = ref<Array<TimingSuggestion & { on: boolean }> | null>(null)

function suggest(): void {
  const analysis = session.vocals.value
  if (analysis) {
    // Clear suggestions start out picked; the less certain ones are left for a listen first.
    review.value = suggestLineTiming(doc.value, analysis).map(item => ({ ...item, on: item.confidence === 'high' }))
  }
}

function applyReview(): void {
  const chosen = review.value?.filter(item => item.on) ?? []
  if (chosen.length > 0) {
    session.apply(applyTimingSuggestions(doc.value, chosen))
  }
  review.value = null
}

function focusSuggestion(item: TimingSuggestion): void {
  session.selectLine(item.cue)
  session.seek(item.to - (item.edge === 'begin' ? 1000 : 2000))
}

const allOn = computed(() => review.value?.every(item => item.on) ?? false)
function toggleAll(): void {
  const on = !allOn.value
  for (const item of review.value ?? []) {
    item.on = on
  }
}

const markers = computed<LaneMarker[]>(() => review.value?.map(item => ({ key: `${item.cue}:${item.edge}`, at: item.to, on: item.on })) ?? [])

const signed = (ms: number): string => `${ms > 0 ? '+' : ''}${ms}`

function onKey(event: KeyboardEvent): boolean {
  if (review.value && event.key === 'Escape') {
    review.value = null
    return true
  }
  if (event.ctrlKey || event.metaKey || event.altKey) {
    return false
  }
  const step = event.shiftKey ? 250 : 50
  switch (event.key.toLowerCase()) {
    case '[': {
      stamp()
      return true
    }
    case ']': {
      stampEnd()
      return true
    }
    case 'backspace': {
      undoStamp()
      return true
    }
    case 'arrowup':
    case 'arrowdown': {
      const next = nextLine(doc.value, target.value, event.key === 'ArrowUp' ? -1 : 1)
      if (next !== null) {
        session.selectLine(next)
      }
      return true
    }
    case 'a': {
      session.nudgeLine(target.value, -step)
      return true
    }
    case 'd': {
      session.nudgeLine(target.value, step)
      return true
    }
    case 'enter':
    case 'r': {
      replayTarget()
      return true
    }
    default: {
      return false
    }
  }
}
useStageKeys(session, onKey)

watch(target, async () => {
  await nextTick()
  scrollWithin(listEl.value, listEl.value?.querySelector('.ls-line--target'), 'center', 'smooth')
})

onMounted(() => {
  session.loadPeaks()
  // Pick up where marking left off: the first sung line without a time, unless the selected
  // line still needs one.
  const current = doc.value.cues[target.value]
  if (!current || current.words.length === 0 || !isSung(current) || current.begin !== undefined) {
    const open = doc.value.cues.findIndex(cue => cue.words.length > 0 && isSung(cue) && cue.begin === undefined)
    const next = open === -1 ? nextLine(doc.value, -1, 1, isSung) : open
    if (next !== null) {
      session.selectLine(next)
    }
  }
  void nextTick(() => scrollWithin(listEl.value, listEl.value?.querySelector('.ls-line--target'), 'center'))
})
</script>

<template>
  <div class="ls">
    <div class="ls-hint">
      <span class="ls-keys">
        <kbd class="lte-kbd">Space</kbd>
        <span>{{ playing ? t.pause : t.play }}</span>
        <kbd class="lte-kbd">[</kbd>
        <span>{{ t.lineKeyStart }}</span>
        <kbd class="lte-kbd">]</kbd>
        <span>{{ t.lineKeyEnd }}</span>
      </span>
      <button
        type="button"
        class="lte-btn ls-suggest"
        :disabled="!session.vocals.value"
        :title="session.vocals.value ? t.suggestRunHint : t.suggestNeedVocals"
        @click="suggest"
      >
        {{ t.suggestRun }}
      </button>
      <span class="ls-count"><b>{{ remaining }}</b> {{ t.lines }}</span>
    </div>

    <WaveformLane
      v-model:zoom="zoom"
      :start="laneStart"
      :span="laneSpan"
      :blocks="blocks"
      :markers="markers"
      @select="session.selectLine"
      @drag="onDrag"
      @dragging="onDragging"
      @seek="session.seek"
      @pan="panOffset += $event"
    />

    <ol
      ref="listEl"
      class="ls-list"
    >
      <li
        v-if="doc.cues.length === 0"
        class="ls-empty-doc"
      >
        {{ t.emptyDoc }}
      </li>
      <li
        v-for="(cue, i) in doc.cues"
        :key="cue.id"
        class="ls-line"
        :class="{
          'ls-line--blank': cue.words.length === 0,
          'ls-line--credit': isCreditLine(cue),
          'ls-line--target': i === target,
          'ls-line--playing': i === playingIndex,
          'ls-line--timed': cue.begin !== undefined,
          'ls-line--past': playingIndex >= 0 && i < playingIndex,
        }"
        @click="cue.words.length > 0 && session.selectLine(i)"
        @dblclick="playFrom(i)"
      >
        <template v-if="cue.words.length > 0">
          <button
            v-if="cue.begin !== undefined"
            type="button"
            class="ls-time ls-play lte-timecode"
            :title="t.linePlayFrom"
            @click.stop="playFrom(i)"
          >
            <svg
              class="ls-play-icon"
              viewBox="6 4 16 16"
              aria-hidden="true"
            ><path d="M7.75 7a1.91 1.91 0 012.86-1.65l8.66 5a1.91 1.91 0 010 3.3l-8.66 5A1.91 1.91 0 017.75 17V7z" /></svg>{{ formatTimecode(cue.begin) }}
          </button>
          <span
            v-else
            class="ls-time"
          >—</span>
          <span
            :key="session.isFlashing(i) ? session.lastStamp.value!.at : 0"
            class="ls-text"
            :class="{ 'ls-text--flash': session.isFlashing(i) }"
          >
            {{ cueText(cue) }}
            <span
              v-if="isCreditLine(cue)"
              class="lte-tag ls-tag"
            >{{ t.credit }}</span>
          </span>
        </template>
        <span
          v-else
          class="ls-blank"
        />
      </li>
    </ol>

    <section
      v-if="review"
      class="ls-review lte-float"
    >
      <header class="ls-review-head">
        <span>{{ t.suggestTitle }} <b>{{ review.length }}</b></span>
        <button
          v-if="review.length > 0"
          type="button"
          class="lte-link"
          @click="toggleAll"
        >
          {{ t.suggestAll }}
        </button>
      </header>
      <p
        v-if="review.length === 0"
        class="ls-review-none"
      >
        {{ t.suggestNone }}
      </p>
      <ul
        v-else
        class="ls-review-list"
      >
        <li
          v-for="item in review"
          :key="`${item.cue}:${item.edge}`"
          class="ls-review-item"
          :class="{ 'ls-review-item--on': item.on }"
        >
          <input
            v-model="item.on"
            type="checkbox"
            :aria-label="`${item.cue + 1} ${item.edge === 'begin' ? t.suggestBegin : t.suggestEnd}`"
          >
          <button
            type="button"
            class="ls-review-line"
            @click="focusSuggestion(item)"
          >
            <span class="ls-review-num">{{ item.cue + 1 }}</span>
            <span class="ls-review-edge">{{ item.edge === 'begin' ? t.suggestBegin : t.suggestEnd }}</span>
            <span class="ls-review-text">{{ cueText(doc.cues[item.cue]) }}</span>
            <span
              class="ls-review-delta lte-timecode"
              :title="item.from === undefined ? formatTimecode(item.to) : `${formatTimecode(item.from)} → ${formatTimecode(item.to)}`"
            >{{ item.from === undefined ? formatTimecode(item.to) : `${signed(item.to - item.from)} ms` }}</span>
            <span
              v-if="item.confidence === 'low'"
              class="ls-review-low"
              :title="t.suggestLow"
            >?</span>
          </button>
        </li>
      </ul>
      <footer class="ls-review-foot">
        <button
          type="button"
          class="lte-btn lte-btn--ghost"
          @click="review = null"
        >
          {{ t.suggestCancel }}
        </button>
        <button
          v-if="review.length > 0"
          type="button"
          class="lte-btn lte-btn--primary"
          :disabled="!review.some(item => item.on)"
          @click="applyReview"
        >
          {{ t.suggestApply }} · {{ review.filter(item => item.on).length }}
        </button>
      </footer>
    </section>

    <div class="ls-pad">
      <button
        type="button"
        class="lte-btn ls-undo"
        :disabled="marks.length === 0"
        @click="undoStamp"
      >
        <kbd class="lte-kbd">⌫</kbd> {{ t.lineUndo }}
      </button>
      <button
        type="button"
        class="lte-btn lte-btn--primary ls-tap"
        @pointerdown.prevent="stamp"
      >
        {{ t.lineTap }}
        <kbd class="lte-kbd">[</kbd>
      </button>
    </div>
  </div>
</template>

<style scoped>
.ls {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto auto minmax(0, 1fr) auto;
  height: 100%;
}

.ls-hint {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  min-height: 2.5rem;
  padding: 0 var(--lte-pad) 0.5rem;
  color: var(--lte-muted);
  font-size: 0.8125rem;
}
.ls-keys {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
}
.ls-keys > span {
  margin-right: 0.5rem;
}
.ls-suggest {
  margin-left: auto;
}
/* Filled in the vocals' colour: what this does is read them. */
.ls-suggest:not(:disabled) {
  background: var(--lte-word-soft);
  color: var(--lte-word);
}
.ls-suggest:hover:not(:disabled),
.ls-suggest:active:not(:disabled) {
  background: color-mix(in srgb, var(--lte-word) 22%, transparent);
}
.ls-count {
  color: var(--lte-faint);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.ls-count b {
  color: var(--lte-text);
  font-weight: 500;
}

/* ── The lines, with the one to mark kept mid-list ── */

.ls-list {
  margin: 0;
  /* A row's fill reaches past its text, as a list row's does on the host. */
  padding: 0 calc(var(--lte-pad) - 0.5rem);
  overflow-y: auto;
  list-style: none;
  scrollbar-width: none;
}
/* Room to bring the first and last lines to the middle, measured off the list itself: as padding
   it would be a share of the window, and could outgrow a short list. */
.ls-list::before,
.ls-list::after {
  content: '';
  display: block;
  height: 45%;
}
.ls-empty-doc {
  color: var(--lte-muted);
  text-align: center;
}

.ls-line {
  position: relative;
  display: grid;
  grid-template-columns: 5.5rem minmax(0, 1fr);
  align-items: center;
  gap: 1rem;
  max-width: 52rem;
  margin: 0 auto;
  padding: 0.3125rem 0.75rem;
  border-radius: var(--lte-radius);
  cursor: pointer;
  transition: background-color var(--lte-fast) var(--lte-ease);
}
.ls-line:hover {
  background: var(--lte-hover);
}
.ls-line--blank {
  padding: 0.5rem 0.75rem;
  cursor: default;
}
.ls-line--blank:hover {
  background: none;
}
/* A break between verses. */
.ls-blank {
  grid-column: 2;
  width: 1.25rem;
  height: 2px;
  border-radius: var(--lte-radius-full);
  background: var(--lte-line-strong);
}

.ls-time {
  justify-self: end;
  color: var(--lte-ghost);
  font-size: 0.75rem;
  transition: color var(--lte-fast) var(--lte-ease);
}
.ls-line--timed .ls-time {
  color: var(--lte-faint);
}
.ls-play {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.25rem 0.375rem;
  margin: -0.25rem -0.375rem;
  border: none;
  border-radius: var(--lte-radius-sm);
  background: none;
  transition:
    background-color var(--lte-fast) var(--lte-ease),
    color var(--lte-fast) var(--lte-ease);
}
.ls-play-icon {
  flex: none;
  width: 0.5rem;
  height: 0.5rem;
  fill: currentColor;
  opacity: 0;
  transition: opacity var(--lte-fast) var(--lte-ease);
}
.ls-line:hover .ls-play-icon,
.ls-play:focus-visible .ls-play-icon {
  opacity: 1;
}
/* A step above whatever its row is filled with. */
.ls-play:hover {
  background: var(--lte-raised);
  color: var(--lte-text);
}
.ls-line--target .ls-play:hover {
  background: var(--lte-line-hi);
}

.ls-text {
  position: relative;
  color: var(--lte-muted);
  font-size: 1.0625rem;
  line-height: 1.5;
  transition: color var(--lte-base) var(--lte-ease);
}
.ls-line--past .ls-text {
  color: var(--lte-faint);
}
.ls-line--playing .ls-text {
  color: var(--lte-text);
}
.ls-line--credit .ls-text {
  font-size: 0.875rem;
}

/* The line the next mark goes to: a filled row, its text at full strength. */
.ls-line--target,
.ls-line--target:hover {
  background: var(--lte-raised);
}
.ls-line--target .ls-text {
  color: var(--lte-text);
  font-weight: 500;
}
.ls-line--target .ls-time {
  color: var(--lte-text);
}

/* A mark just made lights its line for a moment, in the colour of a line timed as a whole. */
.ls-text--flash::after {
  content: '';
  position: absolute;
  inset: -0.2rem -0.5rem;
  border-radius: var(--lte-radius-sm);
  background: var(--lte-whole);
  opacity: 0;
  animation: ls-flash 360ms linear;
  pointer-events: none;
}
@keyframes ls-flash {
  from {
    opacity: 0.35;
  }
  to {
    opacity: 0;
  }
}

.ls-tag {
  margin-left: 0.5rem;
  vertical-align: middle;
}

/* ── Suggestions from the vocals ── */

.ls-review {
  position: absolute;
  right: var(--lte-pad);
  bottom: 4.75rem;
  z-index: 5;
  display: flex;
  flex-direction: column;
  width: min(30rem, calc(100% - 2 * var(--lte-pad)));
  max-height: 55%;
}
.ls-review-head,
.ls-review-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}
.ls-review-head {
  padding: 0.75rem 1rem 0.375rem;
  font-size: 0.875rem;
  font-weight: 500;
}
.ls-review-head b {
  margin-left: 0.25rem;
  color: var(--lte-faint);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.ls-review-foot {
  justify-content: flex-end;
  gap: 0.5rem;
  padding: 0.5rem 0.75rem 0.75rem;
}
.ls-review-none {
  margin: 0;
  padding: 0.375rem 1rem 0.5rem;
  color: var(--lte-muted);
  font-size: 0.8125rem;
}
.ls-review-list {
  margin: 0;
  padding: 0 0.375rem;
  overflow-y: auto;
  list-style: none;
}
.ls-review-item {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding-left: 0.625rem;
  opacity: 0.55;
}
.ls-review-item--on {
  opacity: 1;
}
.ls-review-item input {
  flex: none;
  accent-color: var(--lte-accent);
}
.ls-review-line {
  display: grid;
  grid-template-columns: 1.5rem 2.5rem minmax(0, 1fr) auto 0.75rem;
  align-items: baseline;
  flex: 1;
  gap: 0.5rem;
  min-width: 0;
  padding: 0.375rem 0.5rem;
  border: none;
  border-radius: var(--lte-radius-sm);
  background: none;
  color: var(--lte-text);
  font-size: 0.8125rem;
  text-align: left;
  transition: background-color var(--lte-fast) var(--lte-ease);
}
.ls-review-line:hover {
  background: var(--lte-raised);
}
.ls-review-num,
.ls-review-delta {
  color: var(--lte-faint);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
}
.ls-review-num {
  text-align: right;
}
.ls-review-delta {
  font-size: 0.6875rem;
}
.ls-review-edge {
  color: var(--lte-word);
  font-size: 0.75rem;
}
.ls-review-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ls-review-low {
  color: var(--lte-whole);
  font-size: 0.75rem;
}

/* ── The pad: the one light button of the stage ── */

.ls-pad {
  display: flex;
  justify-content: center;
  gap: 0.5rem;
  padding: 0.625rem var(--lte-pad) 0.75rem;
}
.ls-undo,
.ls-tap {
  height: 2.75rem;
  padding: 0 1rem;
  border-radius: 10px;
}
.ls-undo {
  color: var(--lte-muted);
}
.ls-tap {
  min-width: 14rem;
  font-size: 0.9375rem;
  font-weight: 500;
  touch-action: manipulation;
}
/* Pressed, it answers at once: a tap is timed, so nothing eases in. */
.ls-tap:active:not(:disabled) {
  background: var(--lte-muted);
  transition: none;
}
.ls-tap .lte-kbd {
  background: color-mix(in srgb, var(--lte-on-accent) 12%, transparent);
  color: color-mix(in srgb, var(--lte-on-accent) 70%, transparent);
}

@media (max-width: 720px) {
  /* No keyboard to hint at. */
  .ls-keys {
    display: none;
  }
  .ls-suggest {
    margin-left: 0;
  }
  .ls-count {
    margin-left: auto;
  }
  .ls-line {
    grid-template-columns: 4.5rem minmax(0, 1fr);
    gap: 0.75rem;
  }
  .ls-review {
    bottom: 5.25rem;
  }
  .ls-tap {
    flex: 1;
    min-width: 0;
    height: 3.25rem;
  }
  .ls-undo {
    height: 3.25rem;
  }
  .ls-undo .lte-kbd,
  .ls-tap .lte-kbd {
    display: none;
  }
}
</style>
