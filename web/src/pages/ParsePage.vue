<script setup lang="ts">
import type { MusicDlSearchResult } from '../api/types.gen'
import type { JobStatusTone } from '../components/JobStatus.vue'
import { useQueryClient } from '@tanstack/vue-query'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import AddPageHeader from '../components/AddPageHeader.vue'
import JobStatus from '../components/JobStatus.vue'
import { importJobStatus, useImportJobQuery, useImportMusic, useMusicQuery, useParseMusicUrl } from '../composables/useMusic'
import { formatBytes, formatTrackSpecs } from '../utils/audio'

interface PersistedState {
  url: string
  parsedResult: MusicDlSearchResult | null
  activeJobId: string | null
  parseError: string
  importError: string
}

const stateKey = 'audoria.parse-page-state'

function loadState(): PersistedState | null {
  try {
    const raw = globalThis.sessionStorage.getItem(stateKey)
    if (!raw) {
      return null
    }
    return JSON.parse(raw) as PersistedState
  }
  catch {
    return null
  }
}

function saveState(state: PersistedState): void {
  globalThis.sessionStorage.setItem(stateKey, JSON.stringify(state))
}

const persisted = loadState()
const queryClient = useQueryClient()
const { data: tracks } = useMusicQuery()
const { t } = useI18n()

const url = ref(persisted?.url ?? '')
const parsedResult = ref<MusicDlSearchResult | null>(persisted?.parsedResult ?? null)
const activeJobId = ref<string | null>(persisted?.activeJobId ?? null)
const parseError = ref(persisted?.parseError ?? '')
const importError = ref(persisted?.importError ?? '')

const parseMutation = useParseMusicUrl()
const importMutation = useImportMusic()
const importJobQuery = useImportJobQuery(activeJobId)

const isParsing = computed(() => parseMutation.isPending.value)
const isImporting = computed(() =>
  importMutation.isPending.value
  || (activeJobId.value !== null
    && (importJobQuery.data.value?.status === 'queued'
      || importJobQuery.data.value?.status === 'running')),
)

const currentJob = computed(() => activeJobId.value ? importJobQuery.data.value ?? null : null)

const completedTrack = computed(() => {
  const trackId = currentJob.value?.trackId
  if (!trackId) {
    return null
  }
  return (tracks.value ?? []).find(t => t.id === trackId) ?? null
})

function sourceDisplay(source: string | null | undefined): { label: string, icon: string } {
  if (source === 'Bilibili') {
    return { label: 'Bilibili', icon: 'i-simple-icons-bilibili' }
  }
  if (source === 'Youtube') {
    return { label: 'YouTube', icon: 'i-simple-icons-youtube' }
  }
  return { label: source || t('common.unknown'), icon: 'i-jannchie-globe' }
}

const detectedSource = computed<'Bilibili' | 'Youtube' | null>(() => {
  const raw = url.value.trim()
  if (!raw) {
    return null
  }
  try {
    const u = new URL(raw)
    const host = u.hostname.toLowerCase()
    if (host === 'youtu.be' || host.endsWith('youtube.com')) {
      return 'Youtube'
    }
    if (host.endsWith('bilibili.com')) {
      return 'Bilibili'
    }
  }
  catch {}
  return null
})

const canParse = computed(() => Boolean(url.value.trim()) && !isParsing.value)

// The tone, the bar and the byte count of the import under way.
const jobStatus = computed(() => currentJob.value ? importJobStatus(currentJob.value) : null)

const importStatusText = computed(() => {
  const job = currentJob.value
  if (!job) {
    return ''
  }
  if (job.status === 'queued') {
    return t('parse.status.queued', { song: job.songName })
  }
  if (job.status === 'running') {
    const progress = jobStatus.value?.progress
    if (progress && progress.percent !== null) {
      return t('parse.status.downloadingPercent', { percent: progress.percent })
    }
    if (progress && progress.progressBytes > 0) {
      return t('parse.status.downloadingBytes', { bytes: formatBytes(progress.progressBytes) })
    }
    return t('parse.status.downloading')
  }
  if (job.status === 'succeeded') {
    if (completedTrack.value) {
      return t('parse.status.doneWithSpec', { spec: formatTrackSpecs(completedTrack.value) })
    }
    return t('parse.status.done')
  }
  return job.errorMessage || t('parse.status.failed')
})

const statusMessage = computed<{ text: string, tone: JobStatusTone } | null>(() => {
  if (parseError.value) {
    return { text: parseError.value, tone: 'error' }
  }
  if (importError.value) {
    return { text: importError.value, tone: 'error' }
  }
  if (!jobStatus.value) {
    return null
  }
  return { text: importStatusText.value, tone: jobStatus.value.tone }
})

function handleParse(): void {
  const raw = url.value.trim()
  if (!raw) {
    return
  }
  parseError.value = ''
  importError.value = ''
  parsedResult.value = null
  activeJobId.value = null
  parseMutation.mutate(raw, {
    onSuccess: (result) => {
      parsedResult.value = result
    },
    onError: (err) => {
      parseError.value = err instanceof Error ? err.message : t('parse.parseFailed')
    },
  })
}

function handleImport(): void {
  const result = parsedResult.value
  if (!result) {
    return
  }
  importError.value = ''
  activeJobId.value = null
  importMutation.mutate(result.id, {
    onSuccess: (job) => {
      activeJobId.value = job.id
    },
    onError: (err) => {
      importError.value = err instanceof Error ? err.message : t('parse.importFailed')
    },
  })
}

function handleReset(): void {
  url.value = ''
  parsedResult.value = null
  activeJobId.value = null
  parseError.value = ''
  importError.value = ''
}

watch(currentJob, (job) => {
  if (!job) {
    return
  }
  if (job.status === 'succeeded' && job.trackId) {
    queryClient.invalidateQueries({ queryKey: ['music'] }).catch(() => {})
  }
})

watch(
  [url, parsedResult, activeJobId, parseError, importError],
  () => {
    saveState({
      url: url.value,
      parsedResult: parsedResult.value,
      activeJobId: activeJobId.value,
      parseError: parseError.value,
      importError: importError.value,
    })
  },
  { deep: true },
)
</script>

<template>
  <div class="page">
    <!-- Header and link field stick together, as on the other list pages; on
         its own the stuck header would paint over the field's focus ring. -->
    <div class="page-top">
      <AddPageHeader :title="t('nav.parse')" />

      <div class="page-toolbar">
        <label class="search-field url-field">
          <span
            class="i-jannchie-link"
            aria-hidden="true"
          />
          <input
            v-model="url"
            class="search-field__input"
            type="url"
            enterkeyhint="go"
            :placeholder="t('parse.urlPlaceholder')"
            :aria-label="t('parse.urlLabel')"
            @keydown.enter.prevent="handleParse"
          >
          <span
            v-if="detectedSource"
            class="url-field__source"
            :class="[sourceDisplay(detectedSource).icon]"
            role="img"
            :aria-label="sourceDisplay(detectedSource).label"
          />
        </label>
        <!-- Once there is a result, downloading it is the main action. -->
        <button
          type="button"
          class="btn"
          :class="{ 'btn--primary': !parsedResult }"
          :disabled="!canParse"
          @click="handleParse"
        >
          <span
            v-if="isParsing"
            class="i-jannchie-loading-spinner"
            aria-hidden="true"
          />
          {{ isParsing ? t('common.actions.parsing') : t('common.actions.parseUrl') }}
        </button>
      </div>
    </div>

    <div class="page-body parse-body">
      <JobStatus
        v-if="statusMessage"
        class="parse-status"
        :tone="statusMessage.tone"
        :text="statusMessage.text"
        :meta="jobStatus?.meta"
        :progress="jobStatus?.progress"
      />

      <!-- Parsed result -->
      <article
        v-if="parsedResult"
        class="panel preview"
      >
        <div class="preview__cover">
          <img
            v-if="parsedResult.coverUrl"
            :src="parsedResult.coverUrl"
            :alt="parsedResult.songName"
            referrerpolicy="no-referrer"
          >
          <span
            v-else
            class="i-jannchie-music"
            aria-hidden="true"
          />
        </div>
        <div class="preview__meta">
          <h2 class="section-title preview__title">
            {{ parsedResult.songName }}
          </h2>
          <p class="preview__sub">
            {{ parsedResult.singers || t('parse.unknownUploader') }}
          </p>
          <p class="preview__facts">
            <span class="preview__fact">
              <span
                :class="sourceDisplay(parsedResult.source).icon"
                aria-hidden="true"
              />
              {{ sourceDisplay(parsedResult.source).label }}
            </span>
            <span
              v-if="parsedResult.duration && parsedResult.duration !== '-'"
              class="preview__fact"
            >{{ parsedResult.duration }}</span>
            <span
              v-if="parsedResult.ext && parsedResult.ext !== 'audio'"
              class="preview__fact"
            >{{ parsedResult.ext.toUpperCase() }}</span>
          </p>
        </div>
        <div class="preview__actions">
          <button
            type="button"
            class="btn btn--ghost"
            :disabled="isImporting"
            @click="handleReset"
          >
            <span
              class="i-jannchie-x"
              aria-hidden="true"
            />
            {{ t('common.actions.reset') }}
          </button>
          <button
            type="button"
            class="btn btn--primary"
            :disabled="!parsedResult.downloadable || isImporting"
            @click="handleImport"
          >
            <span
              :class="isImporting ? 'i-jannchie-loading-spinner' : 'i-jannchie-download'"
              aria-hidden="true"
            />
            {{ isImporting ? t('common.actions.downloading') : t('common.actions.download') }}
          </button>
        </div>
      </article>

      <!-- Idle -->
      <div
        v-else-if="!isParsing"
        class="empty-state guide"
      >
        <span class="empty-icon">
          <span
            class="i-jannchie-link"
            aria-hidden="true"
          />
        </span>
        <p class="empty-title">
          {{ t('parse.emptyTitle') }}
        </p>
        <p class="empty-text">
          {{ t('parse.emptyText') }}
        </p>
        <ul class="panel guide__list">
          <li class="guide__row">
            <span
              class="guide__icon i-simple-icons-bilibili"
              aria-hidden="true"
            />
            <span class="guide__name">Bilibili</span>
            <span class="guide__url">https://www.bilibili.com/video/BVxxxxx</span>
          </li>
          <li class="guide__row">
            <span
              class="guide__icon i-simple-icons-youtube"
              aria-hidden="true"
            />
            <span class="guide__name">YouTube</span>
            <span class="guide__url">https://youtu.be/xxxxxxxxxxx</span>
          </li>
        </ul>
      </div>

      <!-- Parsing skeleton -->
      <div
        v-else
        class="panel preview"
        aria-busy="true"
      >
        <div class="skeleton preview__cover" />
        <div class="preview__meta">
          <div class="skeleton h-4 max-w-full w-48" />
          <div class="skeleton mt-2.5 h-3 w-32" />
          <div class="skeleton mt-3.5 h-3 w-40" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* ---- URL ---- */
/* min-width: an <input> is wide by default and would push the button to a second row. */
.url-field {
  flex: 1 1 10rem;
  width: auto;
  min-width: 0;
}

/* Which site the pasted link belongs to. */
.url-field__source {
  flex-shrink: 0;
  font-size: 1rem;
  color: var(--text);
}

/* ---- Status ---- */
.parse-status {
  margin-bottom: 0.75rem;
}

/* ---- Parsed result ---- */
.preview {
  display: grid;
  grid-template-columns: 4.5rem minmax(0, 1fr);
  gap: 0.875rem;
  align-items: center;
  padding: 0.875rem;
}

.preview__cover {
  display: flex;
  align-items: center;
  justify-content: center;
  aspect-ratio: 1;
  overflow: hidden;
  border-radius: var(--radius-md);
  background: var(--placeholder);
  font-size: 1.5rem;
  color: var(--text-3);
}

.preview__cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.preview__meta {
  min-width: 0;
}

.preview__title {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow-wrap: anywhere;
  /* Headings balance their lines by default, which wastes a clamped title's room. */
  text-wrap: wrap;
}

.preview__sub {
  margin: 0.125rem 0 0;
  overflow: hidden;
  font-size: 0.8125rem;
  color: var(--text-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preview__facts {
  display: flex;
  flex-wrap: wrap;
  gap: 0.125rem 0.75rem;
  margin: 0.5rem 0 0;
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

.preview__fact {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  white-space: nowrap;
}

.preview__actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  grid-column: 1 / -1;
  gap: 0.5rem;
}

@media (--roomy) {
  .preview {
    grid-template-columns: 5rem minmax(0, 1fr) auto;
    gap: 1rem;
  }

  .preview__actions {
    display: flex;
    grid-column: auto;
  }
}

/* ---- Idle ---- */
/* The page spans the panel like Explore does; with nothing parsed yet, the
   guide takes the room under the link field and sits in its middle. */
.parse-body {
  display: flex;
  flex-direction: column;
}

.guide {
  flex: 1;
  padding-block: 3rem;
}

/* Reference rows, not controls. */
.guide__list {
  width: min(100%, 26rem);
  margin: 1.25rem 0 0;
  padding: 0.25rem 0.75rem;
  list-style: none;
  text-align: left;
}

.guide__row {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  min-height: 2.25rem;
  font-size: 0.8125rem;
}

.guide__icon {
  flex-shrink: 0;
  font-size: 1rem;
  color: var(--text-3);
}

.guide__name {
  flex: 0 0 4.25rem;
  font-weight: 500;
  color: var(--text-2);
}

.guide__url {
  min-width: 0;
  overflow: hidden;
  color: var(--text-3);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
