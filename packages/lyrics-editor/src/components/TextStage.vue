<script setup lang="ts">
import type { LyricsCue } from '@audoria/lyrics-core'
import { cueText } from '@audoria/lyrics-core'
import { computed, nextTick, ref } from 'vue'
import { addTranslation, fillTrack, isCreditLine, isSung, removeTrack, setCueText, setReading, setTrackLang, setTrackLine, translationTracks } from '../core/index.js'
import { mergeReadings } from '../core/split.js'
import { useSession } from '../session.js'

const session = useSession()
const { doc, t } = session

const tracks = computed(() => translationTracks(doc.value))
const lines = computed(() => doc.value.cues.flatMap((cue, index) => cue.words.length > 0 ? [{ index, cue }] : []))

const languageNames = new Intl.DisplayNames(undefined, { type: 'language' })
function languageName(lang: string): string {
  try {
    return lang === 'und' ? '?' : languageNames.of(lang) ?? lang
  }
  catch {
    return lang
  }
}

// ── Readings: the line's text in runs, those under a reading shown with it ──

interface Run {
  text: string
  start: number
  end: number
  reading?: string
  /** Set by hand, rather than found by the analyzer. */
  own: boolean
  /** Kanji, which can be given a reading. */
  kanji: boolean
}

const KANJI_RE = /[\p{Script=Han}〆ヶ]+/gu

function runsOf(cue: LyricsCue): Run[] {
  const text = cueText(cue)
  const own = cue.ruby ?? []
  const runs: Run[] = []
  let at = 0
  // Text without a reading, with its kanji as runs of their own, so they can be given one.
  const addPlain = (to: number): void => {
    const piece = text.slice(at, to)
    let last = 0
    for (const match of piece.matchAll(KANJI_RE)) {
      if (match.index > last) {
        runs.push({ text: piece.slice(last, match.index), start: at + last, end: at + match.index, own: false, kanji: false })
      }
      runs.push({ text: match[0], start: at + match.index, end: at + match.index + match[0].length, own: false, kanji: true })
      last = match.index + match[0].length
    }
    if (last < piece.length) {
      runs.push({ text: piece.slice(last), start: at + last, end: to, own: false, kanji: false })
    }
    at = to
  }
  for (const range of mergeReadings(own, session.readingsOf(cue))) {
    if (range.start > at) {
      addPlain(range.start)
    }
    const mine = own.some(item => item.start === range.start && item.end === range.end)
    runs.push({ text: text.slice(range.start, range.end), start: range.start, end: range.end, reading: range.reading, own: mine, kanji: true })
    at = range.end
  }
  addPlain(text.length)
  return runs
}

const editingReading = ref<{ cue: number, start: number, end: number, value: string } | null>(null)

function editReading(cue: number, run: Run): void {
  editingReading.value = { cue, start: run.start, end: run.end, value: run.reading ?? '' }
}

/** Keeps the reading typed: blank goes back to the analyzer's, if there is one. */
function saveReading(): void {
  const editing = editingReading.value
  editingReading.value = null
  const cue = editing && doc.value.cues[editing.cue]
  if (!editing || !cue) {
    return
  }
  const range = { start: editing.start, end: editing.end }
  const found = session.readingsOf(cue).find(item => item.start === range.start && item.end === range.end)?.reading
  const own = cue.ruby?.find(item => item.start === range.start && item.end === range.end)?.reading
  const value = editing.value.trim()
  if (value === (own ?? found ?? '')) {
    return
  }
  session.apply(value && value !== found
    ? setReading(doc.value, editing.cue, range, value)
    : setReading(doc.value, editing.cue, range, undefined, found))
}

// ── The text itself ──

const editingText = ref<{ cue: number, value: string } | null>(null)

function saveText(): void {
  const editing = editingText.value
  editingText.value = null
  const cue = editing && doc.value.cues[editing.cue]
  if (editing && cue && editing.value.trim() && editing.value !== cueText(cue)) {
    session.apply(setCueText(doc.value, editing.cue, editing.value, session.readingsOf))
  }
}

function focusOnMount(element: unknown): void {
  if (element instanceof HTMLInputElement) {
    void nextTick(() => {
      element.focus()
      element.select()
    })
  }
}

// ── Translations ──

const LANGUAGES = ['zh', 'zh-Hant', 'en', 'ja', 'ko']
const newLanguage = ref('zh')

function setLine(track: number, cueId: string, text: string): void {
  session.apply(setTrackLine(doc.value, track, cueId, text), `translation:${track}:${cueId}`)
}

// Pasted translations go to the sung lines in order: credits and blank lines are skipped.
const pasting = ref<{ track: number, text: string } | null>(null)

function savePaste(): void {
  const paste = pasting.value
  pasting.value = null
  if (paste) {
    const sung = doc.value.cues.filter(cue => cue.words.length > 0 && isSung(cue)).map(cue => cue.id)
    session.apply(fillTrack(doc.value, paste.track, sung, paste.text))
  }
}
</script>

<template>
  <div class="tx">
    <header class="tx-head">
      <p class="tx-hint">
        {{ t.textHint }}
      </p>
      <div class="tx-tracks">
        <span class="tx-tracks-label">{{ t.textTranslations }}</span>
        <span
          v-for="{ index, track } in tracks"
          :key="index"
          class="tx-track"
        >
          <select
            class="tx-track-lang"
            :value="track.lang"
            @change="session.apply(setTrackLang(doc, index, ($event.target as HTMLSelectElement).value))"
          >
            <option
              v-for="lang in LANGUAGES.includes(track.lang) ? LANGUAGES : [track.lang, ...LANGUAGES]"
              :key="lang"
              :value="lang"
            >{{ languageName(lang) }}</option>
          </select>
          <button
            type="button"
            class="tx-link"
            @click="pasting = { track: index, text: '' }"
          >{{ t.textPaste }}</button>
          <button
            type="button"
            class="tx-remove"
            :title="t.textRemoveTrack"
            @click="session.apply(removeTrack(doc, index))"
          >×</button>
        </span>
        <span class="tx-add">
          <select v-model="newLanguage">
            <option
              v-for="lang in LANGUAGES"
              :key="lang"
              :value="lang"
            >{{ languageName(lang) }}</option>
          </select>
          <button
            type="button"
            class="tx-link"
            @click="session.apply(addTranslation(doc, newLanguage))"
          >+ {{ t.textAddTranslation }}</button>
        </span>
      </div>
    </header>

    <ol class="tx-list">
      <li
        v-for="{ index, cue } in lines"
        :key="cue.id"
        class="tx-line"
        :class="{ 'tx-line--credit': isCreditLine(cue) }"
      >
        <span class="tx-num">{{ String(index + 1).padStart(2, '0') }}</span>
        <div class="tx-body">
          <div class="tx-text-row">
            <input
              v-if="editingText?.cue === index"
              :ref="focusOnMount"
              v-model="editingText.value"
              class="tx-text-input"
              spellcheck="false"
              @keydown.enter.prevent="saveText"
              @keydown.esc.prevent="editingText = null"
              @blur="saveText"
            >
            <p
              v-else
              class="tx-text"
            >
              <template
                v-for="run in runsOf(cue)"
                :key="run.start"
              >
                <ruby
                  v-if="run.kanji"
                  class="tx-run"
                  :class="{ 'tx-run--own': run.own, 'tx-run--bare': !run.reading }"
                  :title="t.textReadingHint"
                  @click="editReading(index, run)"
                >{{ run.text }}<rt><input
                  v-if="editingReading?.cue === index && editingReading.start === run.start"
                  :ref="focusOnMount"
                  v-model="editingReading.value"
                  class="tx-reading-input"
                  :size="Math.max(2, editingReading.value.length + 1)"
                  spellcheck="false"
                  @click.stop
                  @keydown.enter.prevent="saveReading"
                  @keydown.esc.prevent="editingReading = null"
                  @blur="saveReading"
                ><template v-else>{{ run.reading ?? '+' }}</template></rt></ruby>
                <span v-else>{{ run.text }}</span>
              </template>
            </p>
            <button
              v-if="editingText?.cue !== index"
              type="button"
              class="tx-edit"
              :title="t.textEditText"
              @click="editingText = { cue: index, value: cueText(cue) }"
            >
              ✎
            </button>
          </div>
          <label
            v-for="{ index: track, track: item } in tracks"
            :key="track"
            class="tx-translation"
          >
            <span class="tx-lang">{{ item.lang }}</span>
            <input
              :value="item.lines[cue.id] ?? ''"
              spellcheck="false"
              @change="setLine(track, cue.id, ($event.target as HTMLInputElement).value)"
            >
          </label>
        </div>
      </li>
    </ol>

    <div
      v-if="pasting"
      class="tx-paste"
      @click.self="pasting = null"
    >
      <div class="tx-paste-panel">
        <p class="tx-hint">
          {{ t.textPasteHint }}
        </p>
        <textarea
          v-model="pasting.text"
          rows="14"
          spellcheck="false"
        />
        <footer class="tx-paste-foot">
          <button
            type="button"
            class="tx-ghost"
            @click="pasting = null"
          >
            {{ t.suggestCancel }}
          </button>
          <button
            type="button"
            class="tx-primary"
            :disabled="!pasting.text.trim()"
            @click="savePaste"
          >
            {{ t.textPasteApply }}
          </button>
        </footer>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tx {
  position: relative;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  height: 100%;
  font-family: var(--lte-sans);
}
.tx-head {
  display: grid;
  gap: 0.6rem;
  padding: 0.8rem 1.25rem;
  border-bottom: 1px solid var(--lte-line);
}
.tx-hint {
  margin: 0;
  color: var(--lte-muted);
  font-size: 0.8125rem;
}
.tx-tracks {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.8125rem;
}
.tx-tracks-label {
  color: var(--lte-faint);
}
.tx-track {
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
  padding: 0.2rem 0.3rem 0.2rem 0.65rem;
  border: 1px solid var(--lte-line-strong);
  border-radius: 999px;
  color: var(--lte-text);
}
.tx-track-lang {
  border: none;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.tx-add {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
}
.tx-add select {
  padding: 0.2rem 0.3rem;
  border: 1px solid var(--lte-line-strong);
  border-radius: var(--lte-radius);
  background: var(--lte-bg);
  color: var(--lte-text);
  font: inherit;
}
.tx-link {
  padding: 0;
  border: none;
  background: none;
  color: var(--lte-accent) !important;
  font: inherit !important;
}
.tx-remove {
  width: 1.2rem;
  height: 1.2rem;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: none;
  color: var(--lte-muted) !important;
  line-height: 1;
}
.tx-remove:hover {
  background: var(--lte-hover);
  color: var(--lte-accent) !important;
}

.tx-list {
  margin: 0;
  padding: 0.75rem 1.25rem 3rem;
  overflow-y: auto;
  list-style: none;
}
.tx-line {
  display: grid;
  grid-template-columns: 2rem minmax(0, 1fr);
  gap: 0.75rem;
  max-width: 60rem;
  padding: 0.6rem 0;
  border-bottom: 1px solid var(--lte-line);
}
.tx-num {
  padding-top: 0.9rem;
  color: var(--lte-faint);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
}
.tx-body {
  display: grid;
  gap: 0.35rem;
  min-width: 0;
}
.tx-text-row {
  display: flex;
  align-items: flex-end;
  gap: 0.5rem;
}
.tx-text {
  margin: 0;
  color: var(--lte-text);
  font-size: 1.3rem;
  line-height: 2.1;
}
.tx-line--credit .tx-text {
  color: var(--lte-muted);
  font-size: 1rem;
}
.tx-run {
  border-radius: 3px;
  cursor: pointer;
}
.tx-run:hover {
  background: var(--lte-hover);
}
.tx-run rt {
  color: var(--lte-muted);
  font-size: 0.5em;
}
/* Readings set by hand stand out from the analyzer's. */
.tx-run--own rt {
  color: var(--lte-accent);
}
/* Kanji without a reading: a faint + offers one. */
.tx-run--bare rt {
  color: transparent;
}
.tx-run--bare:hover rt {
  color: var(--lte-faint);
}
.tx-reading-input {
  padding: 0 0.15rem;
  border: 1px solid var(--lte-accent);
  border-radius: 3px;
  background: var(--lte-bg);
  color: var(--lte-text);
  font: inherit;
  font-size: 1.1em;
  text-align: center;
  outline: none;
}
.tx-text-input {
  flex: 1;
  padding: 0.35rem 0.5rem;
  border: 1px solid var(--lte-accent);
  border-radius: var(--lte-radius);
  background: var(--lte-bg);
  color: var(--lte-text);
  font: inherit;
  font-size: 1.15rem;
  outline: none;
}
.tx-edit {
  margin-bottom: 0.55rem;
  padding: 0.1rem 0.35rem;
  border: none;
  border-radius: 3px;
  background: none;
  color: var(--lte-faint) !important;
  opacity: 0;
  transition: opacity 120ms ease;
}
.tx-line:hover .tx-edit {
  opacity: 1;
}
.tx-edit:hover {
  background: var(--lte-hover);
  color: var(--lte-text) !important;
}
.tx-translation {
  display: grid;
  grid-template-columns: 3.5rem minmax(0, 1fr);
  align-items: center;
  gap: 0.5rem;
}
.tx-lang {
  color: var(--lte-faint);
  font-family: var(--lte-mono);
  font-size: 0.6875rem;
  text-align: right;
}
.tx-translation input {
  padding: 0.3rem 0.5rem;
  border: 1px solid transparent;
  border-radius: var(--lte-radius);
  background: var(--lte-panel);
  color: var(--lte-text);
  font: inherit;
  font-size: 0.9375rem;
  outline: none;
}
.tx-translation input:hover {
  border-color: var(--lte-line-strong);
}
.tx-translation input:focus {
  border-color: var(--lte-accent);
}

.tx-paste {
  position: absolute;
  inset: 0;
  z-index: 5;
  display: grid;
  place-items: center;
  background: rgba(0, 0, 0, 0.5);
}
.tx-paste-panel {
  display: grid;
  gap: 0.75rem;
  width: min(36rem, calc(100% - 2rem));
  padding: 1rem;
  border: 1px solid var(--lte-line-strong);
  border-radius: calc(var(--lte-radius) + 4px);
  background: var(--lte-raised);
}
.tx-paste-panel textarea {
  padding: 0.6rem;
  border: 1px solid var(--lte-line-strong);
  border-radius: var(--lte-radius);
  background: var(--lte-bg);
  color: var(--lte-text);
  font: inherit;
  line-height: 1.6;
  resize: vertical;
  outline: none;
}
.tx-paste-foot {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
}
.tx-ghost,
.tx-primary {
  padding: 0.45rem 1rem;
  border-radius: 999px;
  font: inherit !important;
}
.tx-ghost {
  border: 1px solid var(--lte-line-strong);
  background: none;
  color: var(--lte-muted) !important;
}
.tx-primary {
  border: none;
  background: var(--lte-accent);
  color: #fff !important;
  font-weight: 600 !important;
}
.tx-primary:disabled {
  opacity: 0.4;
}
</style>
