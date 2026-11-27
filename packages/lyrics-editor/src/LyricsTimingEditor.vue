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
          :class="{ 'lte-stage--on': stage === item.id }"
          :aria-selected="stage === item.id"
          @click="stage = item.id"
        >
          <span class="lte-stage-key">{{ item.key }}</span>{{ stageLabel(item.id) }}
        </button>
      </nav>

      <div
        class="lte-progress"
        :title="`${t.statusWord} ${counts.word} · ${t.statusLine} ${counts.line} · ${t.statusPartial} ${counts.partial} · ${t.statusUntimed} ${counts.untimed}`"
      >
        <div class="lte-strip">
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
      </div>

      <div class="lte-tools">
        <VocalsControl />
        <button
          type="button"
          class="lte-icon"
          :disabled="!canUndo"
          :title="`${t.undo} · Ctrl+Z`"
          @click="session.undo()"
        >
          <svg viewBox="1.25 1.25 21.5 21.5"><path d="M9 4.5L4.35 9.15a.5.5 0 000 .7L9 14.5m-3.94-5H14.5a5.5 5.5 0 010 11H11" /></svg>
        </button>
        <button
          type="button"
          class="lte-icon"
          :disabled="!canRedo"
          :title="`${t.redo} · Ctrl+Shift+Z`"
          @click="session.redo()"
        >
          <svg viewBox="1.25 1.25 21.5 21.5"><path d="M15 4.5l4.65 4.65a.5.5 0 010 .7L15 14.5m3.94-5H9.5a5.5 5.5 0 000 11H13" /></svg>
        </button>
        <button
          type="button"
          class="lte-icon lte-icon--text"
          :title="t.shortcuts"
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

<style scoped>
.lte {
  --lte-bg: var(--bg-primary, #121214);
  --lte-panel: var(--bg-surface, #18181b);
  --lte-raised: var(--bg-elevated, #222226);
  --lte-hover: var(--bg-hover, #28282e);
  --lte-text: var(--text-primary, #ededf0);
  --lte-muted: var(--text-tertiary, #9a9aa4);
  --lte-faint: rgba(255, 255, 255, 0.3);
  --lte-line: var(--border, rgba(255, 255, 255, 0.06));
  --lte-line-strong: var(--border-strong, rgba(255, 255, 255, 0.11));
  --lte-accent: var(--accent, #e8574a);
  --lte-accent-soft: var(--accent-soft, rgba(232, 87, 74, 0.12));
  --lte-word: #7fd1b9;
  --lte-word-soft: rgba(127, 209, 185, 0.12);
  --lte-whole: #e8b86b;
  --lte-whole-soft: rgba(232, 184, 107, 0.12);
  --lte-mono: var(--font-mono, 'Berkeley Mono', 'Sarasa Mono SC', 'Noto Sans Mono CJK SC', ui-monospace, monospace);
  --lte-sans: var(--font-sans, 'Hiragino Sans', 'Noto Sans JP', 'PingFang SC', 'Microsoft YaHei', sans-serif);
  --lte-radius: var(--radius-sm, 0.375rem);

  position: relative;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  height: 100%;
  min-height: 0;
  background: var(--lte-bg);
  color: var(--lte-text);
  font-family: var(--lte-sans);
  font-size: 13px;
}

.lte :deep(button) {
  font: inherit;
  color: inherit;
  cursor: pointer;
}
.lte :deep(button:disabled) {
  cursor: default;
  opacity: 0.35;
}

/* ── Head ── */

.lte-head {
  display: flex;
  align-items: center;
  gap: 1.5rem;
  padding: 0.6rem 1rem;
  border-bottom: 1px solid var(--lte-line);
  background: var(--lte-panel);
}
.lte-stages {
  display: flex;
  padding: 3px;
  border: 1px solid var(--lte-line);
  border-radius: calc(var(--lte-radius) + 3px);
  background: var(--lte-bg);
}
.lte-stage {
  display: flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.35rem 0.85rem;
  border: none;
  border-radius: var(--lte-radius);
  background: none;
  color: var(--lte-muted);
  font-family: var(--lte-sans) !important;
  font-size: 0.875rem !important;
  transition: background 150ms ease, color 150ms ease;
}
.lte-stage:hover {
  color: var(--lte-text);
}
.lte-stage--on {
  background: var(--lte-raised);
  color: var(--lte-text);
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.06) inset, 0 2px 8px rgba(0, 0, 0, 0.25);
}
.lte-stage-key {
  font-family: var(--lte-mono);
  font-size: 0.6875rem;
  color: var(--lte-faint);
}
.lte-stage--on .lte-stage-key {
  color: var(--lte-accent);
}

.lte-progress {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 0.35rem;
}
.lte-strip {
  display: flex;
  gap: 2px;
  height: 0.5rem;
}
.lte-strip-cell {
  flex: 1;
  min-width: 2px;
  padding: 0;
  border: none;
  border-radius: 1px;
  background: var(--lte-line-strong);
  transition: transform 120ms ease;
}
.lte-strip-cell:hover {
  transform: scaleY(1.6);
}
.lte-strip-cell--word {
  background: var(--lte-word);
}
.lte-strip-cell--line {
  background: var(--lte-whole);
}
.lte-strip-cell--partial {
  background: repeating-linear-gradient(135deg, var(--lte-word) 0 2px, transparent 2px 4px);
}
.lte-strip-cell--on {
  box-shadow: 0 0 0 1px var(--lte-text);
}
.lte-legend {
  display: flex;
  align-items: center;
  gap: 0.35rem;
  color: var(--lte-muted);
  font-size: 0.6875rem;
}
.lte-dot {
  width: 0.45rem;
  height: 0.45rem;
  margin-left: 0.6rem;
  border-radius: 1px;
}
.lte-dot:first-child {
  margin-left: 0;
}
.lte-dot--word {
  background: var(--lte-word);
}
.lte-dot--line {
  background: var(--lte-whole);
}
.lte-dot--partial {
  background: repeating-linear-gradient(135deg, var(--lte-word) 0 2px, transparent 2px 4px);
}
.lte-dot--untimed {
  background: var(--lte-line-strong);
}

.lte-tools {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}
.lte-tools > .vc {
  margin-right: 0.5rem;
}
.lte-icon {
  display: grid;
  place-items: center;
  width: 2rem;
  height: 2rem;
  padding: 0;
  border: 1px solid var(--lte-line-strong);
  border-radius: var(--lte-radius);
  background: none;
  transition: background 120ms ease;
}
.lte-icon:hover:not(:disabled) {
  background: var(--lte-hover);
}
.lte-icon svg {
  width: 1rem;
  height: 1rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.lte-icon--text {
  font-weight: 700;
}

.lte-main {
  position: relative;
  min-height: 0;
  overflow: hidden;
}

@media (max-width: 720px) {
  .lte-head {
    flex-wrap: wrap;
    gap: 0.6rem;
  }
  .lte-progress {
    flex-basis: 100%;
    order: 3;
  }
  .lte-legend {
    display: none;
  }
}
</style>
