<script setup lang="ts">
import type { WordRef } from '../core/index.js'
import type { LaneBlock } from './WaveformLane.vue'
import { cueText } from '@audoria/lyrics-core'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { clearTiming, cueStart, dragWord, firstUnit, incompleteLines, isCreditLine, isSung, lineStatus, mergeWithNext, nextLine, nextUnit, previousUnit, setCueText, splitWord, stampWordEnd, stampWordStart } from '../core/index.js'
import { scrollWithin } from '../scroll.js'
import { useSession, useStageKeys } from '../session.js'
import WaveformLane from './WaveformLane.vue'

type Filter = 'all' | 'word' | 'line' | 'todo'

const session = useSession()
const { doc, now, t, cursor } = session

const filter = ref<Filter>('all')
const zoom = ref(1)
const listEl = ref<HTMLElement | null>(null)

const cueIndex = computed(() => cursor.value.cue)
const cue = computed(() => doc.value.cues[cueIndex.value])

const todo = computed(() => new Set(incompleteLines(doc.value)))
const visibleLines = computed(() => doc.value.cues.flatMap((item, index) => {
  if (item.words.length === 0) {
    return []
  }
  const status = lineStatus(item)
  const show = filter.value === 'all'
    || (filter.value === 'word' && (status === 'word' || status === 'partial'))
    || (filter.value === 'line' && status === 'line')
    || (filter.value === 'todo' && todo.value.has(index))
  return show ? [{ index, cue: item, status }] : []
}))

/** Picks a word of this line, at its first beat, or at `syllable` if given. */
function selectWord(index: number, syllable?: number): void {
  if (index >= 0 && index < (cue.value?.words.length ?? 0)) {
    cursor.value = syllable === undefined ? firstUnit(doc.value, cueIndex.value, index) : { cue: cueIndex.value, word: index, syllable }
  }
}

function sameUnit(a: WordRef | null | undefined, b: WordRef | null | undefined): boolean {
  return Boolean(a && b) && a!.cue === b!.cue && a!.word === b!.word && a!.syllable === b!.syllable
}

/** Moves the cursor a beat (or word) along this line. */
function moveCursor(direction: 1 | -1): void {
  const next = direction === 1 ? nextUnit(doc.value, cursor.value) : previousUnit(doc.value, cursor.value)
  if (next?.cue === cueIndex.value) {
    cursor.value = next
  }
}

/** When the next line starts, for where an untimed or whole line's block ends. */
function followingStart(index: number): number | undefined {
  for (let next = nextLine(doc.value, index, 1); next !== null; next = nextLine(doc.value, next, 1)) {
    const start = cueStart(doc.value.cues[next])
    if (start !== undefined) {
      return start
    }
  }
  return undefined
}

// ── Lane window: fitted to the selected line, then left where it is while that line stays in
// view, so picking a word of a neighbouring line in the lane doesn't move it ──

// An untimed line is shown around where playback was when it was picked, not where it is now:
// following the playhead would move the window, and redraw the waveform, every frame.
const anchor = ref(now.value)

/** Where a line's words lie, and the window that shows them with some air around. */
function fitLine(index: number): { low: number, high: number, center: number, span: number } {
  const line = doc.value.cues[index]
  if (!line) {
    return { low: 0, high: 6000, center: 3000, span: 6000 }
  }
  const times = line.words.flatMap(item => [item.begin, item.end]).filter((time): time is number => time !== undefined)
  const low = times.length > 0 ? Math.min(...times) : line.begin ?? anchor.value
  const high = Math.max(times.length > 0 ? Math.max(...times) : line.end ?? followingStart(index) ?? low + 3000, low + 2500)
  const pad = (high - low) * 0.12 + 400
  return { low, high, center: (low + high) / 2, span: high - low + pad * 2 }
}

// The window's middle, and its width before zooming.
const initial = fitLine(cueIndex.value)
const center = ref(initial.center)
const baseSpan = ref(initial.span)

// Held still while a block is dragged, so the pointer keeps its place on the time axis.
const heldWindow = ref<{ start: number, span: number } | null>(null)
const window_ = computed(() => {
  if (heldWindow.value) {
    return heldWindow.value
  }
  const span = baseSpan.value / zoom.value
  return { start: Math.max(0, center.value - span / 2), span }
})

/**
 * Fits the window to the selected line, unless the selected word (or, while untimed, the line)
 * is in view already: a word picked in the lane, even of another line, is.
 */
function bringLineIntoView(index: number): void {
  const fit = fitLine(index)
  const { start, span } = window_.value
  const at = doc.value.cues[index]?.words[cursor.value.word]?.begin
  const visible = at === undefined
    ? fit.low >= start && fit.high <= start + span
    : at >= start && at <= start + span
  if (!visible) {
    center.value = fit.center
    baseSpan.value = fit.span
    zoom.value = 1
  }
}

function onDragging(active: boolean): void {
  heldWindow.value = active ? { ...window_.value } : null
}

// Blocks are keyed by line, word and beat, so the lane can show (and grab) the lines around this
// one, and each beat of a word sung over several.
const toKey = (ref: WordRef): number => ref.cue * 100_000 + ref.word * 100 + (ref.syllable === undefined ? 0 : ref.syllable + 1)
function fromKey(key: number): WordRef {
  const part = key % 100
  const ref = { cue: Math.floor(key / 100_000), word: Math.floor(key / 100) % 1000 }
  return part === 0 ? ref : { ...ref, syllable: part - 1 }
}

const blocks = computed<LaneBlock[]>(() => {
  const { start, span } = window_.value
  return doc.value.cues.flatMap((line, cueAt) => line.words.flatMap((item, index) => {
    const own = cueAt === cueIndex.value
    // A word timed beat by beat shows its beats.
    const units = item.syllables?.some(syllable => syllable.begin !== undefined)
      ? item.syllables.map((syllable, at) => ({ unit: syllable, ref: { cue: cueAt, word: index, syllable: at } }))
      : [{ unit: item, ref: { cue: cueAt, word: index } as WordRef }]
    return units.flatMap(({ unit, ref }) => {
      const end = unit.end ?? unit.begin
      if (unit.begin === undefined || unit.begin > start + span || end! < start) {
        return []
      }
      const selected = own && ref.word === cursor.value.word && (ref.syllable === undefined || ref.syllable === cursor.value.syllable)
      return [{ key: toKey(ref), label: unit.text.trim() || '␣', begin: unit.begin, end: unit.end, kind: 'word' as const, selected, muted: !own }]
    })
  }))
})

function onLaneSelect(key: number): void {
  cursor.value = fromKey(key)
}

function onDrag(key: number, edge: 'begin' | 'end' | 'both', deltaMs: number, detach: boolean): void {
  session.apply(dragWord(doc.value, fromKey(key), edge, deltaMs, { detach }), `drag:${key}:${edge}`)
}

// The selected line between the lines either side of it, each shown as its words; the others
// are there to pick from, while merging and splitting work on the selected line only.
const rows = computed(() => [nextLine(doc.value, cueIndex.value, -1), cueIndex.value, nextLine(doc.value, cueIndex.value, 1)]
  .flatMap(index => index === null || !doc.value.cues[index] ? [] : [{ index, cue: doc.value.cues[index], current: index === cueIndex.value }]))

function pickWord(line: number, word: number, syllable?: number): void {
  cursor.value = syllable === undefined ? firstUnit(doc.value, line, word) : { cue: line, word, syllable }
}

/** Splits a word of the selected line before its `at`th character. */
function splitAt(word: number, text: string, at: number): void {
  const offset = [...text].slice(0, at).join('').length
  session.apply(splitWord(doc.value, { cue: cueIndex.value, word }, offset))
}

// ── Editing ──

// ── Hold to time: [ goes down as a word starts and comes up as it ends ──

// A press shorter than this is a tap, which leaves the word's end to the next word's start.
const TAP_MS = 120
// A press this soon after the last release is the next word sung straight on: the two words join.
const JOIN_MS = 150

// The beat or word being held, and when its key went down (wall clock).
const holding = ref<{ ref: WordRef, at: number, group: string } | null>(null)
// The last one ended by a release, to join to the next if it follows straight on.
let released: { ref: WordRef, ms: number, at: number } | null = null
// The last one started, and where that left the cursor: ] ends it while the cursor is still there.
let stamped: { ref: WordRef, after: WordRef } | null = null

function stamp(): void {
  if (!cue.value?.words.length) {
    return
  }
  // A word with beats is tapped beat by beat, from its first.
  const at = cursor.value.syllable === undefined ? firstUnit(doc.value, cursor.value.cue, cursor.value.word) : cursor.value
  const ms = session.currentMs()
  const group = `hold:${toKey(at)}:${performance.now()}`
  const result = stampWordStart(doc.value, at, ms)
  let next = result.doc
  if (released && sameUnit(released.ref, previousUnit(next, at)) && performance.now() - released.at <= JOIN_MS) {
    next = stampWordEnd(next, released.ref, ms)
  }
  released = null
  session.apply(next, group)
  holding.value = { ref: at, at: performance.now(), group }
  if (result.next?.cue === at.cue) {
    cursor.value = result.next
  }
  else {
    // Past a line's last word, carry on into the next sung line.
    const following = nextLine(doc.value, at.cue, 1, isSung)
    if (following !== null) {
      cursor.value = firstUnit(doc.value, following, 0)
    }
  }
  stamped = { ref: at, after: cursor.value }
  session.markStamp(at.cue, at.word, ms, cursor.value)
}

/** The held word ends where its key comes up, unless the press was only a tap. */
function release(): void {
  const held = holding.value
  holding.value = null
  if (!held || performance.now() - held.at < TAP_MS) {
    return
  }
  const ms = session.currentMs()
  session.apply(stampWordEnd(doc.value, held.ref, ms), held.group)
  released = { ref: held.ref, ms, at: performance.now() }
}

function onKeyUp(event: KeyboardEvent): void {
  if (event.key === '[' && holding.value) {
    release()
  }
}

function stampEnd(): void {
  // The one just started, as long as the cursor hasn't been moved since, even onto the next line.
  const target = stamped && sameUnit(stamped.after, cursor.value) ? stamped.ref : previousUnit(doc.value, cursor.value) ?? cursor.value
  session.apply(stampWordEnd(doc.value, target, session.currentMs()))
}

function nudge(edge: 'begin' | 'end', deltaMs: number): void {
  session.apply(dragWord(doc.value, cursor.value, edge, deltaMs), `nudge:${toKey(cursor.value)}:${edge}`)
}

function replayLine(): void {
  const start = cue.value && cueStart(cue.value)
  if (start !== undefined) {
    session.seek(start - 600)
  }
  session.play()
}

function editText(text: string): void {
  if (cue.value && text !== cueText(cue.value)) {
    session.apply(setCueText(doc.value, cueIndex.value, text, session.readingsOf))
    selectWord(0)
  }
}

function moveLine(direction: 1 | -1): void {
  const list = visibleLines.value
  const position = list.findIndex(item => item.index === cueIndex.value)
  const next = list[position + direction] ?? (position === -1 ? list[0] : undefined)
  if (next) {
    session.selectLine(next.index)
  }
}

function onKey(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) {
    return false
  }
  const step = event.shiftKey ? 100 : 10
  switch (event.key.toLowerCase()) {
    case '[': {
      // The key repeats while held; only its first press starts a word.
      if (!event.repeat) {
        stamp()
      }
      return true
    }
    case ']': {
      stampEnd()
      return true
    }
    case 'r': {
      replayLine()
      return true
    }
    case 'm': {
      session.apply(mergeWithNext(doc.value, cursor.value))
      return true
    }
    case 'backspace':
    case 'delete': {
      session.apply(clearTiming(doc.value, cursor.value))
      return true
    }
    case 'a':
    case 'd': {
      nudge('begin', event.key.toLowerCase() === 'a' ? -step : step)
      return true
    }
    case 'z':
    case 'c': {
      nudge('end', event.key.toLowerCase() === 'z' ? -step : step)
      return true
    }
    case 'arrowup':
    case 'arrowdown': {
      moveLine(event.key === 'ArrowUp' ? -1 : 1)
      return true
    }
    case 'arrowleft':
    case 'arrowright': {
      if (event.shiftKey) {
        return false
      }
      moveCursor(event.key === 'ArrowLeft' ? -1 : 1)
      return true
    }
    default: {
      return false
    }
  }
}
useStageKeys(session, onKey)

watch(cueIndex, async (index) => {
  anchor.value = now.value
  bringLineIntoView(index)
  await nextTick()
  scrollWithin(listEl.value, listEl.value?.querySelector('.ws-item--on'), 'nearest', 'smooth')
})

onMounted(() => {
  // Releases go straight to the stage: the shell routes only key presses.
  globalThis.addEventListener('keyup', onKeyUp, true)
  globalThis.addEventListener('blur', release)
  session.loadPeaks()
  if (!cue.value?.words.length) {
    const first = nextLine(doc.value, -1, 1)
    if (first !== null) {
      session.selectLine(first)
    }
  }
})
onBeforeUnmount(() => {
  globalThis.removeEventListener('keyup', onKeyUp, true)
  globalThis.removeEventListener('blur', release)
})
</script>

<template>
  <div class="ws">
    <aside class="ws-side">
      <div
        class="ws-filters"
        role="group"
      >
        <button
          v-for="item in (['all', 'todo', 'word', 'line'] as const)"
          :key="item"
          type="button"
          class="lte-tag"
          :aria-pressed="filter === item"
          @click="filter = item"
        >
          {{ { all: t.filterAll, todo: t.filterTodo, word: t.filterWord, line: t.filterLine }[item] }}
          <span
            v-if="item === 'todo' && todo.size > 0"
            class="ws-filter-count"
          >{{ todo.size }}</span>
        </button>
      </div>
      <ol
        ref="listEl"
        class="ws-list"
      >
        <li
          v-if="visibleLines.length === 0"
          class="ws-none"
        >
          {{ t.noLines }}
        </li>
        <li
          v-for="item in visibleLines"
          :key="item.cue.id"
        >
          <button
            type="button"
            class="ws-item"
            :class="{ 'ws-item--on': item.index === cueIndex }"
            @click="session.selectLine(item.index)"
          >
            <span
              class="lte-dot"
              :class="`lte-dot--${item.status}`"
            />
            <span class="ws-num">{{ item.index + 1 }}</span>
            <span class="ws-text">{{ cueText(item.cue) }}</span>
            <span
              v-if="isCreditLine(item.cue)"
              class="lte-tag"
            >{{ t.credit }}</span>
          </button>
        </li>
      </ol>
    </aside>

    <section
      v-if="cue && cue.words.length > 0"
      class="ws-main"
    >
      <header class="ws-head">
        <span class="ws-head-num">{{ cueIndex + 1 }}</span>
        <input
          class="ws-head-text"
          :value="cueText(cue)"
          spellcheck="false"
          @change="editText(($event.target as HTMLInputElement).value)"
        >
        <button
          type="button"
          class="lte-btn lte-btn--ghost"
          title="R"
          @click="replayLine"
        >
          <svg
            class="lte-glyph"
            viewBox="0 0 24 24"
            aria-hidden="true"
          ><path d="M4.5 12a7.5 7.5 0 102.2-5.3L4.5 8.9m0-4.4v4.4h4.4" /></svg>
          {{ t.replayLine }}
        </button>
      </header>

      <WaveformLane
        v-model:zoom="zoom"
        class="ws-lane"
        :start="window_.start"
        :span="window_.span"
        :blocks="blocks"
        guides
        @select="onLaneSelect"
        @drag="onDrag"
        @dragging="onDragging"
        @seek="session.seek"
        @pan="center += $event"
      />

      <p class="ws-hint">
        {{ t.modeWordHint }}
      </p>
      <div
        v-for="row in rows"
        :key="row.cue.id"
        class="ws-row"
        :class="{ 'ws-row--context': !row.current }"
      >
        <span class="ws-row-num">{{ row.index + 1 }}</span>
        <div class="ws-words">
          <template
            v-for="(item, w) in row.cue.words"
            :key="w"
          >
            <button
              v-if="w > 0 && row.current"
              type="button"
              class="ws-join"
              :title="t.merge"
              @click="session.apply(mergeWithNext(doc, { cue: row.index, word: w - 1 }))"
            />
            <button
              type="button"
              class="ws-word"
              :class="{
                'ws-word--timed': item.begin !== undefined,
                'ws-word--on': row.current && w === cursor.word,
                'ws-word--held': holding?.ref.cue === row.index && holding.ref.word === w && holding.ref.syllable === undefined,
                'ws-word--beats': item.syllables?.length,
              }"
              @click="pickWord(row.index, w)"
              @dblclick="item.begin !== undefined && session.seek(item.begin)"
            >
              <span
                v-if="session.isFlashing(row.index, w)"
                :key="session.lastStamp.value!.at"
                class="ws-flash"
              />
              <span class="ws-word-text">
                <template v-if="row.current && [...item.text.trim()].length > 1">
                  <template
                    v-for="(char, i) in [...item.text.trim()]"
                    :key="i"
                  >
                    <span
                      v-if="i > 0"
                      class="ws-split-at"
                      role="button"
                      :title="t.splitHere"
                      @click.stop="splitAt(w, item.text, i)"
                    />{{ char }}
                  </template>
                </template>
                <template v-else>{{ item.text.trim() || '␣' }}</template>
              </span>
              <span
                v-if="item.syllables?.length"
                class="ws-beats"
              >
                <span
                  v-for="(beat, b) in item.syllables"
                  :key="b"
                  class="ws-beat"
                  :class="{
                    'ws-beat--timed': beat.begin !== undefined,
                    'ws-beat--on': row.current && w === cursor.word && b === cursor.syllable,
                    'ws-beat--held': holding?.ref.cue === row.index && holding.ref.word === w && holding.ref.syllable === b,
                  }"
                  @click.stop="pickWord(row.index, w, b)"
                  @dblclick.stop="beat.begin !== undefined && session.seek(beat.begin)"
                >
                  {{ beat.text }}
                  <small class="lte-timecode">{{ beat.begin === undefined ? '·' : (beat.begin / 1000).toFixed(2) }}</small>
                </span>
              </span>
              <span
                v-else
                class="ws-word-time lte-timecode"
              >{{ item.begin === undefined ? '·' : (item.begin / 1000).toFixed(2) }}</span>
            </button>
          </template>
        </div>
      </div>
    </section>
    <p
      v-else
      class="ws-empty"
    >
      {{ t.emptyDoc }}
    </p>
  </div>
</template>

<style scoped>
.ws {
  display: grid;
  grid-template-columns: 16rem minmax(0, 1fr);
  height: 100%;
}

/* ── Line list: a sidebar, ruled off from the line being worked on ── */

.ws-side {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  min-height: 0;
  border-right: 1px solid var(--lte-line);
}
.ws-filters {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.125rem var(--lte-pad) 0.625rem;
  overflow-x: auto;
  scrollbar-width: none;
}
.ws-filter-count {
  font-variant-numeric: tabular-nums;
  opacity: 0.7;
}
.ws-list {
  margin: 0;
  /* A row's fill reaches past its text, as a list row's does on the host. */
  padding: 0 calc(var(--lte-pad) - 0.5rem) 0.5rem;
  overflow-y: auto;
  list-style: none;
}
.ws-none {
  padding: 1.5rem 0.5rem;
  color: var(--lte-faint);
  font-size: 0.8125rem;
  text-align: center;
}
.ws-item {
  display: grid;
  grid-template-columns: auto 1.5rem minmax(0, 1fr) auto;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  min-height: 2rem;
  padding: 0.25rem 0.5rem;
  border: none;
  border-radius: var(--lte-radius);
  background: none;
  text-align: left;
  transition: background-color var(--lte-fast) var(--lte-ease);
}
.ws-item:hover {
  background: var(--lte-hover);
}
.ws-item--on,
.ws-item--on:hover {
  background: var(--lte-raised);
}
.ws-num {
  color: var(--lte-faint);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
.ws-text {
  overflow: hidden;
  color: var(--lte-muted);
  font-size: 0.875rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ws-item--on .ws-text {
  color: var(--lte-text);
  font-weight: 500;
}

/* ── Selected line ── */

.ws-main {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  min-height: 0;
  padding: 0 0 1.5rem;
  overflow-y: auto;
}
.ws-head,
.ws-hint,
.ws-row {
  margin-inline: var(--lte-pad);
}
.ws-head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.ws-head-num {
  min-width: 1.5rem;
  color: var(--lte-faint);
  font-size: 0.8125rem;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
/* The line's text, the title of this pane: small, carried by its weight. It is a field that
   only shows as one under the pointer or while it is typed in. */
.ws-head-text {
  flex: 1;
  min-width: 0;
  height: 2rem;
  padding: 0 0.5rem;
  border: none;
  border-radius: var(--lte-radius);
  background: none;
  color: var(--lte-text);
  font-family: inherit;
  font-size: 1.0625rem;
  font-weight: 500;
  letter-spacing: -0.012em;
  outline: none;
  transition:
    background-color var(--lte-fast) var(--lte-ease),
    box-shadow var(--lte-fast) var(--lte-ease);
}
.ws-head-text:hover {
  background: var(--lte-panel);
}
.ws-head-text:focus {
  background: var(--lte-panel);
  box-shadow: var(--lte-focus-ring);
}

.ws-lane {
  flex: none;
}
.ws-hint {
  margin-block: 0;
  max-width: 60rem;
  color: var(--lte-faint);
  font-size: 0.75rem;
  line-height: 1.6;
}
.ws-row {
  display: grid;
  grid-template-columns: 1.5rem minmax(0, 1fr);
  align-items: start;
  gap: 0.5rem;
  transition: opacity var(--lte-fast) var(--lte-ease);
}
.ws-row-num {
  padding-top: 0.6rem;
  color: var(--lte-text);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
/* The lines either side: there to see and pick from, not to work on. */
.ws-row--context {
  opacity: 0.5;
}
.ws-row--context:hover {
  opacity: 0.85;
}
.ws-row--context .ws-row-num {
  color: var(--lte-faint);
}
.ws-row--context .ws-words {
  gap: 0.5rem;
}

/* A word is a filled block: tinted once it is timed, light while it is the cursor. */
.ws-words {
  display: flex;
  flex-wrap: wrap;
  align-items: stretch;
  row-gap: 0.5rem;
}
.ws-word {
  position: relative;
  display: grid;
  justify-items: center;
  min-width: 2.5rem;
  padding: 0.3rem 0.5rem;
  border: none;
  border-radius: var(--lte-radius);
  background: var(--lte-panel);
  transition: background-color var(--lte-fast) var(--lte-ease);
}
.ws-word:hover {
  background: var(--lte-hover);
}
.ws-word-text {
  color: var(--lte-muted);
  font-size: 1.25rem;
  line-height: 1.3;
}
.ws-word-time {
  color: var(--lte-ghost);
  font-size: 0.625rem;
}
.ws-word.ws-word--timed {
  background: var(--lte-word-soft);
}
.ws-word.ws-word--timed:hover {
  background: color-mix(in srgb, var(--lte-word) 22%, transparent);
}
.ws-word--timed .ws-word-text {
  color: var(--lte-text);
}
.ws-word--timed .ws-word-time {
  color: var(--lte-word);
}
/* The cursor: the word to be timed next, filled light as the chosen thing is everywhere. */
.ws-word.ws-word--on,
.ws-word.ws-word--on:hover {
  background: var(--lte-accent);
}
.ws-word--on .ws-word-text {
  color: var(--lte-on-accent);
}
.ws-word--on .ws-word-time {
  color: color-mix(in srgb, var(--lte-on-accent) 65%, transparent);
}
/* A word with beats is timed beat by beat, so the light goes to the beat instead. */
.ws-word.ws-word--on.ws-word--beats,
.ws-word.ws-word--on.ws-word--beats:hover {
  background: var(--lte-raised);
}
.ws-word--on.ws-word--beats .ws-word-text {
  color: var(--lte-text);
}
/* Lit while its key is held down: the word being sung. */
.ws-word.ws-word--held,
.ws-word.ws-word--held:hover {
  background: var(--lte-word);
}
.ws-word.ws-word--held .ws-word-text {
  color: var(--lte-on-accent);
}
.ws-word.ws-word--held .ws-word-time {
  color: color-mix(in srgb, var(--lte-on-accent) 65%, transparent);
}
/* A word sung over several beats: its reading's beats sit under it, each timed on its own. */
.ws-beats {
  display: flex;
  gap: 2px;
  margin-top: 0.2rem;
}
.ws-beat {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-width: 1.6rem;
  padding: 0.125rem 0.25rem;
  border-radius: 5px;
  background: color-mix(in srgb, var(--lte-text) 8%, transparent);
  color: var(--lte-muted);
  font-size: 0.8125rem;
  line-height: 1.2;
  cursor: pointer;
  transition: background-color var(--lte-fast) var(--lte-ease);
}
.ws-beat:hover {
  background: color-mix(in srgb, var(--lte-text) 14%, transparent);
}
.ws-beat small {
  color: var(--lte-ghost);
  font-size: 0.5625rem;
}
.ws-beat--timed {
  background: color-mix(in srgb, var(--lte-word) 18%, transparent);
  color: var(--lte-text);
}
.ws-beat--timed:hover {
  background: color-mix(in srgb, var(--lte-word) 28%, transparent);
}
.ws-beat--timed small {
  color: var(--lte-word);
}
.ws-beat.ws-beat--on {
  background: var(--lte-accent);
  color: var(--lte-on-accent);
}
.ws-beat.ws-beat--held {
  background: var(--lte-word);
  color: var(--lte-on-accent);
}
.ws-beat--on small,
.ws-beat--held small {
  color: color-mix(in srgb, var(--lte-on-accent) 65%, transparent);
}

.ws-flash {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: var(--lte-word);
  opacity: 0;
  animation: ws-flash 360ms linear;
  pointer-events: none;
}
@keyframes ws-flash {
  from {
    opacity: 0.45;
  }
  to {
    opacity: 0;
  }
}
/* Between two words of the selected line: a click joins them. */
.ws-join {
  position: relative;
  width: 0.5rem;
  padding: 0;
  border: none;
  background: none;
}
.ws-join::after {
  content: '+';
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--lte-text);
  font-size: 0.75rem;
  opacity: 0;
  transition: opacity var(--lte-fast) var(--lte-ease);
}
.ws-join:hover::after,
.ws-join:focus-visible::after {
  opacity: 1;
}

/* Between the characters of a word of the selected line: a click splits it there. The rule
   takes the word's own text colour, whatever the word is filled with. */
.ws-split-at {
  position: relative;
  display: inline-block;
  width: 0.5rem;
  height: 1.3em;
  margin: 0 -0.2rem;
  vertical-align: middle;
  cursor: col-resize;
}
.ws-split-at::before {
  content: '';
  position: absolute;
  inset: 0.1em 50%;
  border-left: 1px dashed transparent;
}
.ws-word:hover .ws-split-at::before {
  border-left-color: color-mix(in srgb, currentColor 40%, transparent);
}
.ws-word .ws-split-at:hover::before {
  border-left-color: currentColor;
}
.ws-empty {
  grid-column: 2;
  padding: 3rem;
  color: var(--lte-muted);
  text-align: center;
}

@media (max-width: 860px) {
  .ws {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: 11rem minmax(0, 1fr);
  }
  .ws-side {
    border-right: none;
    border-bottom: 1px solid var(--lte-line);
  }
  .ws-main {
    padding-top: 0.625rem;
  }
  .ws-head {
    flex-wrap: wrap;
  }
  .ws-head-text {
    flex-basis: 100%;
    order: 3;
    margin-left: -0.5rem;
  }
  .ws-empty {
    grid-column: 1;
  }
}
</style>
