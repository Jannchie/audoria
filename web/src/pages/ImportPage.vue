<script setup lang="ts">
import type { MusicDlSearchResult, MusicDlSource } from '../api/types.gen'
import { useQueryClient } from '@tanstack/vue-query'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { useAppConfigQuery } from '../composables/useAppConfig'
import { useImportJobQuery, useImportMusic, useMusicQuery, useSearchMusicImport } from '../composables/useMusic'
import { formatBytes, formatTrackSpecs } from '../utils/audio'
import { getSourceDisplay, isKnownSource } from '../utils/source'

const importPageStateKey = 'audoria.import-page-state'
interface PersistedImportPageState {
  searchKeyword: string
  selectedSource: MusicDlSource | null
  limitPerSource: number
  searchResults: MusicDlSearchResult[]
  activeImportResultId: string | null
  activeImportJobId: string | null
  importFormError: string
  hasSearchedOnce: boolean
}

const initialLimitPerSource = 10
const loadMoreStep = 10
const fallbackSources: MusicDlSource[] = [
  'NeteaseMusicClient',
  'QQMusicClient',
  'KuwoMusicClient',
  'MiguMusicClient',
  'JamendoMusicClient',
]
const skeletonTitleWidths = [70, 55, 80, 48, 66, 60]
const skeletonMetaWidths = [38, 30, 44, 26, 40, 34]

function loadPersistedImportPageState(): PersistedImportPageState | null {
  try {
    const raw = globalThis.sessionStorage.getItem(importPageStateKey)
    if (!raw) {
      return null
    }
    return JSON.parse(raw) as PersistedImportPageState
  }
  catch {
    return null
  }
}

function savePersistedImportPageState(state: PersistedImportPageState): void {
  globalThis.sessionStorage.setItem(importPageStateKey, JSON.stringify(state))
}

const persistedState = loadPersistedImportPageState()

function isMusicDlSource(value: string): value is MusicDlSource {
  return isKnownSource(value)
}

const queryClient = useQueryClient()
const { data: tracks } = useMusicQuery()
const appConfigQuery = useAppConfigQuery()
const { t } = useI18n()
const route = useRoute()
const configuredImportSources = computed<MusicDlSource[]>(() => appConfigQuery.data.value?.musicdl.sources ?? fallbackSources)

// Read search keyword from route query param (e.g. /import?q=keyword).
const routeQueryKeyword = computed(() => {
  const q = route.query.q
  return typeof q === 'string' ? q.trim() : ''
})
const sourceOptions = computed<Array<{ value: MusicDlSource | null, label: string }>>(() => [
  { value: null, label: t('import.allSources') },
  ...configuredImportSources.value.map(source => ({
    value: source,
    label: getSourceDisplay(source).label,
  })),
])
const searchKeyword = ref(persistedState?.searchKeyword ?? '')
const selectedSource = ref<MusicDlSource | null>(
  persistedState?.selectedSource && isMusicDlSource(persistedState.selectedSource)
    ? persistedState.selectedSource
    : null,
)
const limitPerSource = ref(Math.max(1, persistedState?.limitPerSource ?? initialLimitPerSource))
const searchResults = ref<MusicDlSearchResult[]>(persistedState?.searchResults ?? [])
const activeImportResultId = ref<string | null>(persistedState?.activeImportResultId ?? null)
const activeImportJobId = ref<string | null>(persistedState?.activeImportJobId ?? null)
const importFormError = ref(persistedState?.importFormError ?? '')
const hasSearchedOnce = ref(persistedState?.hasSearchedOnce ?? false)
const pendingImports = ref<Set<string>>(new Set())
const searchMutation = useSearchMusicImport()
const importMutation = useImportMusic()
const importJobQuery = useImportJobQuery(activeImportJobId)
type LibraryMatchState = 'confirmed' | 'possible' | null

const enabledSourceSet = computed(() => new Set(configuredImportSources.value))
const filteredSearchResults = computed(() =>
  searchResults.value.filter(result => enabledSourceSet.value.has(result.source as MusicDlSource)),
)

watch(configuredImportSources, (sources) => {
  if (selectedSource.value && !sources.includes(selectedSource.value)) {
    selectedSource.value = null
  }
}, { immediate: true })

function normalizePart(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replaceAll(/[()[\]{}（）【】]/g, ' ')
    .replaceAll(/[^a-z0-9\u4E00-\u9FFF]+/g, '')
}

function splitArtistTokens(value: string | null | undefined): string[] {
  return (value ?? '')
    .split(/[,/&、，；;|]| feat\. | ft\. | featuring /i)
    .map(part => normalizePart(part))
    .filter(Boolean)
}

function parseDurationSeconds(value: string | null | undefined): number | null {
  if (!value || value === '-') {
    return null
  }

  const parts = value.split(':').map(Number)
  if (parts.length < 2 || parts.some(part => Number.isNaN(part) || part < 0)) {
    return null
  }

  return parts.reduce((total, part) => total * 60 + part, 0)
}

function normalizeIdentifier(value: string | null | undefined): string {
  return (value ?? '').trim()
}

function buildExactMatchKey(source: string | null | undefined, identifier: string | null | undefined): string {
  const normalizedSource = normalizePart(source)
  const normalizedIdentifier = normalizeIdentifier(identifier)
  if (!normalizedSource || !normalizedIdentifier) {
    return ''
  }
  return `${normalizedSource}|${normalizedIdentifier}`
}

const exactLibraryTrackKeys = computed<Set<string>>(() => {
  const set = new Set<string>()
  for (const track of tracks.value ?? []) {
    const key = buildExactMatchKey(track.source, track.sourceIdentifier)
    if (key) {
      set.add(key)
    }
  }
  return set
})

const libraryMatches = computed(() => {
  const items: Array<{
    title: string
    artists: string[]
    album: string
    durationSeconds: number | null
  }> = []
  for (const track of tracks.value ?? []) {
    const title = normalizePart(track.title)
    const artists = splitArtistTokens(track.artists)
    if (!title || artists.length === 0) {
      continue
    }
    items.push({
      title,
      artists,
      album: normalizePart(track.album),
      durationSeconds: track.durationSeconds,
    })
  }
  return items
})

function getLibraryMatchState(result: MusicDlSearchResult): LibraryMatchState {
  const exactMatchKey = buildExactMatchKey(result.source, result.sourceIdentifier)
  if (exactMatchKey && exactLibraryTrackKeys.value.has(exactMatchKey)) {
    return 'confirmed'
  }

  const title = normalizePart(result.songName)
  const artists = splitArtistTokens(result.singers)
  if (!title || artists.length === 0) {
    return null
  }

  const album = normalizePart(result.album)
  const durationSeconds = parseDurationSeconds(result.duration)
  let hasPossibleMatch = false

  for (const track of libraryMatches.value) {
    if (track.title !== title) {
      continue
    }

    const sharesArtist = artists.some(artist => track.artists.includes(artist))
    if (!sharesArtist) {
      continue
    }

    if (album && track.album && album !== track.album) {
      continue
    }

    if (
      durationSeconds !== null
      && track.durationSeconds !== null
      && Math.abs(durationSeconds - track.durationSeconds) > 3
    ) {
      continue
    }

    const hasAlbumEvidence = Boolean(album && track.album)
    const hasDurationEvidence = durationSeconds !== null && track.durationSeconds !== null

    if (hasAlbumEvidence || hasDurationEvidence) {
      return 'confirmed'
    }

    hasPossibleMatch = true
  }

  return hasPossibleMatch ? 'possible' : null
}

function isAlreadyImported(result: MusicDlSearchResult): boolean {
  return getLibraryMatchState(result) === 'confirmed'
}

const isSearching = computed<boolean>(() => searchMutation.isPending.value)
const hasSearched = computed(() => hasSearchedOnce.value || searchMutation.isSuccess.value || searchResults.value.length > 0)
const isLoadingMore = computed(() => isSearching.value && hasSearched.value && searchResults.value.length > 0)
const currentImportJob = computed(() => activeImportJobId.value ? (importJobQuery.data.value ?? null) : null)
const completedTrack = computed(() => {
  const trackId = currentImportJob.value?.trackId
  if (!trackId) {
    return null
  }
  return (tracks.value ?? []).find(track => track.id === trackId) ?? null
})

const searchErrorMessage = computed(() => {
  const err = searchMutation.error.value
  if (!err) {
    return ''
  }
  return extractErrorMessage(err, t('import.searchFailed'))
})

const importErrorMessage = computed(() => {
  const err = importMutation.error.value
  if (!err) {
    return ''
  }
  return extractErrorMessage(err, t('import.importFailed'))
})

function extractErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) {
    return error.message
  }
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  return fallback
}

const importProgress = computed(() => {
  const job = currentImportJob.value
  if (!job || job.status !== 'running') {
    return null
  }

  return {
    progressBytes: typeof job.progressBytes === 'number' ? job.progressBytes : 0,
    totalBytes: typeof job.totalBytes === 'number' ? job.totalBytes : null,
    progressPercent: typeof job.progressPercent === 'number' ? job.progressPercent : null,
  }
})

const importJobMessage = computed(() => {
  const job = currentImportJob.value
  if (!job) {
    return ''
  }
  if (job.status === 'queued') {
    return t('import.status.queued', { song: job.songName })
  }
  if (job.status === 'running') {
    if (importProgress.value?.progressPercent !== null && importProgress.value) {
      return t('import.status.importingPercent', { song: job.songName, percent: importProgress.value.progressPercent })
    }
    if (importProgress.value && importProgress.value.progressBytes > 0) {
      return t('import.status.importingBytes', { song: job.songName, bytes: formatBytes(importProgress.value.progressBytes) })
    }
    return t('import.status.importing', { song: job.songName })
  }
  if (job.status === 'succeeded') {
    if (completedTrack.value) {
      return t('import.status.doneWithSpec', { song: job.songName, spec: formatTrackSpecs(completedTrack.value) })
    }
    return t('import.status.done', { song: job.songName })
  }
  return job.errorMessage || t('import.status.failed', { song: job.songName })
})

const statusMessage = computed(() => {
  if (importFormError.value) {
    return { text: importFormError.value, type: 'error' }
  }
  if (searchErrorMessage.value) {
    return { text: searchErrorMessage.value, type: 'error' }
  }
  if (importErrorMessage.value) {
    return { text: importErrorMessage.value, type: 'error' }
  }
  if (pendingImports.value.size > 1) {
    return { text: t('import.status.multiple', { count: pendingImports.value.size }), type: 'info' }
  }
  if (currentImportJob.value) {
    const s = currentImportJob.value.status
    return {
      text: importJobMessage.value,
      type: s === 'failed' ? 'error' : s === 'succeeded' ? 'success' : 'info',
    }
  }
  return null
})

watch(currentImportJob, (job) => {
  if (!job) {
    return
  }
  if (job.status === 'succeeded' && job.trackId) {
    queryClient.invalidateQueries({ queryKey: ['music'] }).catch(() => {})
  }
  if (job.status === 'failed' && activeImportResultId.value) {
    markPending(activeImportResultId.value, false)
  }
})

watch(tracks, () => {
  if (pendingImports.value.size === 0) {
    return
  }
  const next = new Set(pendingImports.value)
  let changed = false
  for (const id of pendingImports.value) {
    const result = searchResults.value.find(r => r.id === id)
    if (result && isAlreadyImported(result)) {
      next.delete(id)
      changed = true
    }
  }
  if (changed) {
    pendingImports.value = next
  }
})

watch(
  [searchKeyword, selectedSource, limitPerSource, searchResults, activeImportResultId, activeImportJobId, importFormError, hasSearchedOnce],
  () => {
    savePersistedImportPageState({
      searchKeyword: searchKeyword.value,
      selectedSource: selectedSource.value,
      limitPerSource: limitPerSource.value,
      searchResults: searchResults.value,
      activeImportResultId: activeImportResultId.value,
      activeImportJobId: activeImportJobId.value,
      importFormError: importFormError.value,
      hasSearchedOnce: hasSearchedOnce.value,
    })
  },
  { deep: true },
)

// When navigating from another page with a query param (e.g. /import?q=...),
// pre-fill the search field and auto-trigger the search.
onMounted(() => {
  const q = routeQueryKeyword.value
  if (q && q !== searchKeyword.value) {
    searchKeyword.value = q
    // Run search after sources have been resolved.
    if (configuredImportSources.value.length > 0) {
      runSearch(initialLimitPerSource, true)
    }
  }
})

function resetImportState(): void {
  activeImportResultId.value = null
  activeImportJobId.value = null
  importMutation.reset()
}

function runSearch(nextLimitPerSource: number, clearExistingResults: boolean): void {
  const keyword = searchKeyword.value.trim()
  if (!keyword) {
    importFormError.value = t('import.enterKeyword')
    return
  }
  importFormError.value = ''
  hasSearchedOnce.value = true
  limitPerSource.value = nextLimitPerSource
  if (clearExistingResults) {
    searchResults.value = []
    resetImportState()
  }
  searchMutation.mutate({
    keyword,
    source: selectedSource.value ?? undefined,
    limitPerSource: nextLimitPerSource,
  }, {
    onSuccess: (results) => {
      searchResults.value = results
    },
  })
}

function handleSearch(): void {
  runSearch(initialLimitPerSource, true)
}

function handleLoadMore(): void {
  if (isSearching.value) {
    return
  }
  runSearch(limitPerSource.value + loadMoreStep, false)
}

function markPending(id: string, pending: boolean): void {
  const next = new Set(pendingImports.value)
  if (pending) {
    next.add(id)
  }
  else {
    next.delete(id)
  }
  pendingImports.value = next
}

function handleImport(result: MusicDlSearchResult): void {
  if (!result.downloadable || isAlreadyImported(result) || pendingImports.value.has(result.id)) {
    return
  }
  if (!enabledSourceSet.value.has(result.source as MusicDlSource)) {
    importFormError.value = `Source is disabled: ${result.source}`
    return
  }
  importFormError.value = ''
  activeImportResultId.value = result.id
  activeImportJobId.value = null
  markPending(result.id, true)
  importMutation.mutate(result.id, {
    onSuccess: (job) => {
      if (activeImportResultId.value === result.id) {
        activeImportJobId.value = job.id
      }
    },
    onError: () => {
      markPending(result.id, false)
      if (activeImportResultId.value === result.id) {
        activeImportResultId.value = null
      }
    },
  })
}

function isImporting(id: string): boolean {
  return pendingImports.value.has(id)
}

type ResultState = 'importing' | 'imported' | 'possible' | 'download' | 'unavailable'

// `tone` is the modifier of the .chip that shows the state at the end of a row.
const resultStateDisplay = {
  importing: { icon: 'i-jannchie-loading-spinner', labelKey: 'import.badges.importing', tone: '' },
  imported: { icon: 'i-jannchie-check', labelKey: 'import.badges.inLibrary', tone: 'chip--success' },
  possible: { icon: 'i-jannchie-alert-circle', labelKey: 'import.badges.possibleMatch', tone: 'chip--warning' },
  download: { icon: 'i-jannchie-download', labelKey: 'import.badges.download', tone: '' },
  unavailable: { icon: 'i-jannchie-ban', labelKey: 'import.badges.unavailable', tone: '' },
} as const satisfies Record<ResultState, { icon: string, labelKey: string, tone: string }>

const statusIcons: Record<string, string> = {
  error: 'i-jannchie-alert-circle',
  success: 'i-jannchie-check',
  info: 'i-jannchie-loading-spinner',
}

function getResultState(result: MusicDlSearchResult): ResultState {
  if (isImporting(result.id)) {
    return 'importing'
  }
  const match = getLibraryMatchState(result)
  if (match === 'confirmed') {
    return 'imported'
  }
  if (match === 'possible') {
    return 'possible'
  }
  return result.downloadable ? 'download' : 'unavailable'
}

// Resolved once per render: matching a result against the library walks every track.
const resultRows = computed(() => filteredSearchResults.value.map((result) => {
  const state = getResultState(result)
  return {
    result,
    state,
    display: resultStateDisplay[state],
    source: getSourceDisplay(result.source),
    duration: result.duration && result.duration !== '-' ? result.duration : '',
  }
}))
</script>

<template>
  <div class="page">
    <div class="page-top">
      <header class="page-header">
        <div class="page-header__title add-title">
          <h1 class="page-title">
            {{ t('nav.explore') }}
          </h1>
        </div>
        <!-- A phone has no sidebar, and its tab bar carries only this one of
             the three ways to add music. -->
        <nav class="segmented segmented--wide add-nav">
          <RouterLink
            class="segmented__option"
            to="/import"
          >
            {{ t('nav.explore') }}
          </RouterLink>
          <RouterLink
            class="segmented__option"
            to="/parse"
          >
            {{ t('nav.parse') }}
          </RouterLink>
          <RouterLink
            class="segmented__option"
            to="/upload"
          >
            {{ t('nav.upload') }}
          </RouterLink>
        </nav>
      </header>

      <div class="page-toolbar">
        <label class="search-field keyword-field">
          <span
            class="i-jannchie-search"
            aria-hidden="true"
          />
          <input
            v-model="searchKeyword"
            class="search-field__input"
            :placeholder="t('import.searchPlaceholder')"
            type="text"
            enterkeyhint="search"
            :aria-label="t('import.searchLabel')"
            data-shortcut-search
            aria-keyshortcuts="/ Control+K Meta+K"
            @keydown.enter.prevent="handleSearch"
          >
          <button
            v-if="searchKeyword"
            type="button"
            class="field-clear"
            :aria-label="t('common.actions.clear')"
            @click.prevent="searchKeyword = ''"
          >
            <span
              class="i-jannchie-x"
              aria-hidden="true"
            />
          </button>
        </label>
        <button
          class="btn btn--primary"
          :disabled="isSearching"
          type="button"
          @click="handleSearch"
        >
          <span
            v-if="isSearching"
            class="i-jannchie-loading-spinner"
            aria-hidden="true"
          />
          {{ isSearching ? t('common.actions.searching') : t('common.actions.search') }}
        </button>
      </div>

      <div class="page-toolbar">
        <div
          class="source-filter"
          role="group"
          :aria-label="t('import.sourceFilter')"
        >
          <button
            v-for="option in sourceOptions"
            :key="option.value ?? 'all'"
            type="button"
            class="chip"
            :aria-pressed="selectedSource === option.value"
            @click="selectedSource = option.value"
          >
            {{ option.label }}
          </button>
        </div>
      </div>

      <div
        v-if="statusMessage"
        class="page-toolbar"
      >
        <div
          class="status"
          :class="`status--${statusMessage.type}`"
          role="status"
          aria-live="polite"
        >
          <span
            class="status__icon"
            :class="statusIcons[statusMessage.type]"
            aria-hidden="true"
          />
          <span class="status__text">{{ statusMessage.text }}</span>
          <span
            v-if="importProgress"
            class="status__meta"
          >
            <template v-if="importProgress.totalBytes">
              {{ formatBytes(importProgress.progressBytes) }} / {{ formatBytes(importProgress.totalBytes) }}
            </template>
            <template v-else>
              {{ formatBytes(importProgress.progressBytes) }}
            </template>
          </span>
          <span
            v-if="importProgress"
            class="status__bar"
            role="progressbar"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-valuenow="importProgress.progressPercent ?? undefined"
          >
            <span
              class="status__fill"
              :class="{ 'status__fill--indeterminate': importProgress.progressPercent === null }"
              :style="{ width: `${importProgress.progressPercent ?? 35}%` }"
            />
          </span>
        </div>
      </div>
    </div>

    <div class="page-body">
      <!-- Idle state: before any search -->
      <div
        v-if="!isSearching && !hasSearched"
        class="empty-state"
      >
        <span class="empty-icon">
          <span
            class="i-jannchie-compass"
            aria-hidden="true"
          />
        </span>
        <p class="empty-text">
          {{ t('import.emptyText') }}
        </p>
      </div>

      <!-- Loading -->
      <ul
        v-else-if="isSearching"
        class="list"
        aria-busy="true"
      >
        <li
          v-for="i in 6"
          :key="i"
          class="list-row result-skeleton"
        >
          <div class="skeleton list-row__cover" />
          <div class="list-row__main gap-2 grid">
            <div
              class="skeleton h-3"
              :style="{ width: `${skeletonTitleWidths[i % skeletonTitleWidths.length]}%` }"
            />
            <div
              class="skeleton h-2.5"
              :style="{ width: `${skeletonMetaWidths[i % skeletonMetaWidths.length]}%` }"
            />
          </div>
        </li>
      </ul>

      <!-- Results -->
      <template v-else-if="resultRows.length > 0">
        <ul class="list">
          <li
            v-for="{ result, state, display, source, duration } in resultRows"
            :key="result.id"
          >
            <button
              type="button"
              class="list-row result-row"
              :class="[`result-row--${state}`, { 'is-unavailable': !result.downloadable && state !== 'imported' }]"
              :disabled="state === 'importing' || state === 'imported' || !result.downloadable"
              :title="state === 'imported' ? t('import.titleAlreadyInLibrary') : state === 'possible' ? t('import.titlePossibleMatch') : undefined"
              @click="handleImport(result)"
            >
              <span class="list-row__cover">
                <img
                  v-if="result.coverUrl"
                  :src="result.coverUrl"
                  :alt="result.songName"
                  loading="lazy"
                >
                <span
                  v-else
                  class="i-jannchie-music"
                  aria-hidden="true"
                />
              </span>

              <span class="list-row__main">
                <span class="list-row__title">{{ result.songName }}</span>
                <span class="list-row__sub">
                  <span
                    class="result-source"
                    :class="source.icon"
                    role="img"
                    :title="source.label"
                    :aria-label="source.label"
                  />
                  {{ result.singers }}
                  <template v-if="result.album">
                    · {{ result.album }}
                  </template>
                </span>
              </span>

              <!-- Always rendered: an empty cell keeps the column after it aligned. -->
              <span class="list-row__meta result-duration">{{ duration }}</span>
              <span class="result-state">
                <!-- The whole row is the download button; this is its handle. -->
                <span
                  v-if="state === 'download'"
                  class="result-action"
                >
                  <span
                    :class="display.icon"
                    aria-hidden="true"
                  />
                  <span class="sr-only">{{ t(display.labelKey) }}</span>
                </span>
                <span
                  v-else
                  class="chip chip--sm"
                  :class="display.tone"
                >
                  <span
                    :class="display.icon"
                    aria-hidden="true"
                  />
                  {{ t(display.labelKey) }}
                </span>
              </span>
            </button>
          </li>
        </ul>
        <button
          type="button"
          class="btn load-more"
          :disabled="isSearching"
          @click="handleLoadMore"
        >
          <span
            :class="isLoadingMore ? 'i-jannchie-loading-spinner' : 'i-jannchie-plus'"
            aria-hidden="true"
          />
          {{ isLoadingMore ? t('import.loadingMore') : t('import.loadMore', { count: limitPerSource + loadMoreStep }) }}
        </button>
      </template>

      <!-- No results -->
      <div
        v-else-if="searchMutation.isSuccess.value || searchResults.length > 0"
        class="empty-state"
      >
        <span class="empty-icon">
          <span
            class="i-jannchie-search"
            aria-hidden="true"
          />
        </span>
        <p class="empty-text">
          {{ searchResults.length > 0 && filteredSearchResults.length === 0 ? t('import.noEnabledResults') : t('import.noResults') }}
        </p>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* ---- Explore / Parse / Upload switch (phones only) ---- */
.add-nav {
  display: none;
}

@media (max-width: 767px) {
  .add-nav {
    display: flex;
    flex: 1;
  }

  /* The switch already names the page. */
  .add-title {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
}

/* ---- Search ---- */
/* min-width: an <input> is wide by default and would push the button to a second row. */
.keyword-field {
  flex: 1 1 10rem;
  width: auto;
  min-width: 0;
  max-width: 28rem;
}

/* Sits inside the field, so it is smaller than an .icon-btn. */
.field-clear {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 1.5rem;
  height: 1.5rem;
  margin-right: -0.25rem;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  font-size: 0.875rem;
  color: var(--text-3);
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease),
    color var(--duration-fast) var(--ease);
}

.field-clear:hover {
  background: var(--surface-4);
  color: var(--text);
}

@media (pointer: coarse) {
  /* 44px to the finger without a taller field. */
  .field-clear::after {
    position: absolute;
    inset: -0.625rem;
    content: '';
  }
}

.source-filter {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
  min-width: 0;
}

@media (max-width: 767px) {
  /* One row that scrolls under the page's side padding. */
  .source-filter {
    flex: 1;
    flex-wrap: nowrap;
    margin: -4px calc(var(--page-pad) * -1);
    padding: 4px var(--page-pad);
    overflow-x: auto;
    scrollbar-width: none;
  }

  .source-filter::-webkit-scrollbar {
    display: none;
  }
}

/* ---- Status ---- */
.status {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 0.625rem;
  min-width: 0;
  padding: 0.5rem 0.75rem;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  font-size: 0.8125rem;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
  color: var(--text-2);
}

.status__icon {
  flex-shrink: 0;
  align-self: flex-start;
  margin-top: 0.125rem;
  font-size: 1rem;
  color: var(--text-3);
}

.status--error {
  background: var(--danger-soft);
  color: var(--danger);
}

.status--error .status__icon {
  color: inherit;
}

.status--success .status__icon {
  color: var(--success);
}

.status__text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.status__meta {
  flex-shrink: 0;
  font-size: 0.75rem;
  color: var(--text-3);
}

.status__bar {
  flex: 0 0 100%;
  height: 4px;
  overflow: hidden;
  border-radius: var(--radius-full);
  background: var(--surface-4);
}

.status__fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  transition: width var(--duration-base) var(--ease);
}

.status__fill--indeterminate {
  animation: status-slide 1.4s linear infinite;
}

@keyframes status-slide {
  from {
    transform: translateX(-100%);
  }

  to {
    transform: translateX(300%);
  }
}

/* ---- Results ---- */
/* The row is a <button>: the whole of it downloads the track. */
.result-row {
  width: 100%;
  border: none;
  background: transparent;
  font: inherit;
  letter-spacing: inherit;
  text-align: left;
  cursor: pointer;
}

.result-row .list-row__title,
.result-row .list-row__sub {
  display: block;
}

.result-row:disabled {
  cursor: default;
}

.result-row:disabled:hover,
.result-skeleton:hover {
  background: transparent;
}

.result-row.is-unavailable {
  opacity: 0.5;
  cursor: not-allowed;
}

.result-row--imported .list-row__title {
  color: var(--text-2);
}

.result-row .list-row__cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

/* Leads the artist line. */
.result-source {
  margin-right: 0.125rem;
  font-size: 0.875rem;
  vertical-align: -0.15em;
}

.result-duration {
  display: none;
}

.result-state {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: flex-end;
}

.result-state .chip > :is([class^='i-'], [class*=' i-']) {
  font-size: 0.75rem;
}

.result-action {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 1.75rem;
  height: 1.75rem;
  border-radius: var(--radius-md);
  font-size: 1rem;
  color: var(--text-3);
  transition:
    background-color var(--duration-fast) var(--ease),
    color var(--duration-fast) var(--ease);
}

.result-row:hover .result-action {
  background: var(--surface-4);
  color: var(--text);
}

@media (hover: none) {
  .result-action {
    color: var(--text-2);
  }
}

@media (min-width: 640px) {
  .result-duration {
    display: block;
    min-width: 3rem;
    text-align: right;
  }

  /* Fixed width keeps the durations in one column. */
  .result-state {
    min-width: 6.5rem;
  }
}

.load-more {
  display: flex;
  margin: 1rem auto 0;
}
</style>
