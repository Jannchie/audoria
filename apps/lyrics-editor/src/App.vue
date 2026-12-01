<script setup lang="ts">
import type { LyricsDoc } from '@audoria/lyrics-core'
import type { AudioSource, EditorLocale } from '@audoria/lyrics-editor'
import { looksLikeTtml, lyricsDocFromText, lyricsDocFromTtml, lyricsDocToText, lyricsDocToTtml } from '@audoria/lyrics-core'
import { LyricsTimingEditor, mediaElementSource, prepareSave, toEditorLocale } from '@audoria/lyrics-editor'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'

const DRAFT_KEY = 'lyrics-editor:draft'

const locale: EditorLocale = toEditorLocale(navigator.language)
const text = {
  zh: {
    title: '逐字打轴',
    tagline: '打开一首歌和它的歌词，跟着节奏逐字打点，导出 TTML 或 LRC。',
    audio: '音频',
    lyrics: '歌词',
    pick: '选择文件',
    drop: '或拖到这里',
    paste: '粘贴 LRC、TTML 或纯文本歌词…',
    usePaste: '使用粘贴的歌词',
    restored: '已恢复上次的草稿，重新选择音频即可继续。',
    start: '开始打轴',
    exportTtml: '导出 TTML',
    exportLrc: '导出 LRC',
    close: '换一首',
    invalid: '还不能导出：',
    incomplete: (line: number, lines: number) => `第 ${line} 行还没打完${lines > 1 ? `，一共还有 ${lines} 行` : ''}。`,
    parseFailed: '读不出这份歌词：',
    privacy: '文件只在这个页面里打开，不会上传。',
  },
  ja: {
    title: '単語タイミング',
    tagline: '曲と歌詞を開いて、リズムに合わせて単語ごとにタイミングを打ち、TTML か LRC で書き出します。',
    audio: '音声',
    lyrics: '歌詞',
    pick: 'ファイルを選択',
    drop: 'またはドロップ',
    paste: 'LRC・TTML・テキストの歌詞を貼り付け…',
    usePaste: '貼り付けた歌詞を使う',
    restored: '前回の下書きを復元しました。音声を選び直すと続けられます。',
    start: 'はじめる',
    exportTtml: 'TTML を書き出す',
    exportLrc: 'LRC を書き出す',
    close: '別の曲',
    invalid: 'まだ書き出せません：',
    incomplete: (line: number, lines: number) => `${line} 行目がまだ途中です${lines > 1 ? `（残り ${lines} 行）` : ''}。`,
    parseFailed: '歌詞を読み込めません：',
    privacy: 'ファイルはこのページ内で開くだけで、アップロードされません。',
  },
  en: {
    title: 'Word Timing',
    tagline: 'Open a song and its lyrics, tap each word in time, and export TTML or LRC.',
    audio: 'Audio',
    lyrics: 'Lyrics',
    pick: 'Choose file',
    drop: 'or drop it here',
    paste: 'Paste LRC, TTML or plain lyrics…',
    usePaste: 'Use pasted lyrics',
    restored: 'Your last draft is back; choose the audio again to continue.',
    start: 'Start timing',
    exportTtml: 'Export TTML',
    exportLrc: 'Export LRC',
    close: 'Another song',
    invalid: 'Can’t export yet: ',
    incomplete: (line: number, lines: number) => `line ${line} isn’t fully timed${lines > 1 ? ` (${lines} lines left)` : ''}.`,
    parseFailed: 'Couldn’t read these lyrics: ',
    privacy: 'Files open in this page only; nothing is uploaded.',
  },
}[locale]

interface Draft {
  doc: LyricsDoc
  lyricsName: string
  audioName: string
}

function readDraft(): Draft | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY)
    return raw ? JSON.parse(raw) as Draft : null
  }
  catch {
    return null
  }
}

const draft = readDraft()
const doc = shallowRef<LyricsDoc | null>(draft?.doc ?? null)
const lyricsName = ref(draft?.lyricsName ?? '')
const audioName = ref(draft?.audioName ?? '')
const audioUrl = ref('')
// Kept to read the song again for its waveform.
const audioFile = shallowRef<File | null>(null)
const restored = ref(Boolean(draft))
const editing = ref(false)
const pasted = ref('')
const error = ref('')
const audioEl = ref<HTMLAudioElement | null>(null)
const audio = shallowRef<AudioSource | null>(null)

watch(audioEl, (element) => {
  audio.value = element ? mediaElementSource(element) : null
})

// The draft survives a reload; the audio can't be kept, so it is chosen again.
let saveTimer: ReturnType<typeof setTimeout> | undefined
watch([doc, lyricsName, audioName], () => {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    try {
      if (doc.value) {
        localStorage.setItem(DRAFT_KEY, JSON.stringify({ doc: doc.value, lyricsName: lyricsName.value, audioName: audioName.value }))
      }
    }
    catch {
      // Storage may be full or blocked; the draft just isn't kept.
    }
  }, 400)
})

function loadAudio(file: File): void {
  URL.revokeObjectURL(audioUrl.value)
  audioUrl.value = URL.createObjectURL(file)
  audioName.value = file.name
  audioFile.value = file
}

function loadLyricsText(raw: string, name: string): void {
  try {
    const parsed = looksLikeTtml(raw) ? lyricsDocFromTtml(raw) : lyricsDocFromText(raw)
    if (!parsed) {
      throw new Error('empty')
    }
    doc.value = parsed
    lyricsName.value = name
    restored.value = false
    error.value = ''
  }
  catch (error_) {
    error.value = text.parseFailed + (error_ instanceof Error ? error_.message : String(error_))
  }
}

async function onFiles(files: FileList | null | undefined, kind?: 'audio' | 'lyrics'): Promise<void> {
  for (const file of files ?? []) {
    const isAudio = kind ? kind === 'audio' : file.type.startsWith('audio/') || /\.(?:mp3|m4a|flac|wav|ogg|opus|aac)$/i.test(file.name)
    if (isAudio) {
      loadAudio(file)
    }
    else {
      loadLyricsText(await file.text(), file.name)
    }
  }
}

function onDrop(event: DragEvent): void {
  void onFiles(event.dataTransfer?.files)
}

const ready = computed(() => Boolean(doc.value && audioUrl.value))

function baseName(): string {
  return (lyricsName.value || audioName.value || 'lyrics').replace(/\.[^.]+$/, '')
}

function download(content: string, extension: string, type: string): void {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([content], { type }))
  link.download = `${baseName()}.${extension}`
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 0)
}

function exportAs(format: 'ttml' | 'lrc'): void {
  if (!doc.value) {
    return
  }
  const check = prepareSave(doc.value)
  if (!check.ok) {
    error.value = text.invalid + ('incomplete' in check ? text.incomplete(check.incomplete[0] + 1, check.incomplete.length) : check.problem)
    return
  }
  const finished = check.doc
  error.value = ''
  if (format === 'ttml') {
    download(lyricsDocToTtml(finished, { title: baseName() }), 'ttml', 'application/ttml+xml')
  }
  else {
    download(lyricsDocToText(finished), 'lrc', 'text/plain')
  }
}

function closeSong(): void {
  editing.value = false
  doc.value = null
  lyricsName.value = ''
  URL.revokeObjectURL(audioUrl.value)
  audioUrl.value = ''
  audioName.value = ''
  try {
    localStorage.removeItem(DRAFT_KEY)
  }
  catch {}
}

onBeforeUnmount(() => URL.revokeObjectURL(audioUrl.value))
</script>

<template>
  <audio
    v-if="audioUrl"
    ref="audioEl"
    :src="audioUrl"
    preload="auto"
  />

  <main
    v-if="editing && ready && audio && doc"
    class="app app--editing"
  >
    <header class="bar">
      <span class="brand"><i
        class="mark"
        aria-hidden="true"
      ><b /><b /><b /><b /><b /></i>{{ text.title }}</span>
      <span class="files">{{ audioName }}<b aria-hidden="true">·</b>{{ lyricsName }}</span>
      <span
        v-if="error"
        class="bar-error"
        role="alert"
        :title="error"
      >{{ error }}</span>
      <button
        type="button"
        class="btn btn--sm btn--ghost"
        @click="closeSong"
      >
        {{ text.close }}
      </button>
      <button
        type="button"
        class="btn btn--sm"
        @click="exportAs('lrc')"
      >
        {{ text.exportLrc }}
      </button>
      <button
        type="button"
        class="btn btn--sm btn--primary"
        @click="exportAs('ttml')"
      >
        {{ text.exportTtml }}
      </button>
    </header>
    <div class="panel">
      <LyricsTimingEditor
        v-model:doc="doc"
        class="editor"
        :audio="audio"
        :load-audio-data="audioFile ? () => audioFile!.arrayBuffer() : undefined"
        :locale="locale"
      />
    </div>
  </main>

  <main
    v-else
    class="app app--start"
    @dragover.prevent
    @drop.prevent="onDrop"
  >
    <div class="panel panel--scroll">
      <div class="start">
        <header class="hero">
          <span class="hero-mark"><i
            class="mark"
            aria-hidden="true"
          ><b /><b /><b /><b /><b /></i></span>
          <h1 class="title">
            {{ text.title }}
          </h1>
          <p class="tagline">
            {{ text.tagline }}
          </p>
        </header>

        <section class="slots">
          <label
            class="slot"
            :class="{ 'slot--filled': audioUrl }"
          >
            <span class="slot-icon"><svg
              viewBox="0 0 24 24"
              aria-hidden="true"
            ><path d="M9 17.5V6.5l10-2v11" /><circle
              cx="6.5"
              cy="17.5"
              r="2.5"
            /><circle
              cx="16.5"
              cy="15.5"
              r="2.5"
            /></svg></span>
            <span class="slot-main">
              <span class="slot-kind">{{ text.audio }}</span>
              <span class="slot-name">{{ audioUrl ? audioName : `${text.pick} · ${text.drop}` }}</span>
            </span>
            <svg
              v-if="audioUrl"
              class="slot-check"
              viewBox="0 0 24 24"
              aria-hidden="true"
            ><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
            <input
              type="file"
              accept="audio/*"
              @change="onFiles(($event.target as HTMLInputElement).files, 'audio')"
            >
          </label>
          <label
            class="slot"
            :class="{ 'slot--filled': doc }"
          >
            <span class="slot-icon"><svg
              viewBox="0 0 24 24"
              aria-hidden="true"
            ><path d="M5 7h14M5 12h14M5 17h9" /></svg></span>
            <span class="slot-main">
              <span class="slot-kind">{{ text.lyrics }}</span>
              <span class="slot-name">{{ doc ? lyricsName || '—' : `${text.pick} · ${text.drop}` }}</span>
            </span>
            <svg
              v-if="doc"
              class="slot-check"
              viewBox="0 0 24 24"
              aria-hidden="true"
            ><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
            <input
              type="file"
              accept=".lrc,.ttml,.xml,.txt,text/*"
              @change="onFiles(($event.target as HTMLInputElement).files, 'lyrics')"
            >
          </label>
          <div class="paste">
            <textarea
              v-model="pasted"
              :placeholder="text.paste"
              spellcheck="false"
            />
            <button
              type="button"
              class="btn"
              :disabled="!pasted.trim()"
              @click="loadLyricsText(pasted, 'pasted.lrc')"
            >
              {{ text.usePaste }}
            </button>
          </div>
        </section>

        <p
          v-if="restored && !audioUrl"
          class="note"
        >
          {{ text.restored }}
        </p>
        <p
          v-if="error"
          class="note note--error"
          role="alert"
        >
          {{ error }}
        </p>

        <footer class="go">
          <button
            type="button"
            class="btn btn--primary btn--lg"
            :disabled="!ready"
            @click="editing = true"
          >
            {{ text.start }}
          </button>
          <p class="privacy">
            {{ text.privacy }}
          </p>
        </footer>
      </div>
    </div>
  </main>
</template>

<style scoped>
/*
 * The window is the app base; the work sits in a panel one step lighter, inset from the
 * window's edge, as a page does in Audoria's shell.
 */
.app {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  height: 100%;
}
.app--editing {
  grid-template-rows: auto minmax(0, 1fr);
}
.panel {
  min-height: 0;
  margin: 0 0.5rem 0.5rem;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  background: var(--surface);
}
.app--start .panel {
  margin-top: 0.5rem;
}
.panel--scroll {
  overflow-y: auto;
}
.editor {
  height: 100%;
  min-height: 0;
}

/* The mark: five round-ended bars, the editor's own strip of lines in small. */
.brand {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.875rem;
  font-weight: 500;
  white-space: nowrap;
}
.mark {
  display: flex;
  align-items: center;
  gap: 2px;
  height: 14px;
}
.mark b {
  width: 2px;
  height: 100%;
  border-radius: var(--radius-full);
  background: currentColor;
}
.mark b:nth-child(1) {
  height: 43%;
}
.mark b:nth-child(2) {
  height: 72%;
}
.mark b:nth-child(4) {
  height: 57%;
}
.mark b:nth-child(5) {
  height: 29%;
}

/* ── Editing: one bar over the editor's panel ── */

.bar {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-height: 2.75rem;
  padding: 0 0.75rem 0 1rem;
}
.files {
  flex: 1 1 0;
  min-width: 0;
  margin-left: 0.5rem;
  overflow: hidden;
  color: var(--text-3);
  font-size: 0.8125rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.files b {
  margin: 0 0.375rem;
  color: var(--text-disabled);
  font-weight: 400;
}
.bar-error {
  flex: 0 1 auto;
  min-width: 0;
  margin-right: 0.25rem;
  overflow: hidden;
  color: var(--danger);
  font-size: 0.8125rem;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Buttons have no outline: light for the one action, a quiet fill otherwise, none for a ghost. */
.btn {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  height: 2rem;
  padding: 0 0.75rem;
  border: none;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  color: var(--text);
  font: inherit;
  font-size: 0.875rem;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease),
    color var(--duration-fast) var(--ease);
}
.btn:hover:not(:disabled) {
  background: var(--surface-3);
}
.btn:active:not(:disabled) {
  background: var(--surface-4);
}
.btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.btn--primary,
.btn--primary:active:not(:disabled) {
  background: var(--accent);
  color: var(--accent-contrast);
}
.btn--primary:hover:not(:disabled) {
  background: var(--accent-hover);
}
.btn--ghost {
  background: transparent;
  color: var(--text-2);
}
.btn--ghost:hover:not(:disabled) {
  background: var(--surface-3);
  color: var(--text);
}
.btn--sm {
  height: 1.75rem;
  padding: 0 0.625rem;
  font-size: 0.8125rem;
}
.btn--lg {
  height: 2.5rem;
  padding: 0 1.25rem;
}
@media (pointer: coarse) {
  .btn,
  .btn--sm {
    height: 2.5rem;
  }
}

/* ── Start: a narrow column in the panel ── */

.start {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
  max-width: 34rem;
  margin: 0 auto;
  padding: clamp(2rem, 10vh, 6rem) var(--page-pad) 3rem;
}
.hero-mark {
  display: grid;
  place-items: center;
  width: 2.5rem;
  height: 2.5rem;
  border-radius: 10px;
  background: var(--surface-2);
}
/* Small on purpose: weight carries the title, not size. */
.title {
  margin: 1rem 0 0;
  font-size: 1.125rem;
  font-weight: 500;
  letter-spacing: -0.012em;
  line-height: 1.4;
}
.tagline {
  margin: 0.25rem 0 0;
  color: var(--text-2);
  line-height: 1.6;
}

.slots {
  display: grid;
  gap: 0.5rem;
}
/* A file to choose: a filled row, lighter under the pointer, ticked once its file is in. */
.slot {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.75rem;
  min-height: 3.5rem;
  padding: 0.5rem 0.875rem 0.5rem 0.625rem;
  border-radius: var(--radius-lg);
  background: var(--surface-2);
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease),
    box-shadow var(--duration-fast) var(--ease);
}
.slot:hover {
  background: var(--surface-3);
}
.slot:has(input:focus-visible) {
  box-shadow: var(--focus-ring);
}
.slot input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}
.slot-icon {
  display: grid;
  flex: none;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
  border-radius: var(--radius-md);
  background: var(--surface-4);
  color: var(--text-2);
}
.slot-icon svg,
.slot-check {
  width: 1.125rem;
  height: 1.125rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.slot--filled .slot-icon {
  color: var(--text);
}
.slot-main {
  display: grid;
  flex: 1;
  min-width: 0;
}
.slot-kind {
  color: var(--text-3);
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1.4;
}
.slot-name {
  overflow: hidden;
  color: var(--text-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.slot--filled .slot-name {
  color: var(--text);
  font-weight: 500;
}
.slot-check {
  flex: none;
  color: var(--success);
  stroke-width: 2;
}
.paste {
  display: grid;
  gap: 0.5rem;
  justify-items: start;
  margin-top: 0.25rem;
}
.paste textarea {
  width: 100%;
  min-height: 7rem;
  padding: 0.5rem 0.625rem;
  border: none;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  color: var(--text);
  font: inherit;
  font-size: 0.8125rem;
  line-height: 1.6;
  resize: vertical;
  outline: none;
  transition:
    background-color var(--duration-fast) var(--ease),
    box-shadow var(--duration-fast) var(--ease);
}
.paste textarea::placeholder {
  color: var(--text-3);
}
.paste textarea:hover {
  background: var(--surface-3);
}
.paste textarea:focus {
  background: var(--surface-2);
  box-shadow: var(--focus-ring);
}
.note {
  margin: 0;
  color: var(--text-2);
  font-size: 0.8125rem;
}
.note--error {
  padding: 0.5rem 0.75rem;
  border-radius: var(--radius-md);
  background: var(--danger-soft);
  color: var(--danger);
}
.go {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem 1rem;
  margin-top: 0.25rem;
}
.privacy {
  flex: 1 1 12rem;
  margin: 0;
  color: var(--text-3);
  font-size: 0.75rem;
}

/* A phone has no room to inset the panel: it is the whole screen. */
@media (max-width: 767px) {
  .panel,
  .app--start .panel {
    margin: 0;
    border: none;
    border-radius: 0;
  }
  .app--editing {
    background: var(--surface);
  }
  .bar {
    padding: env(safe-area-inset-top, 0px) 0.75rem 0;
  }
}
@media (max-width: 640px) {
  .bar .brand {
    display: none;
  }
  .files {
    margin-left: 0;
  }
  /* The room goes to the buttons, and to an error when there is one. */
  .bar-error + .btn {
    margin-left: 0;
  }
  .bar:has(.bar-error) .files {
    display: none;
  }
  .bar-error {
    flex: 1 1 0;
  }
}
</style>
