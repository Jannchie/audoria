<script setup lang="ts">
import type { LyricsDoc } from '@audoria/lyrics-core'
import type { AudioSource, EditorLocale, Stage, VocalsStore } from '@audoria/lyrics-editor'

import { LyricsTimingEditor, mediaElementSource, prepareSave, toEditorLocale } from '@audoria/lyrics-editor'
import { useQuery } from '@tanstack/vue-query'
import { useEventListener, watchDebounced } from '@vueuse/core'
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { getMusicByIdLyricsFurigana } from '../api/sdk.gen'
import { useLyricsDoc } from '../composables/useLyrics'
import { buildDownloadUrl, fetchVocals, useMusicQuery, useUpdateLyrics, useUploadVocals } from '../composables/useMusic'
import { usePlayerState } from '../composables/usePlayerState'

const { t, locale } = useI18n()
const route = useRoute()
const router = useRouter()
const trackId = computed(() => String(route.params.id))

// The stage lives in the URL, so a reload comes back to it.
const STAGES: readonly Stage[] = ['line', 'word', 'preview', 'text']
const stage = computed<Stage>({
  get: () => STAGES.find(item => item === route.query.stage) ?? 'line',
  set: value => void router.replace({ query: { ...route.query, stage: value } }),
})
const { data: tracks, isPending: isLoadingTracks } = useMusicQuery()
const track = computed(() => tracks.value?.find(item => item.id === trackId.value))
const serverDoc = useLyricsDoc(() => track.value)
const updateLyrics = useUpdateLyrics()
const { setPlaying } = usePlayerState()

const editorLocale = computed<EditorLocale>(() => toEditorLocale(locale.value))
const draftKey = computed(() => `audoria.lyrics-draft.${trackId.value}`)

// The draft being edited, and the document it was last saved as (or loaded from).
const doc = shallowRef<LyricsDoc | null>(null)
const saved = shallowRef<LyricsDoc | null>(null)
const isDirty = computed(() => doc.value !== saved.value)
const restoredDraft = ref(false)
const justSaved = ref(false)
const message = ref('')

interface StoredDraft {
  /** The track's lyrics the draft started from; a draft over lyrics changed since is dropped. */
  baseLyrics: string | null
  doc: LyricsDoc
}

function readStoredDraft(): StoredDraft | null {
  try {
    const raw = localStorage.getItem(draftKey.value)
    return raw ? JSON.parse(raw) as StoredDraft : null
  }
  catch {
    return null
  }
}

// Load once, when the track and its lyrics are known: an unsaved draft for the same lyrics
// wins over them, and a track without lyrics starts from an empty document.
watch([track, serverDoc], ([current, loaded]) => {
  if (doc.value || !current || (current.lyrics?.trim() && !loaded)) {
    return
  }
  const initial = loaded ?? { version: 1, timing: 'word', cues: [], tracks: [] }
  const stored = readStoredDraft()
  saved.value = initial
  if (stored && stored.baseLyrics === (current.lyrics ?? null)) {
    doc.value = stored.doc
    restoredDraft.value = true
  }
  else {
    doc.value = initial
  }
}, { immediate: true })

// Debounced: a drag on the waveform edits the draft on every pointer move.
watchDebounced(doc, (value) => {
  try {
    if (value && isDirty.value) {
      localStorage.setItem(draftKey.value, JSON.stringify({ baseLyrics: track.value?.lyrics ?? null, doc: value } satisfies StoredDraft))
    }
    else {
      localStorage.removeItem(draftKey.value)
    }
  }
  catch {
    // Storage may be full or blocked; the draft just isn't kept across reloads.
  }
}, { debounce: 400 })

async function save(): Promise<void> {
  if (!doc.value || !isDirty.value || updateLyrics.isPending.value) {
    return
  }
  const check = prepareSave(doc.value)
  if (!check.ok) {
    message.value = 'incomplete' in check
      ? t('lyricsEditor.incomplete', { line: check.incomplete[0] + 1, count: check.incomplete.length })
      : check.problem
    return
  }
  message.value = ''
  const draft = doc.value
  try {
    await updateLyrics.mutateAsync({ id: trackId.value, doc: check.doc })
    saved.value = draft
    justSaved.value = true
    restoredDraft.value = false
    localStorage.removeItem(draftKey.value)
  }
  catch (error) {
    message.value = error instanceof Error ? error.message : String(error)
  }
}

useEventListener(globalThis, 'keydown', (event: KeyboardEvent) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    void save()
  }
})

// The editor plays the song through its own element, so the main player steps aside.
const audioEl = ref<HTMLAudioElement | null>(null)
const audio = shallowRef<AudioSource | null>(null)
watch(audioEl, (element) => {
  audio.value = element ? mediaElementSource(element) : null
})
onMounted(() => setPlaying(false))

// The waveform needs the whole file; the editor asks for it only once a marking stage opens.
async function loadAudioData(): Promise<ArrayBuffer> {
  const response = await fetch(buildDownloadUrl(trackId.value))
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`)
  }
  return await response.arrayBuffer()
}

// Readings of Japanese lyrics, so a kanji sung over several kana is timed kana by kana. The
// editor cuts words as it opens, so it waits for them; without them it times words whole.
const KANA_RE = /[\p{Script=Hiragana}\p{Script=Katakana}]/u
const needsReadings = computed(() => KANA_RE.test(track.value?.lyrics ?? ''))
const readingsQuery = useQuery({
  // The player's key: the readings are shared.
  queryKey: computed(() => ['lyrics-furigana', trackId.value, track.value?.lyrics] as const),
  queryFn: async () => {
    const { data } = await getMusicByIdLyricsFurigana({ path: { id: trackId.value }, throwOnError: true })
    return data.lines
  },
  enabled: needsReadings,
  staleTime: Infinity,
})
const readings = computed(() => readingsQuery.data.value ?? {})
const readingsSettled = computed(() => !needsReadings.value || readingsQuery.isSuccess.value || readingsQuery.isError.value)

// Separated vocals are kept with the track, so each song is separated once.
const uploadVocals = useUploadVocals()
const vocalsStore: VocalsStore = {
  load: async () => track.value?.hasVocals ? await fetchVocals(trackId.value) : null,
  save: async (data) => {
    await uploadVocals.mutateAsync({ id: trackId.value, analysis: data })
  },
}
</script>

<template>
  <div class="lyrics-editor-page">
    <audio
      ref="audioEl"
      :src="buildDownloadUrl(trackId)"
      preload="auto"
    />
    <header class="editor-bar">
      <RouterLink
        to="/player"
        class="icon-btn"
        :aria-label="t('lyricsEditor.back')"
        :title="t('lyricsEditor.back')"
      >
        <span
          class="i-jannchie-arrow-left"
          aria-hidden="true"
        />
      </RouterLink>
      <!-- Where you are: the tool, then the song it is open on -->
      <div class="editor-title">
        <span class="editor-crumb">{{ t('lyricsEditor.title') }}</span>
        <span
          class="editor-crumb editor-crumb--sep"
          aria-hidden="true"
        >/</span>
        <h1 class="page-title">
          {{ track?.title || track?.filename || '' }}
        </h1>
        <span
          v-if="track?.artists"
          class="editor-artist"
        >{{ track.artists }}</span>
      </div>
      <p
        v-if="message"
        class="editor-message editor-message--error"
        role="alert"
      >
        {{ message }}
      </p>
      <p
        v-else-if="restoredDraft"
        class="editor-message"
      >
        {{ t('lyricsEditor.draftRestored') }}
      </p>
      <p
        v-else-if="isDirty"
        class="editor-message editor-message--unsaved"
      >
        <span
          class="editor-dot"
          aria-hidden="true"
        />
        {{ t('lyricsEditor.unsaved') }}
      </p>
      <p
        v-else
        class="editor-message"
      >
        {{ justSaved ? t('lyricsEditor.saved') : '' }}
      </p>
      <button
        type="button"
        class="btn btn--primary btn--sm editor-save"
        :disabled="!isDirty || updateLyrics.isPending.value"
        title="Ctrl+S"
        @click="save"
      >
        {{ updateLyrics.isPending.value ? t('lyricsEditor.saving') : t('lyricsEditor.save') }}
      </button>
    </header>

    <LyricsTimingEditor
      v-if="doc && audio && readingsSettled"
      v-model:doc="doc"
      v-model:stage="stage"
      class="editor"
      :audio="audio"
      :load-audio-data="loadAudioData"
      :vocals-store="vocalsStore"
      :readings="readings"
      :locale="editorLocale"
    />
    <div
      v-else-if="!isLoadingTracks && !track"
      class="empty-state"
    >
      <span class="empty-icon">
        <span
          class="i-jannchie-music-off"
          aria-hidden="true"
        />
      </span>
      <p class="empty-title">
        {{ t('lyricsEditor.notFound') }}
      </p>
    </div>
  </div>
</template>

<style scoped>
/* Fills the shell's panel, which is the whole screen on a phone. */
.lyrics-editor-page {
  /* Half of what the back button is wider than its glyph, so the arrow sits
     on the editor's 1rem margin. */
  --bar-inset: 0.5rem;

  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  height: 100%;
  padding-top: env(safe-area-inset-top, 0px);
  box-sizing: border-box;
}

@media (pointer: coarse) {
  .lyrics-editor-page {
    --bar-inset: 0.8125rem;
  }
}

@media (min-width: 768px) {
  .lyrics-editor-page {
    /* The shell keeps the panel clear of the status bar. */
    padding-top: 0;
  }
}

/* One line of chrome: where you are, what state the draft is in, and Save.
   The editor below is a full-width tool with 1rem margins; the bar keeps to
   them. */
.editor-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 3.25rem;
  padding: 0.375rem 1rem 0.375rem calc(1rem - var(--bar-inset));
  border-bottom: 1px solid var(--line);
  box-sizing: border-box;
}

.editor-title {
  display: flex;
  flex: 0 1 auto;
  align-items: baseline;
  gap: 0.5rem;
  min-width: 4rem;
}

.editor-crumb {
  flex-shrink: 0;
  font-size: 0.8125rem;
  color: var(--text-3);
  white-space: nowrap;
}

.editor-crumb--sep {
  color: var(--text-disabled);
}

.editor-artist {
  flex: 0 100 auto;
  overflow: hidden;
  min-width: 0;
  font-size: 0.8125rem;
  color: var(--text-3);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.editor-message {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.5rem;
  margin: 0 0 0 auto;
  font-size: 0.8125rem;
  color: var(--text-3);
  text-align: right;
}

.editor-message--unsaved {
  color: var(--text-2);
}

.editor-dot {
  flex-shrink: 0;
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 50%;
  background: var(--warning);
}

.editor-message--error {
  flex-shrink: 1;
  color: var(--danger);
}

/* A phone has room for the song and the draft's state, not the rest. */
@media (max-width: 639px) {
  .editor-crumb,
  .editor-artist {
    display: none;
  }

  .editor-message {
    flex-shrink: 1;
    max-width: 45%;
    font-size: 0.75rem;
    line-height: 1.3;
  }
}

.editor {
  min-height: 0;
}

.editor-save {
  flex-shrink: 0;
}
</style>
