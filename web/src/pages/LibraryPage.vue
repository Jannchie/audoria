<script setup lang="ts">
import type { Music } from '../api/types.gen'
import type { TrackSortKey } from '../composables/useTrackSort'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import LazyCoverImage from '../components/LazyCoverImage.vue'
import MetadataEditDialog from '../components/MetadataEditDialog.vue'
import SoundWave from '../components/SoundWave.vue'
import TrackPlayMeta from '../components/TrackPlayMeta.vue'
import { useAuth } from '../composables/useAuth'
import { useContextMenu } from '../composables/useContextMenu'
import { useListSelection } from '../composables/useListSelection'
import { resolveApiUrl, useDeleteMusic, useMusicQuery, useReorderMusic } from '../composables/useMusic'
import { usePlayerState } from '../composables/usePlayerState'
import { usePlaylistsQuery } from '../composables/usePlaylists'
import { useTrackContextMenu } from '../composables/useTrackContextMenu'
import { sortTracks } from '../composables/useTrackSort'
import { formatTrackDuration } from '../utils/audio'
import { getSourceDisplay } from '../utils/source'

const librarySearchStateKey = 'audoria.library-search'
const librarySortStateKey = 'audoria.library-sort'
const skeletonTitleWidths = [72, 56, 80, 48, 68, 60, 76, 52]
const skeletonMetaWidths = [38, 30, 44, 26, 40, 34, 48, 32]

const { t } = useI18n()
const { isGuest } = useAuth()
const sortKey = ref<TrackSortKey>((globalThis.sessionStorage.getItem(librarySortStateKey) ?? 'addedDesc') as TrackSortKey)
const { data: tracks, isPending, isError, error } = useMusicQuery(
  computed(() => sortKey.value === 'manual' ? 'manual' : undefined),
)
const { data: playlists } = usePlaylistsQuery()
const deleteMutation = useDeleteMusic()
const reorderMutation = useReorderMusic()
const { currentTrackId, isPlaying, selectTrack, setPlaying } = usePlayerState()
const { buildItems } = useTrackContextMenu()
const { openFromEvent, openFromAnchor } = useContextMenu()

const librarySortKeys: TrackSortKey[] = ['manual', 'addedDesc', 'nameAsc', 'nameDesc', 'artistAsc', 'durationDesc', 'durationAsc', 'playsDesc', 'lastPlayedDesc']

const search = ref(globalThis.sessionStorage.getItem(librarySearchStateKey) ?? '')
const searchInput = ref<HTMLInputElement | null>(null)

function clearSearch(): void {
  search.value = ''
  searchInput.value?.focus()
}

// Drag-and-drop state for manual ordering
const dragTrackId = ref<string | null>(null)
const dragOverTrackId = ref<string | null>(null)
const pendingOrder = ref<string[] | null>(null)

watch(search, (value) => {
  globalThis.sessionStorage.setItem(librarySearchStateKey, value)
})

watch(sortKey, (value) => {
  globalThis.sessionStorage.setItem(librarySortStateKey, value)
  if (value !== 'manual') {
    pendingOrder.value = null
  }
})

const playlistNameMap = computed(() => {
  const map = new Map<string, string>()
  for (const playlist of playlists.value ?? []) {
    map.set(playlist.id, playlist.name)
  }
  return map
})

function playlistBadgesFor(track: Music): string[] {
  const ids = track.playlistIds ?? []
  const names: string[] = []
  for (const id of ids) {
    const name = playlistNameMap.value.get(id)
    if (name) {
      names.push(name)
    }
  }
  return names
}

function playlistSummaryFor(track: Music): string {
  const names = playlistBadgesFor(track)
  if (names.length === 0) {
    return ''
  }
  const head = names.slice(0, 2).join(' · ')
  return names.length > 2 ? `${head} · +${names.length - 2}` : head
}

const filteredTracks = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  const list = tracks.value ?? []
  const override = pendingOrder.value
  const base = override
    ? (() => {
        const map = new Map(list.map(t => [t.id, t]))
        const ordered = override.map(id => map.get(id)).filter(Boolean) as Music[]
        const remaining = list.filter(t => !override.includes(t.id))
        return [...ordered, ...remaining]
      })()
    : list
  const searched = keyword
    ? base.filter((item: Music) => {
        const searchable = [item.filename, item.title, item.artists, item.album]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        return searchable.includes(keyword)
      })
    : base
  return sortTracks(searched, sortKey.value)
})

const totalCount = computed(() => tracks.value?.length ?? 0)
const isSearching = computed(() => search.value.trim().length > 0)

// The index column is as wide as the longest row number.
const indexDigits = computed(() => Math.max(2, String(filteredTracks.value.length).length))

const isManualOrder = computed(() => sortKey.value === 'manual')
// Reordering is a write, so guests only get the manual order to read.
const canReorder = computed(() => isManualOrder.value && !isGuest.value)

function openSortMenu(event: MouseEvent): void {
  event.stopPropagation()
  const anchor = event.currentTarget as HTMLElement | null
  if (!anchor) {
    return
  }
  openFromAnchor(anchor, librarySortKeys.map(key => ({
    id: `sort:${key}`,
    label: t(`library.sort.${key}`),
    icon: sortKey.value === key ? 'i-jannchie-check' : 'i-jannchie-dot',
    onSelect: () => {
      sortKey.value = key
    },
  })))
}

const selection = useListSelection(() => filteredTracks.value.map(item => item.id))

watch(filteredTracks, (list) => {
  selection.prune(new Set(list.map(item => item.id)))
})

function handleTrackClick(id: string, event: MouseEvent): void {
  const { handled } = selection.handleClick(id, event)
  if (handled) {
    return
  }
  activateTrack(id)
}

function activateTrack(id: string): void {
  selection.clear()
  if (currentTrackId.value === id) {
    setPlaying(!isPlaying.value)
  }
  else {
    selectTrack(id, { contextTracks: tracks.value ?? [] })
    setPlaying(true)
  }
}

function trackCoverUrl(track: Music): string {
  const coverUrl = track.coverThumbUrl ?? track.coverUrl
  return coverUrl ? resolveApiUrl(coverUrl) : ''
}

function isDeleting(id: string): boolean {
  return deleteMutation.isPending.value && deleteMutation.variables.value === id
}

const editingTrack = ref<Music | null>(null)
const isEditOpen = computed(() => editingTrack.value !== null)

function openEdit(track: Music): void {
  editingTrack.value = track
}

function closeEdit(): void {
  editingTrack.value = null
}

async function handleDelete(id: string): Promise<void> {
  if (isDeleting(id)) {
    return
  }

  await deleteMutation.mutateAsync(id)

  if (currentTrackId.value === id) {
    setPlaying(false)
    selectTrack(null, { history: 'skip' })
  }
}

function resolveTracks(ids: string[]): Music[] {
  const byId = new Map((tracks.value ?? []).map(item => [item.id, item]))
  const result: Music[] = []
  for (const id of ids) {
    const track = byId.get(id)
    if (track) {
      result.push(track)
    }
  }
  return result
}

function menuItemsFor(track: Music) {
  const selectedIds = selection.toArray()
  const useBatch = selectedIds.length > 1 && selectedIds.includes(track.id)
  const targetTracks = useBatch ? resolveTracks(selectedIds) : [track]

  return buildItems({
    tracks: targetTracks,
    onEditMetadata: useBatch ? undefined : openEdit,
    onDelete: async (items) => {
      for (const t_ of items) {
        await handleDelete(t_.id)
      }
      selection.clear()
    },
  })
}

function handleContextMenu(track: Music, event: MouseEvent): void {
  if (!selection.isSelected(track.id) && selection.hasSelection.value) {
    selection.selectOne(track.id)
  }
  openFromEvent(event, menuItemsFor(track))
}

function openMoreMenu(track: Music, event: MouseEvent): void {
  event.stopPropagation()
  const anchor = event.currentTarget as HTMLElement | null
  if (anchor) {
    openFromAnchor(anchor, menuItemsFor(track))
  }
}

function openBatchMenu(event: MouseEvent): void {
  event.stopPropagation()
  const ids = selection.toArray()
  if (ids.length === 0) {
    return
  }
  const targetTracks = resolveTracks(ids)
  const items = buildItems({
    tracks: targetTracks,
    onDelete: async (xs) => {
      for (const t_ of xs) {
        await handleDelete(t_.id)
      }
      selection.clear()
    },
  })
  const anchor = event.currentTarget as HTMLElement | null
  if (anchor) {
    openFromAnchor(anchor, items)
  }
}

// ── Drag-and-drop reorder ──

function handleDragStart(trackId: string, event: DragEvent): void {
  if (!canReorder.value) {
    return
  }
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
  }
  dragTrackId.value = trackId
}

function handleDragOver(targetTrackId: string, event: DragEvent): void {
  if (!dragTrackId.value || dragTrackId.value === targetTrackId) {
    return
  }
  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move'
  }
  dragOverTrackId.value = targetTrackId
}

async function handleDrop(targetTrackId: string, event: DragEvent): Promise<void> {
  event.preventDefault()
  const sourceId = dragTrackId.value
  dragTrackId.value = null
  dragOverTrackId.value = null

  if (!sourceId || sourceId === targetTrackId) {
    return
  }

  const list = (tracks.value ?? []).map(t => t.id)
  const sourceIndex = list.indexOf(sourceId)
  const targetIndex = list.indexOf(targetTrackId)
  if (sourceIndex === -1 || targetIndex === -1) {
    return
  }

  const nextOrder = [...list]
  nextOrder.splice(sourceIndex, 1)
  nextOrder.splice(targetIndex, 0, sourceId)

  pendingOrder.value = nextOrder
  try {
    await reorderMutation.mutateAsync(nextOrder)
    pendingOrder.value = null
  }
  catch {
    pendingOrder.value = null
  }
}

function handleDragEnd(): void {
  dragTrackId.value = null
  dragOverTrackId.value = null
}

// Which edge of the hovered row the dragged one will land on: dropping moves
// it past the target when dragging down, in front of it when dragging up.
const dropEdge = computed<'before' | 'after' | null>(() => {
  const sourceId = dragTrackId.value
  const targetId = dragOverTrackId.value
  if (!sourceId || !targetId || sourceId === targetId) {
    return null
  }
  const ids = filteredTracks.value.map(item => item.id)
  return ids.indexOf(sourceId) < ids.indexOf(targetId) ? 'after' : 'before'
})

function dropPosition(trackId: string): 'before' | 'after' | null {
  return dragOverTrackId.value === trackId ? dropEdge.value : null
}
</script>

<template>
  <div class="page library">
    <!-- Title, search and sort stay in reach while the list scrolls. -->
    <div class="page-top">
      <header class="page-header">
        <div class="page-header__title">
          <h1 class="page-title">
            {{ t('nav.library') }}
          </h1>
          <!-- While a keyword filters the list the count reads "matches / all". -->
          <span
            v-if="isSearching && totalCount > 0"
            class="page-header__meta"
            aria-live="polite"
          >{{ filteredTracks.length }} / {{ totalCount }}</span>
          <span
            v-else-if="totalCount > 0"
            class="page-header__meta"
          >{{ t('playlist.trackCount', { n: totalCount }) }}</span>
        </div>
        <div
          v-if="!isGuest"
          class="page-header__actions"
        >
          <RouterLink
            class="btn"
            to="/upload"
          >
            <span
              class="i-jannchie-cloud-upload"
              aria-hidden="true"
            />
            {{ t('nav.upload') }}
          </RouterLink>
        </div>
      </header>

      <div class="page-toolbar list-toolbar">
        <label class="search-field list-search">
          <span
            class="i-jannchie-search"
            aria-hidden="true"
          />
          <input
            ref="searchInput"
            v-model="search"
            class="search-field__input"
            :placeholder="t('library.searchPlaceholder')"
            :aria-label="t('library.searchPlaceholder')"
            type="search"
            data-shortcut-search
            aria-keyshortcuts="/ Control+K Meta+K"
          >
          <button
            v-if="search"
            type="button"
            class="list-search__clear"
            :aria-label="t('common.actions.clear')"
            @click="clearSearch"
          >
            <span
              class="i-jannchie-x"
              aria-hidden="true"
            />
          </button>
          <kbd
            v-else
            class="kbd list-search__kbd"
            aria-hidden="true"
          >/</kbd>
        </label>
        <button
          type="button"
          class="btn btn--ghost list-sort"
          :aria-label="t('library.sort.label')"
          :title="t('library.sort.label')"
          @click="openSortMenu($event)"
        >
          <span
            class="i-jannchie-arrows-up-down"
            aria-hidden="true"
          />
          <span class="list-sort__text">{{ t(`library.sort.${sortKey}`) }}</span>
        </button>
      </div>
    </div>

    <!-- Error -->
    <div
      v-if="isError"
      class="page-body track-body track-body--state"
    >
      <div
        class="empty-state"
        role="alert"
      >
        <span class="empty-icon empty-icon--danger">
          <span
            class="i-jannchie-alert-circle"
            aria-hidden="true"
          />
        </span>
        <p class="empty-title">
          {{ t('library.loadFailed') }}
        </p>
        <p
          v-if="(error as Error)?.message"
          class="empty-text"
        >
          {{ (error as Error).message }}
        </p>
      </div>
    </div>

    <!-- Loading -->
    <div
      v-else-if="isPending"
      class="page-body track-body"
      aria-busy="true"
    >
      <div class="list">
        <div
          v-for="i in 8"
          :key="i"
          class="track-row track-row--skeleton list-row"
        >
          <span class="track-row__index list-row__index" />
          <div class="track-row__skel-cover skeleton" />
          <div class="list-row__main">
            <div
              class="track-row__skel-line skeleton"
              :style="{ width: `${skeletonTitleWidths[i % skeletonTitleWidths.length]}%` }"
            />
            <div
              class="track-row__skel-line track-row__skel-line--sub skeleton"
              :style="{ width: `${skeletonMetaWidths[i % skeletonMetaWidths.length]}%` }"
            />
          </div>
        </div>
      </div>
    </div>

    <!-- Empty -->
    <div
      v-else-if="filteredTracks.length === 0"
      class="page-body track-body track-body--state"
    >
      <div class="empty-state">
        <span class="empty-icon">
          <span
            :class="search ? 'i-jannchie-search' : 'i-jannchie-music'"
            aria-hidden="true"
          />
        </span>
        <p class="empty-title">
          {{ search ? t('library.noResultsTitle') : t('library.emptyTitle') }}
        </p>
        <p class="empty-text">
          {{ search ? t('library.noResultsHint') : t('library.emptyHint') }}
        </p>
        <RouterLink
          v-if="search && !isGuest"
          class="btn"
          :to="{ path: '/import', query: { q: search.trim() } }"
        >
          <span
            class="i-jannchie-compass"
            aria-hidden="true"
          />
          {{ t('library.searchInExplore') }}
        </RouterLink>
      </div>
    </div>

    <!-- Track list -->
    <div
      v-else
      class="page-body track-body"
      :class="{ 'track-body--selecting': selection.hasSelection.value }"
    >
      <div
        class="list"
        :style="{ '--index-ch': indexDigits }"
      >
        <div
          v-for="(track, index) in filteredTracks"
          :key="track.id"
          class="track-row list-row"
          :class="{
            'is-current': currentTrackId === track.id,
            'is-selected': selection.isSelected(track.id),
            'is-dragging': dragTrackId === track.id,
            'is-drop-before': dropPosition(track.id) === 'before',
            'is-drop-after': dropPosition(track.id) === 'after',
          }"
          :draggable="canReorder"
          role="button"
          tabindex="0"
          :aria-label="currentTrackId === track.id && isPlaying ? t('library.pauseTrack', { title: track.title || track.filename }) : t('library.playTrack', { title: track.title || track.filename })"
          :aria-current="currentTrackId === track.id ? 'true' : undefined"
          @click="handleTrackClick(track.id, $event)"
          @keydown.enter.self.prevent="activateTrack(track.id)"
          @keydown.space.self.prevent="activateTrack(track.id)"
          @contextmenu="handleContextMenu(track, $event)"
          @dragstart="handleDragStart(track.id, $event)"
          @dragover="handleDragOver(track.id, $event)"
          @drop="handleDrop(track.id, $event)"
          @dragend="handleDragEnd"
        >
          <span
            class="track-row__index list-row__index"
            aria-hidden="true"
          >
            <span
              v-if="selection.isSelected(track.id)"
              class="i-jannchie-check"
            />
            <SoundWave
              v-else-if="currentTrackId === track.id"
              :playing="isPlaying"
            />
            <template v-else>{{ index + 1 }}</template>
          </span>

          <div class="track-row__cover list-row__cover">
            <LazyCoverImage
              v-if="track.coverUrl"
              :src="trackCoverUrl(track)"
              :alt="track.title || track.filename"
              :thumbhash="track.coverThumbhash"
              width="40"
              height="40"
            />
            <span
              v-else
              class="i-jannchie-music"
              aria-hidden="true"
            />
            <span
              v-if="currentTrackId === track.id"
              class="track-row__cover-mark"
              aria-hidden="true"
            >
              <SoundWave :playing="isPlaying" />
            </span>
          </div>

          <div class="list-row__main">
            <p class="list-row__title">
              {{ track.title || track.filename }}
            </p>
            <p class="track-row__artist list-row__sub">
              <span
                v-if="track.source"
                :class="getSourceDisplay(track.source).icon"
                :title="getSourceDisplay(track.source).label"
                aria-hidden="true"
              />
              <span class="track-row__artist-name">{{ track.artists || track.filename }}</span>
            </p>
          </div>

          <span class="track-row__album">{{ track.album }}</span>

          <div class="track-row__info">
            <span
              v-if="playlistBadgesFor(track).length > 0"
              class="track-row__in"
              :title="t('library.inPlaylists', { names: playlistBadgesFor(track).join(', ') })"
            >
              <span
                class="i-jannchie-list-music"
                aria-hidden="true"
              />
              <span class="track-row__in-names">{{ playlistSummaryFor(track) }}</span>
            </span>
            <TrackPlayMeta :track="track" />
          </div>

          <span class="track-row__duration list-row__meta">{{ formatTrackDuration(track.durationSeconds) }}</span>

          <span class="list-row__actions">
            <button
              type="button"
              class="icon-btn icon-btn--sm"
              :aria-label="t('common.actions.moreOptions')"
              @click="openMoreMenu(track, $event)"
            >
              <span
                v-if="isDeleting(track.id)"
                class="i-jannchie-loading-spinner"
                aria-hidden="true"
              />
              <span
                v-else
                class="i-jannchie-dots"
                aria-hidden="true"
              />
            </button>
          </span>
        </div>
      </div>
    </div>

    <!-- Batch bar -->
    <div class="selection-dock">
      <Transition name="selection-bar">
        <div
          v-if="selection.hasSelection.value"
          class="selection-bar popover"
          role="toolbar"
        >
          <p class="selection-bar__count">
            {{ t('library.selectedCount', { n: selection.size.value }) }}
          </p>
          <button
            type="button"
            class="btn btn--sm"
            @click="openBatchMenu($event)"
          >
            <span
              class="i-jannchie-dots"
              aria-hidden="true"
            />
            {{ t('common.actions.moreOptions') }}
          </button>
          <button
            type="button"
            class="btn btn--ghost btn--sm"
            @click="selection.clear"
          >
            {{ t('common.actions.cancel') }}
          </button>
        </div>
      </Transition>
    </div>

    <MetadataEditDialog
      :open="isEditOpen"
      :track="editingTrack"
      @close="closeEdit"
    />
  </div>
</template>

<style scoped src="./list-toolbar.css" />

<style scoped src="./track-list.css" />
