<script setup lang="ts">
import type { LyricsDoc } from '@audoria/lyrics-core'
import type { AudioSource, LineStatus } from './core/index.js'
import type { EditorLocale } from './messages.js'
import type { Stage, VocalsStore } from './session.js'
import { cueText } from '@audoria/lyrics-core'
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import LineStage from './components/LineStage.vue'
import PreviewStage from './components/PreviewStage.vue'
import ShortcutsOverlay from './components/ShortcutsOverlay.vue'
import TextStage from './components/TextStage.vue'
import TransportBar from './components/TransportBar.vue'
import VocalsControl from './components/VocalsControl.vue'
import WordStage from './components/WordStage.vue'
import { lineStatus } from './core/index.js'
import { editorMessages } from './messages.js'
import { readingRanges } from './readings.js'
import { createSession, SESSION_KEY } from './session.js'

const props = withDefaults(defineProps<{
  /** The document being timed. Edits come back through `update:doc` as drafts. */
  doc: LyricsDoc
  audio: AudioSource
  /** The song's encoded audio, for drawing its waveform; without it the editor works unaided. */
  loadAudioData?: () => Promise<ArrayBuffer>
  /** Where separated vocals are kept, so a song is separated once; without it they last the session. */
  vocalsStore?: VocalsStore
  /**
   * Readings of the lyrics (furigana runs keyed by cue id, as an analyzer gives them), so words
   * under a reading of several beats can be timed beat by beat. A cue's own readings come first.
   */
  readings?: Record<string, Array<{ text: string, ruby?: string }>>
  locale?: EditorLocale
}>(), { locale: 'zh', loadAudioData: undefined, vocalsStore: undefined, readings: undefined })

const emit = defineEmits<{
  /** Every edit, as a draft: lines may be half timed. Pass it through `finishTiming` to save. */
  'update:doc': [doc: LyricsDoc]
}>()

/** The stage shown; a host can keep it, say in the URL, so a reload comes back to it. */
const stageModel = defineModel<Stage>('stage', { default: 'line' })

const t = computed(() => editorMessages(props.locale))
const session = createSession({
  initial: props.doc,
  audio: () => props.audio,
  loadAudioData: props.loadAudioData,
  vocalsStore: props.vocalsStore,
  readingsOf: cue => readingRanges(cueText(cue), props.readings?.[cue.id]),
  messages: t,
  onChange: doc => emit('update:doc', doc),
})
provide(SESSION_KEY, session)
const { doc, now, playing, duration, rate, stage, canUndo, canRedo } = session
stage.value = stageModel.value
watch(stage, (value) => {
  stageModel.value = value
})
watch(stageModel, (value) => {
  stage.value = value
})

// A different document from outside (another song) starts over; our own drafts coming back
// through v-model are ignored.
watch(() => props.doc, (incoming) => {
  if (incoming !== doc.value) {
    session.reset(incoming)
  }
})

const STAGES: Array<{ id: Stage, key: string }> = [
  { id: 'line', key: '1' },
  { id: 'word', key: '2' },
  { id: 'preview', key: '3' },
  { id: 'text', key: '4' },
]
const RATES = [0.5, 0.75, 1, 1.25]
function stageLabel(id: Stage): string {
  return { line: t.value.stageLine, word: t.value.stageWord, preview: t.value.stagePreview, text: t.value.stageText }[id]
}

// ── Completion: one segment per sung line ──

const segments = computed(() => doc.value.cues.flatMap((cue, index) => cue.words.length === 0 ? [] : [{ index, status: lineStatus(cue) }]))
const counts = computed(() => {
  const result: Record<LineStatus, number> = { word: 0, line: 0, partial: 0, untimed: 0, empty: 0 }
  for (const segment of segments.value) {
    result[segment.status]++
  }
  return result
})

// ── Transport ──

let frame = 0
function tick(): void {
  now.value = props.audio.currentTime * 1000
  playing.value = !props.audio.paused
  duration.value = props.audio.duration * 1000
  rate.value = props.audio.playbackRate || 1
  frame = requestAnimationFrame(tick)
}

function stepRate(direction: -1 | 1): void {
  const index = RATES.indexOf(rate.value)
  session.setRate(RATES[Math.min(RATES.length - 1, Math.max(0, (index === -1 ? 2 : index) + direction))])
}

// ── Keyboard: the stage first, then shortcuts that work everywhere ──

const helpOpen = ref(false)

function onKeydown(event: KeyboardEvent): void {
  const target = event.target
  if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]')) {
    return
  }
  if (helpOpen.value && (event.key === 'Escape' || event.key === '?')) {
    helpOpen.value = false
    event.preventDefault()
    return
  }
  if (session.keyHandler.value?.(event)) {
    event.preventDefault()
    return
  }
  const mod = event.ctrlKey || event.metaKey
  const key = event.key.toLowerCase()
  let handled = true
  if (mod && key === 'z') {
    if (event.shiftKey) {
      session.redo()
    }
    else {
      session.undo()
    }
  }
  else if (mod && key === 'y') {
    session.redo()
  }
  else if (mod || event.altKey) {
    handled = false
  }
  else if (key === ' ' || key === 'p') {
    session.togglePlay()
  }
  else if (event.shiftKey && (key === 'arrowleft' || key === 'arrowright')) {
    session.seek(now.value + (key === 'arrowleft' ? -3000 : 3000))
  }
  else if (key === '-' || key === '=') {
    stepRate(key === '-' ? -1 : 1)
  }
  else if (key === '?') {
    helpOpen.value = true
  }
  else {
    const target = STAGES.find(item => item.key === key)
    if (target) {
      stage.value = target.id
    }
    else {
      handled = false
    }
  }
  if (handled) {
    event.preventDefault()
  }
}

// Capture, so the editor's keys are taken before any host page shortcut (such as a player's Space) sees them.
onMounted(() => {
  session.loadVocals()
  globalThis.addEventListener('keydown', onKeydown, true)
  frame = requestAnimationFrame(tick)
})
onBeforeUnmount(() => {
  globalThis.removeEventListener('keydown', onKeydown, true)
  cancelAnimationFrame(frame)
})
</script>

<template>
  <div class="lte">
    <header class="lte-head">
      <nav
        class="lte-stages"
        role="tablist"
      >
        <button
          v-for="item in STAGES"
          :key="item.id"
          type="button"
          role="tab"
          class="lte-stage"
          :aria-selected="stage === item.id"
          @click="stage = item.id"
        >
          {{ stageLabel(item.id) }}<span class="lte-stage-key">{{ item.key }}</span>
        </button>
      </nav>

      <div
        class="lte-strip"
        :title="`${t.statusWord} ${counts.word} · ${t.statusLine} ${counts.line} · ${t.statusPartial} ${counts.partial} · ${t.statusUntimed} ${counts.untimed}`"
      >
        <button
          v-for="segment in segments"
          :key="segment.index"
          type="button"
          class="lte-strip-cell"
          :class="[`lte-strip-cell--${segment.status}`, { 'lte-strip-cell--on': segment.index === session.cursor.value.cue }]"
          :aria-label="`${segment.index + 1}`"
          @click="session.selectLine(segment.index)"
        />
      </div>

      <div class="lte-tools">
        <VocalsControl />
        <button
          type="button"
          class="lte-icon-btn"
          :disabled="!canUndo"
          :title="`${t.undo} · Ctrl+Z`"
          :aria-label="t.undo"
          @click="session.undo()"
        >
          <svg
            class="lte-glyph"
            viewBox="1.25 1.25 21.5 21.5"
            aria-hidden="true"
          ><path d="M9 4.5L4.35 9.15a.5.5 0 000 .7L9 14.5m-3.94-5H14.5a5.5 5.5 0 010 11H11" /></svg>
        </button>
        <button
          type="button"
          class="lte-icon-btn"
          :disabled="!canRedo"
          :title="`${t.redo} · Ctrl+Shift+Z`"
          :aria-label="t.redo"
          @click="session.redo()"
        >
          <svg
            class="lte-glyph"
            viewBox="1.25 1.25 21.5 21.5"
            aria-hidden="true"
          ><path d="M15 4.5l4.65 4.65a.5.5 0 010 .7L15 14.5m3.94-5H9.5a5.5 5.5 0 000 11H13" /></svg>
        </button>
        <button
          type="button"
          class="lte-icon-btn lte-help"
          :title="t.shortcuts"
          :aria-label="t.shortcuts"
          @click="helpOpen = true"
        >
          ?
        </button>
      </div>
    </header>

    <main class="lte-main">
      <LineStage v-if="stage === 'line'" />
      <WordStage v-else-if="stage === 'word'" />
      <TextStage v-else-if="stage === 'text'" />
      <PreviewStage v-else />
    </main>

    <TransportBar />

    <ShortcutsOverlay
      v-if="helpOpen"
      @close="helpOpen = false"
    />
  </div>
</template>

<!--
  Controls shared by every part of the editor. Unscoped, and kept at the specificity of one class
  (`:where`), so a component's own scoped rule for the same element always wins.

  As on the host, a control has no outline: its fill says what it is. Nothing is marked as chosen
  by a line under it; the chosen one is a filled, rounded block.
-->
<style>
:where(.lte) button {
  font: inherit;
  letter-spacing: inherit;
  color: inherit;
  cursor: pointer;
}
/* Above a host's reset, which may well set a button's opacity back to 1. */
:where(.lte) button:disabled {
  cursor: default;
  opacity: 0.45;
}
:where(.lte) :focus-visible {
  outline: 2px solid var(--lte-focus);
  outline-offset: 2px;
}
/* Fields show focus through their own ring. */
:where(.lte) :where(input, textarea, select):focus-visible {
  outline: none;
}
:where(.lte) * {
  scrollbar-width: thin;
  scrollbar-color: var(--lte-line-strong) transparent;
}

/* No variant: a quiet filled button. */
:where(.lte) .lte-btn {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  height: 1.75rem;
  padding: 0 0.625rem;
  border: none;
  border-radius: var(--lte-radius);
  background: var(--lte-panel);
  color: var(--lte-text);
  font-size: 0.8125rem;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  transition:
    background-color var(--lte-fast) var(--lte-ease),
    color var(--lte-fast) var(--lte-ease);
}
:where(.lte) .lte-btn:hover:not(:disabled) {
  background: var(--lte-hover);
}
:where(.lte) .lte-btn:active:not(:disabled) {
  background: var(--lte-raised);
}
/* The one action of a view. */
:where(.lte) .lte-btn--primary,
:where(.lte) .lte-btn--primary:active:not(:disabled) {
  background: var(--lte-accent);
  color: var(--lte-on-accent);
}
:where(.lte) .lte-btn--primary:hover:not(:disabled) {
  background: var(--lte-accent-hover);
}
:where(.lte) .lte-btn--ghost {
  background: transparent;
  color: var(--lte-muted);
}
:where(.lte) .lte-btn--ghost:hover:not(:disabled) {
  background: var(--lte-hover);
  color: var(--lte-text);
}

/* A square button holding one glyph. */
:where(.lte) .lte-icon-btn {
  display: inline-grid;
  flex: none;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  padding: 0;
  border: none;
  border-radius: var(--lte-radius);
  background: transparent;
  color: var(--lte-muted);
  transition:
    background-color var(--lte-fast) var(--lte-ease),
    color var(--lte-fast) var(--lte-ease);
}
:where(.lte) .lte-icon-btn:hover:not(:disabled) {
  background: var(--lte-hover);
  color: var(--lte-text);
}
:where(.lte) .lte-icon-btn:active:not(:disabled) {
  background: var(--lte-raised);
}
:where(.lte) .lte-icon-btn--sm {
  width: 1.5rem;
  height: 1.5rem;
  border-radius: var(--lte-radius-sm);
}

/* Fingers need more to land on than a pointer does. */
@media (pointer: coarse) {
  :where(.lte) .lte-btn {
    height: 2.5rem;
    padding: 0 0.875rem;
  }
  :where(.lte) .lte-icon-btn,
  :where(.lte) .lte-icon-btn--sm {
    width: 2.5rem;
    height: 2.5rem;
  }
}

/* On a floating panel every fill steps up once more. */
:where(.lte-float) .lte-btn:not(.lte-btn--primary, .lte-btn--ghost) {
  background: var(--lte-raised);
}
:where(.lte-float) .lte-btn:not(.lte-btn--primary):hover:not(:disabled),
:where(.lte-float) .lte-icon-btn:hover:not(:disabled) {
  background: var(--lte-line-hi);
}

:where(.lte) .lte-glyph {
  width: 1rem;
  height: 1rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* A text button: it only brightens under the pointer. */
:where(.lte) .lte-link {
  padding: 0;
  border: none;
  background: none;
  color: var(--lte-muted);
  font-size: 0.8125rem;
  font-weight: 500;
  white-space: nowrap;
  transition: color var(--lte-fast) var(--lte-ease);
}
:where(.lte) .lte-link:hover:not(:disabled) {
  color: var(--lte-text);
}

/* A pill. As a span it is a small label; as a button it is a filter, filled light while `aria-pressed`. */
:where(.lte) .lte-tag {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.375rem;
  height: 1.25rem;
  padding: 0 0.5rem;
  border: none;
  border-radius: var(--lte-radius-full);
  /* A tint rather than a surface, so it shows on any row, chosen or not. */
  background: color-mix(in srgb, var(--lte-text) 9%, transparent);
  color: var(--lte-muted);
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
}
:where(.lte) button.lte-tag {
  height: 1.5rem;
  padding: 0 0.625rem;
  background: var(--lte-panel);
  font-size: 0.75rem;
  transition:
    background-color var(--lte-fast) var(--lte-ease),
    color var(--lte-fast) var(--lte-ease);
}
:where(.lte) button.lte-tag:hover {
  background: var(--lte-hover);
  color: var(--lte-text);
}
:where(.lte) button.lte-tag[aria-pressed='true'] {
  background: var(--lte-accent);
  color: var(--lte-on-accent);
}
@media (pointer: coarse) {
  :where(.lte) button.lte-tag {
    height: 2rem;
    padding: 0 0.75rem;
  }
}

/* A filled field; focus is a soft ring around it. */
:where(.lte) .lte-field {
  min-width: 0;
  padding: 0.3125rem 0.625rem;
  border: none;
  border-radius: var(--lte-radius);
  background: var(--lte-panel);
  color: var(--lte-text);
  font: inherit;
  letter-spacing: inherit;
  outline: none;
  transition:
    background-color var(--lte-fast) var(--lte-ease),
    box-shadow var(--lte-fast) var(--lte-ease);
}
:where(.lte) .lte-field::placeholder {
  color: var(--lte-faint);
}
:where(.lte) .lte-field:hover {
  background: var(--lte-hover);
}
:where(.lte) .lte-field:focus {
  background: var(--lte-panel);
  box-shadow: var(--lte-focus-ring);
}
:where(.lte-float) .lte-field,
:where(.lte-float) .lte-field:focus {
  background: var(--lte-raised);
}
:where(.lte-float) .lte-field:hover:not(:focus) {
  background: var(--lte-line-hi);
}

/* A key cap. */
:where(.lte) .lte-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.375rem;
  height: 1.375rem;
  padding: 0 0.375rem;
  border-radius: var(--lte-radius-sm);
  background: var(--lte-raised);
  color: var(--lte-muted);
  font-family: var(--lte-mono);
  font-size: 0.6875rem;
  font-weight: 400;
  line-height: 1;
  letter-spacing: 0;
  white-space: nowrap;
}

/* Timecodes are read digit against digit, so they are set in the monospace face. */
:where(.lte) .lte-timecode {
  font-family: var(--lte-mono);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0;
}

/* The surface of anything that floats over the stage. */
:where(.lte) .lte-float {
  border: 1px solid var(--lte-line-strong);
  border-radius: var(--lte-radius-lg);
  background: var(--lte-pop);
  box-shadow: var(--lte-shadow);
}

/*
 * A line's state as a dot: its colour says how the line is timed (word by word, or as a whole),
 * half of it that the line is only part done.
 */
:where(.lte) .lte-dot {
  flex: none;
  width: 0.4375rem;
  height: 0.4375rem;
  border-radius: 50%;
  background: var(--lte-line-hi);
}
:where(.lte) .lte-dot--word {
  background: var(--lte-word);
}
:where(.lte) .lte-dot--line {
  background: var(--lte-whole);
}
:where(.lte) .lte-dot--partial {
  background: linear-gradient(90deg, var(--lte-word) 50%, var(--lte-line-hi) 50%);
}
</style>

<style scoped>
.lte {
  /*
   * Everything is read from the page the editor is on (Audoria's tokens, see web/src/style.css),
   * with those same values to fall back on where the page defines none.
   *
   * Surfaces, each a step lighter: the stage, what lies on it (cards, fields, quiet buttons),
   * hover, chosen or pressed; and the ground of what floats.
   */
  --lte-bg: var(--surface, #1d1d20);
  --lte-panel: var(--surface-2, #26262a);
  --lte-hover: var(--surface-3, #2d2d32);
  --lte-raised: var(--surface-4, #35353b);
  --lte-pop: var(--pop, #2a2a2f);
  --lte-scrim: var(--scrim, rgba(0, 0, 0, 0.5));
  --lte-shadow: var(--shadow-pop, none);
  /* Text: read, secondary, numerals and ticks, placeholders. */
  --lte-text: var(--text, #ededf0);
  --lte-muted: var(--text-2, #a1a1aa);
  --lte-faint: var(--text-3, #7c7c86);
  --lte-ghost: var(--text-disabled, #5a5a62);
  /* Lines part the editor's regions and rule the timeline; no control is drawn with one. */
  --lte-line: var(--line, #2a2a2f);
  --lte-line-strong: var(--line-2, #38383f);
  --lte-line-hi: var(--line-3, #48484f);
  /* The accent is a light fill: the one action, the cursor, where the song is. */
  --lte-accent: var(--accent, #ededf0);
  --lte-accent-hover: var(--accent-hover, #d6d6db);
  --lte-on-accent: var(--accent-contrast, #1d1d20);
  --lte-danger: var(--danger, #f0645a);
  --lte-focus: var(--focus, rgba(237, 237, 240, 0.6));
  --lte-focus-ring: var(--focus-ring, 0 0 0 2px rgba(237, 237, 240, 0.18));
  /* The only colours of the editor's own: a line timed word by word, and one timed as a whole. */
  --lte-word: #6fcbb2;
  --lte-word-soft: color-mix(in srgb, var(--lte-word) 14%, transparent);
  --lte-word-line: color-mix(in srgb, var(--lte-word) 50%, transparent);
  --lte-whole: #e0b877;
  --lte-whole-soft: color-mix(in srgb, var(--lte-whole) 14%, transparent);
  --lte-mono: var(--font-mono, 'Berkeley Mono', 'Sarasa Mono SC', 'Noto Sans Mono CJK SC', ui-monospace, monospace);
  --lte-sans: var(--font-sans, 'Inter', 'HarmonyOS Sans SC', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', 'Noto Sans JP', system-ui, sans-serif);
  --lte-radius-sm: var(--radius-sm, 6px);
  --lte-radius: var(--radius-md, 8px);
  --lte-radius-lg: var(--radius-lg, 12px);
  --lte-radius-full: var(--radius-full, 999px);
  --lte-fast: var(--duration-fast, 120ms);
  --lte-base: var(--duration-base, 160ms);
  --lte-ease: var(--ease, cubic-bezier(0.2, 0, 0, 1));
  /* The margin every region keeps to. */
  --lte-pad: 1rem;

  position: relative;
  display: grid;
  /* One column that never grows past the host, whatever a stage holds. */
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr) auto;
  min-width: 0;
  height: 100%;
  min-height: 0;
  background: var(--lte-bg);
  color: var(--lte-text);
  font-family: var(--lte-sans);
  font-size: 0.875rem;
  line-height: 1.5;
}

/* ── Head: stages, the song's lines at a glance, tools ── */

.lte-head {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 0.625rem var(--lte-pad) 0.5rem;
}
/* The stages are a segmented control: the one shown is a filled block in its well. */
.lte-stages {
  display: flex;
  flex: none;
  gap: 2px;
  padding: 2px;
  border-radius: 10px;
  background: var(--lte-panel);
}
.lte-stage {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  height: 1.75rem;
  padding: 0 0.75rem;
  border: none;
  border-radius: var(--lte-radius);
  background: none;
  color: var(--lte-muted);
  font-size: 0.8125rem;
  font-weight: 500;
  white-space: nowrap;
  transition:
    background-color var(--lte-fast) var(--lte-ease),
    color var(--lte-fast) var(--lte-ease);
}
.lte-stage:hover {
  color: var(--lte-text);
}
/* Inside its block, so the ring doesn't run over the well or the next stage. */
.lte-stage:focus-visible {
  outline-offset: -2px;
}
.lte-stage[aria-selected='true'] {
  background: var(--lte-raised);
  color: var(--lte-text);
}
/* The key that picks the stage, as a menu shows a shortcut. */
.lte-stage-key {
  color: var(--lte-ghost);
  font-size: 0.6875rem;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.lte-stage[aria-selected='true'] .lte-stage-key {
  color: var(--lte-faint);
}

/* One round-ended bar per sung line: coloured by how it is timed, as tall as it is done. */
.lte-strip {
  display: flex;
  flex: 1;
  min-width: 0;
  height: 1.5rem;
  overflow: hidden;
}
.lte-strip-cell {
  display: grid;
  flex: 1;
  place-items: center;
  min-width: 1px;
  max-width: 0.75rem;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: none;
  transition: background-color var(--lte-fast) var(--lte-ease);
}
.lte-strip-cell::before {
  content: '';
  /* Narrower than its cell, so the bars of a long song still stand apart. */
  width: min(3px, 66%);
  height: 3px;
  border-radius: var(--lte-radius-full);
  background: var(--lte-line-hi);
}
.lte-strip-cell:hover {
  background: var(--lte-hover);
}
.lte-strip-cell--word::before {
  height: 14px;
  background: var(--lte-word);
}
.lte-strip-cell--line::before {
  height: 14px;
  background: var(--lte-whole);
}
.lte-strip-cell--partial::before {
  height: 8px;
  background: var(--lte-word);
}
/* The selected line: its bar stands on a filled block. */
.lte-strip-cell--on,
.lte-strip-cell--on:hover {
  background: var(--lte-raised);
}

.lte-tools {
  display: flex;
  flex: none;
  align-items: center;
  gap: 0.125rem;
}
.lte-tools > .vc {
  margin-right: 0.375rem;
}
.lte-help {
  font-size: 0.875rem;
  font-weight: 500;
}

.lte-main {
  position: relative;
  min-height: 0;
  overflow: hidden;
}

@media (max-width: 640px) {
  /* Two rows: the stages, then the lines beside the tools. */
  .lte-head {
    flex-wrap: wrap;
    gap: 0.5rem 0.75rem;
  }
  .lte-stages {
    flex: 1 1 100%;
  }
  .lte-stage {
    flex: 1;
    height: 2rem;
    padding: 0 0.25rem;
  }
  /* No keyboard to pick a stage with. */
  .lte-stage-key {
    display: none;
  }
}
</style>
