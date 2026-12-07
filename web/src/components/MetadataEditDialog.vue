<script setup lang="ts">
import type { Music } from '../api/types.gen'
import { isLrcFormat, looksLikeTtml, lyricsDocToTtml } from '@audoria/lyrics-core'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDialogFocus } from '../composables/useDialogFocus'
import { useLyricsDoc } from '../composables/useLyrics'
import { resolveApiUrl, useDeleteCover, useUpdateCover, useUpdateMusic } from '../composables/useMusic'
import { getSourceDisplay } from '../utils/source'
import LazyCoverImage from './LazyCoverImage.vue'

const props = defineProps<{
  open: boolean
  track: Music | null
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'saved', track: Music): void
}>()

const updateMutation = useUpdateMusic()
const coverMutation = useUpdateCover()
const deleteCoverMutation = useDeleteCover()
const { t } = useI18n()

const title = ref('')
const artists = ref('')
const album = ref('')
const source = ref('')
const lyrics = ref('')
const error = ref('')

const panelRef = ref<HTMLElement | null>(null)
const isOpen = computed(() => props.open && props.track !== null)
// Focus the panel rather than the first field so mobile keyboards stay closed.
const { onKeydown: trapFocus } = useDialogFocus(isOpen, panelRef, { initialFocus: () => panelRef.value })

const pendingCoverFile = ref<File | null>(null)
const pendingCoverPreview = ref<string | null>(null)
const removeCoverPending = ref(false)

const sourcePresets: string[] = [
  'NeteaseMusicClient',
  'QQMusicClient',
  'KuwoMusicClient',
  'MiguMusicClient',
  'JamendoMusicClient',
  'Bilibili',
  'Youtube',
]

// Lyrics edited into a document show as their LRC rendering, the readable form: saved back, LRC
// is merged line by line, so every line left as it is keeps its word timing. TTML, which carries
// all of it, is a switch away. Lyrics are sent back only when changed, so a save of other fields
// leaves them as they are.
const lyricsDoc = useLyricsDoc(() => props.track)
const lyricsView = ref<'lrc' | 'ttml'>('lrc')
const initialLyrics = computed(() => {
  const track = props.track
  if (track?.hasLyricsDoc && lyricsView.value === 'ttml') {
    return lyricsDoc.value ? lyricsDocToTtml(lyricsDoc.value, track) : ''
  }
  return track?.lyrics ?? ''
})
const lyricsEdited = computed(() => lyrics.value !== initialLyrics.value)

function showLyricsAs(view: 'lrc' | 'ttml'): void {
  // Switching would throw away what has been typed.
  if (!lyricsEdited.value) {
    lyricsView.value = view
    lyrics.value = initialLyrics.value
  }
}
watch(initialLyrics, (value, previous) => {
  // The document arrives after the dialog opens; don't overwrite what has been typed since.
  if (lyrics.value === (previous ?? '')) {
    lyrics.value = value
  }
})

const lyricsMode = computed<'lrc' | 'ttml' | 'plain' | 'empty'>(() => {
  const raw = lyrics.value.trim()
  if (!raw) {
    return 'empty'
  }
  if (looksLikeTtml(raw)) {
    return 'ttml'
  }
  return isLrcFormat(raw) ? 'lrc' : 'plain'
})

const existingCoverUrl = computed(() => {
  if (!props.track?.coverUrl) {
    return ''
  }
  return resolveApiUrl(props.track.coverUrl)
})

const displayCoverUrl = computed(() => {
  if (pendingCoverPreview.value) {
    return pendingCoverPreview.value
  }
  if (removeCoverPending.value) {
    return ''
  }
  return existingCoverUrl.value
})

const displayCoverThumbhash = computed(() =>
  pendingCoverPreview.value || removeCoverPending.value ? null : props.track?.coverThumbhash,
)

const isSaving = computed(() =>
  updateMutation.isPending.value
  || coverMutation.isPending.value
  || deleteCoverMutation.isPending.value,
)

watch(() => props.track, (track) => {
  if (!track) {
    return
  }
  title.value = track.title ?? ''
  artists.value = track.artists ?? ''
  album.value = track.album ?? ''
  source.value = track.source ?? ''
  lyricsView.value = 'lrc'
  lyrics.value = initialLyrics.value
  error.value = ''
  resetPendingCover()
}, { immediate: true })

watch(() => props.open, (open) => {
  if (!open) {
    resetPendingCover()
    error.value = ''
  }
})

function resetPendingCover(): void {
  if (pendingCoverPreview.value) {
    URL.revokeObjectURL(pendingCoverPreview.value)
  }
  pendingCoverFile.value = null
  pendingCoverPreview.value = null
  removeCoverPending.value = false
}

function handleCoverPick(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0] ?? null
  if (!file) {
    return
  }
  if (pendingCoverPreview.value) {
    URL.revokeObjectURL(pendingCoverPreview.value)
  }
  pendingCoverFile.value = file
  pendingCoverPreview.value = URL.createObjectURL(file)
  removeCoverPending.value = false
  input.value = ''
}

function handleRemoveCover(): void {
  if (pendingCoverPreview.value) {
    URL.revokeObjectURL(pendingCoverPreview.value)
  }
  pendingCoverFile.value = null
  pendingCoverPreview.value = null
  removeCoverPending.value = true
}

function handleUndoRemove(): void {
  removeCoverPending.value = false
}

function handleClose(): void {
  if (isSaving.value) {
    return
  }
  emit('close')
}

function handleBackdropClick(event: MouseEvent): void {
  if (event.target === event.currentTarget) {
    handleClose()
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    handleClose()
    return
  }
  // Ctrl/Cmd + Enter saves from any field, including the lyrics textarea.
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
    event.preventDefault()
    void handleSave()
    return
  }
  trapFocus(event)
}

async function handleSave(): Promise<void> {
  if (!props.track || isSaving.value) {
    return
  }
  error.value = ''
  const id = props.track.id
  try {
    const patch = {
      title: title.value.trim() || null,
      artists: artists.value.trim() || null,
      album: album.value.trim() || null,
      source: source.value.trim() || null,
      ...(lyrics.value === initialLyrics.value ? {} : { lyrics: lyrics.value.trim() ? lyrics.value : null }),
    }
    let latest = await updateMutation.mutateAsync({ id, patch })
    if (pendingCoverFile.value) {
      latest = await coverMutation.mutateAsync({ id, file: pendingCoverFile.value })
    }
    else if (removeCoverPending.value && props.track.coverUrl) {
      latest = await deleteCoverMutation.mutateAsync(id)
    }
    emit('saved', latest)
    emit('close')
  }
  catch (error_) {
    error.value = error_ instanceof Error ? error_.message : t('metadata.saveFailed')
  }
}

// A link typed as the source shows the site it was recognized as, and opens it.
const sourceLinkDisplay = computed(() => {
  const display = getSourceDisplay(source.value)
  return display.href ? display : null
})

function applySourcePreset(value: string): void {
  source.value = value
}
</script>

<template>
  <Teleport to="body">
    <Transition name="overlay">
      <div
        v-if="open && track"
        class="overlay-backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="metadata-dialog-title"
        @mousedown="handleBackdropClick"
      >
        <div
          ref="panelRef"
          class="dialog metadata-panel"
          tabindex="-1"
          @mousedown.stop
          @keydown="handleKeydown"
        >
          <header class="dialog__header">
            <h2
              id="metadata-dialog-title"
              class="dialog__title"
            >
              {{ t('metadata.title') }}
            </h2>
            <button
              type="button"
              class="icon-btn icon-btn--sm"
              :aria-label="t('common.actions.close')"
              :disabled="isSaving"
              @click="handleClose"
            >
              <span
                class="i-jannchie-x"
                aria-hidden="true"
              />
            </button>
          </header>

          <div class="dialog__body metadata-body">
            <section class="metadata-cover-section">
              <div class="metadata-cover">
                <LazyCoverImage
                  v-if="displayCoverUrl"
                  :src="displayCoverUrl"
                  :alt="t('metadata.coverPreview')"
                  :thumbhash="displayCoverThumbhash"
                  loading="eager"
                />
                <span
                  v-else
                  class="metadata-cover-placeholder i-jannchie-music"
                  aria-hidden="true"
                />
              </div>
              <div class="metadata-cover-actions">
                <label class="btn btn--secondary btn--sm">
                  <span
                    class="i-jannchie-image-plus"
                    aria-hidden="true"
                  />
                  <span>{{ t('common.actions.chooseImage') }}</span>
                  <input
                    class="sr-only"
                    type="file"
                    accept="image/*"
                    :disabled="isSaving"
                    @change="handleCoverPick"
                  >
                </label>
                <button
                  v-if="!removeCoverPending && (pendingCoverFile || track.coverUrl)"
                  type="button"
                  class="btn btn--ghost btn--sm"
                  :disabled="isSaving"
                  @click="handleRemoveCover"
                >
                  <span
                    class="i-jannchie-trash"
                    aria-hidden="true"
                  />
                  <span>{{ t('common.actions.remove') }}</span>
                </button>
                <button
                  v-if="removeCoverPending"
                  type="button"
                  class="btn btn--ghost btn--sm"
                  :disabled="isSaving"
                  @click="handleUndoRemove"
                >
                  <span
                    class="i-jannchie-undo"
                    aria-hidden="true"
                  />
                  <span>{{ t('common.actions.keepCurrent') }}</span>
                </button>
                <p
                  v-if="removeCoverPending"
                  class="field__hint field__hint--danger"
                >
                  {{ t('metadata.coverWillBeRemoved') }}
                </p>
              </div>
            </section>

            <div class="metadata-fields">
              <label class="field">
                <span class="field__label">{{ t('metadata.fields.title') }}</span>
                <input
                  v-model="title"
                  class="input"
                  type="text"
                  :placeholder="t('metadata.placeholders.title')"
                  :disabled="isSaving"
                >
              </label>
              <label class="field">
                <span class="field__label">{{ t('metadata.fields.artists') }}</span>
                <input
                  v-model="artists"
                  class="input"
                  type="text"
                  :placeholder="t('metadata.placeholders.artists')"
                  :disabled="isSaving"
                >
              </label>
              <label class="field">
                <span class="field__label">{{ t('metadata.fields.album') }}</span>
                <input
                  v-model="album"
                  class="input"
                  type="text"
                  :placeholder="t('metadata.placeholders.album')"
                  :disabled="isSaving"
                >
              </label>
              <div class="field">
                <span class="field__label">{{ t('metadata.fields.source') }}</span>
                <input
                  v-model="source"
                  class="input"
                  type="text"
                  :placeholder="t('metadata.placeholders.source')"
                  :disabled="isSaving"
                >
                <div class="metadata-source-presets">
                  <button
                    v-for="preset in sourcePresets"
                    :key="preset"
                    type="button"
                    class="icon-btn icon-btn--sm icon-btn--filled metadata-chip"
                    :aria-pressed="source === preset"
                    :title="getSourceDisplay(preset).label"
                    :aria-label="getSourceDisplay(preset).label"
                    :disabled="isSaving"
                    @click="applySourcePreset(preset)"
                  >
                    <span
                      :class="getSourceDisplay(preset).icon"
                      aria-hidden="true"
                    />
                  </button>
                  <a
                    v-if="sourceLinkDisplay?.href"
                    class="icon-btn icon-btn--sm icon-btn--filled metadata-chip"
                    aria-pressed="true"
                    :href="sourceLinkDisplay.href"
                    target="_blank"
                    rel="noopener noreferrer"
                    :title="sourceLinkDisplay.href"
                    :aria-label="t('player.openSource', { site: sourceLinkDisplay.label })"
                  >
                    <span
                      :class="sourceLinkDisplay.icon"
                      aria-hidden="true"
                    />
                  </a>
                  <button
                    type="button"
                    class="icon-btn icon-btn--sm icon-btn--filled metadata-chip"
                    :aria-pressed="source === ''"
                    :title="t('metadata.sourceNone')"
                    :aria-label="t('metadata.sourceNone')"
                    :disabled="isSaving"
                    @click="applySourcePreset('')"
                  >
                    <span
                      class="i-jannchie-x"
                      aria-hidden="true"
                    />
                  </button>
                </div>
              </div>
              <div class="field">
                <div class="metadata-label-row">
                  <span class="field__label">{{ t('metadata.fields.lyrics') }}</span>
                  <span class="metadata-label-spacer" />
                  <span
                    v-if="track?.hasLyricsDoc"
                    class="segmented segmented--sm"
                    role="group"
                    :title="lyricsEdited ? t('metadata.lyricsViewLocked') : undefined"
                  >
                    <button
                      v-for="view in (['lrc', 'ttml'] as const)"
                      :key="view"
                      type="button"
                      class="segmented__option"
                      :aria-pressed="lyricsView === view"
                      :disabled="lyricsEdited && lyricsView !== view"
                      @click="showLyricsAs(view)"
                    >
                      {{ view.toUpperCase() }}
                    </button>
                  </span>
                  <span
                    v-else
                    class="chip chip--sm"
                    :class="{ 'chip--success': lyricsMode === 'lrc' || lyricsMode === 'ttml' }"
                  >
                    <template v-if="lyricsMode === 'lrc'">{{ t('metadata.lyricsModes.synced') }}</template>
                    <template v-else-if="lyricsMode === 'ttml'">{{ t('metadata.lyricsModes.ttml') }}</template>
                    <template v-else-if="lyricsMode === 'plain'">{{ t('metadata.lyricsModes.plain') }}</template>
                    <template v-else>{{ t('metadata.lyricsModes.empty') }}</template>
                  </span>
                </div>
                <textarea
                  v-model="lyrics"
                  class="input metadata-textarea"
                  rows="10"
                  :placeholder="t('metadata.placeholders.lyrics')"
                  :disabled="isSaving"
                />
                <p class="field__hint">
                  {{ track?.hasLyricsDoc && lyricsView === 'lrc' ? t('metadata.lyricsWordTimedHint') : t('metadata.lyricsHint') }}
                </p>
              </div>
            </div>
          </div>

          <footer class="dialog__footer metadata-footer">
            <p
              v-if="error"
              class="field__hint field__hint--danger metadata-error"
              role="alert"
            >
              {{ error }}
            </p>
            <div class="metadata-footer-actions">
              <button
                type="button"
                class="btn btn--ghost"
                :disabled="isSaving"
                @click="handleClose"
              >
                {{ t('common.actions.cancel') }}
              </button>
              <button
                type="button"
                class="btn btn--primary"
                :disabled="isSaving"
                aria-keyshortcuts="Control+Enter Meta+Enter"
                @click="handleSave"
              >
                <span
                  v-if="isSaving"
                  class="i-jannchie-loading-spinner"
                  aria-hidden="true"
                />
                <span>{{ isSaving ? t('common.actions.saving') : t('common.actions.save') }}</span>
              </button>
            </div>
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.metadata-panel {
  width: min(720px, 100%);
}

.metadata-body {
  display: grid;
  gap: 1.5rem;
  grid-template-columns: minmax(0, 1fr);
}

@media (--roomy) {
  .metadata-body {
    grid-template-columns: 180px minmax(0, 1fr);
  }
}

.metadata-cover-section {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  align-items: center;
}

@media (--roomy) {
  .metadata-cover-section {
    align-items: stretch;
  }
}

.metadata-cover {
  width: 180px;
  height: 180px;
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--placeholder);
  display: flex;
  align-items: center;
  justify-content: center;
}

.metadata-cover-placeholder {
  font-size: 2rem;
  color: var(--text-3);
}

.metadata-cover-actions {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  width: 180px;
}

.metadata-fields {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  min-width: 0;
}

.metadata-label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.metadata-label-spacer {
  flex: 1;
}

/* Lyrics are edited as timed lines, so the columns have to hold. */
.metadata-textarea {
  min-height: 10rem;
  line-height: 1.6;
  font-family: var(--font-mono);
}

.metadata-source-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
  margin-top: 0.125rem;
}

/* The chosen source is the light one, like a chosen filter. */
.metadata-chip[aria-pressed='true'],
.metadata-chip[aria-pressed='true']:hover {
  background: var(--accent);
  color: var(--accent-contrast);
}

.metadata-footer {
  justify-content: space-between;
}

.metadata-error {
  flex: 1 1 100%;
}

.metadata-footer-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-left: auto;
}
</style>
