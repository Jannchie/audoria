<script setup lang="ts">
import type { Music } from '../api/types.gen'
import type { TrackSortKey } from '../composables/useTrackSort'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import ListToolbar from '../components/ListToolbar.vue'
import MetadataEditDialog from '../components/MetadataEditDialog.vue'
import SelectionBar from '../components/SelectionBar.vue'
import TrackList from '../components/TrackList.vue'
import TrackRow from '../components/TrackRow.vue'
import TrackRowSkeleton from '../components/TrackRowSkeleton.vue'
import { useFeatures } from '../composables/useAppConfig'
import { useAuth } from '../composables/useAuth'
import { useContextMenu } from '../composables/useContextMenu'
import { useDragReorder } from '../composables/useDragReorder'
import { useListSelection } from '../composables/useListSelection'
import { useDeleteMusic, useMusicQuery, useReorderMusic } from '../composables/useMusic'
import { usePlayerState } from '../composables/usePlayerState'
import { usePlaylistsQuery } from '../composables/usePlaylists'
import { useTrackContextMenu } from '../composables/useTrackContextMenu'
import { sortTracks, TRACK_SORT_KEYS } from '../composables/useTrackSort'
import { searchTracks } from '../utils/trackSearch'

const librarySearchStateKey = 'audoria.library-search'
const librarySortStateKey = 'audoria.library-sort'

const { t } = useI18n()
const { isGuest } = useAuth()
const features = useFeatures()
const sortKey = ref<TrackSortKey>((globalThis.sessionStorage.getItem(librarySortStateKey) ?? 'addedDesc') as TrackSortKey)

const search = ref(globalThis.sessionStorage.getItem(librarySearchStateKey) ?? '')
const isSearching = computed(() => search.value.trim().length > 0)

// Search results come best match first. Another order can be picked for them
// without touching the order the whole library is kept in, and each new
// search starts again from the best match.
type LibrarySortKey = TrackSortKey | 'relevance'
const searchSortKey = ref<LibrarySortKey>('relevance')
watch(isSearching, (now) => {
  if (now) {
    searchSortKey.value = 'relevance'
  }
})
const activeSort = computed<LibrarySortKey>({
  get: () => isSearching.value ? searchSortKey.value : sortKey.value,
  set: (value) => {
    if (isSearching.value) {
      searchSortKey.value = value
    }
    else if (value !== 'relevance') {
      sortKey.value = value
    }
  },
})

const { data: tracks, isPending, isError, error } = useMusicQuery(
  computed(() => activeSort.value === 'manual' ? 'manual' : undefined),
)
const { data: playlists } = usePlaylistsQuery()
const deleteMutation = useDeleteMusic()
const reorderMutation = useReorderMusic()
const { currentTrackId, isPlaying, selectTrack, setPlaying } = usePlayerState()
const { buildItems } = useTrackContextMenu()
const { openFromEvent, openFromAnchor } = useContextMenu()

const sortOptions = computed(() => {
  const keys: LibrarySortKey[] = isSearching.value ? ['relevance', ...TRACK_SORT_KEYS] : [...TRACK_SORT_KEYS]
  return keys.map(key => ({ value: key, label: t(`library.sort.${key}`) }))
})

watch(search, (value) => {
  globalThis.sessionStorage.setItem(librarySearchStateKey, value)
})

watch(sortKey, (value) => {
  globalThis.sessionStorage.setItem(librarySortStateKey, value)
})

const playlistNameMap = computed(() => {
  const map = new Map<string, string>()
  for (const playlist of playlists.value ?? []) {
    map.set(playlist.id, playlist.name)
  }
  return map
})

function playlistNamesFor(track: Music): string[] {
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

const isManualOrder = computed(() => activeSort.value === 'manual')
// Reordering is a write, so guests only get the manual order to read.
const canReorder = computed(() => isManualOrder.value && !isGuest.value)

// A drop rearranges the whole library, also while a search shows only part of it.
const { draggingId, dropPosition, withPendingOrder, onDragStart, onDragOver, onDrop, onDragEnd } = useDragReorder(
  () => (tracks.value ?? []).map(item => item.id),
  orderedIds => reorderMutation.mutateAsync(orderedIds),
  { enabled: canReorder },
)

// Title, artists, album, file name, source, lyrics and the playlists a track
// is in are all searched; see utils/trackSearch for how matches are ranked.
const searchHits = computed(() => isSearching.value
  ? searchTracks(withPendingOrder(tracks.value ?? []), search.value, { playlistNames: playlistNamesFor })
  : null)

const filteredTracks = computed(() => {
  const hits = searchHits.value
  if (!hits) {
    return sortTracks(withPendingOrder(tracks.value ?? []), sortKey.value)
  }
  const found = hits.map(hit => hit.track)
  return activeSort.value === 'relevance' ? found : sortTracks(found, activeSort.value)
})

const lyricLines = computed(() => new Map((searchHits.value ?? [])
  .filter(hit => hit.lyricLine)
  .map(hit => [hit.track.id, hit.lyricLine])))

const totalCount = computed(() => tracks.value?.length ?? 0)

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

function openMoreMenu(track: Music, anchor: HTMLElement): void {
  openFromAnchor(anchor, menuItemsFor(track))
}

function openBatchMenu(anchor: HTMLElement): void {
  const ids = selection.toArray()
  if (ids.length === 0) {
    return
  }
  openFromAnchor(anchor, buildItems({
    tracks: resolveTracks(ids),
    onDelete: async (xs) => {
      for (const t_ of xs) {
        await handleDelete(t_.id)
      }
      selection.clear()
    },
  }))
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

      <ListToolbar
        v-model="search"
        v-model:sort="activeSort"
        :placeholder="t('library.searchPlaceholder')"
        :sort-label="t('library.sort.label')"
        :sort-options="sortOptions"
      />
    </div>

    <!-- Error -->
    <div
      v-if="isError"
      class="page-body library__state"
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
      class="page-body"
      aria-busy="true"
    >
      <TrackList>
        <TrackRowSkeleton
          v-for="i in 8"
          :key="i"
          :index="i"
        />
      </TrackList>
    </div>

    <!-- Empty -->
    <div
      v-else-if="filteredTracks.length === 0"
      class="page-body library__state"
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
          v-if="search && !isGuest && features.isOn('explore')"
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
      class="page-body"
    >
      <TrackList :count="filteredTracks.length">
        <TrackRow
          v-for="(track, index) in filteredTracks"
          :key="track.id"
          :track="track"
          :index="index + 1"
          :current="currentTrackId === track.id"
          :playing="currentTrackId === track.id && isPlaying"
          :selected="selection.isSelected(track.id)"
          :dragging="draggingId === track.id"
          :drop-position="dropPosition(track.id)"
          :busy="isDeleting(track.id)"
          :playlist-names="playlistNamesFor(track)"
          :lyric-line="lyricLines.get(track.id)"
          :draggable="canReorder"
          show-source
          @click="handleTrackClick(track.id, $event)"
          @activate="activateTrack(track.id)"
          @contextmenu="handleContextMenu(track, $event)"
          @more="openMoreMenu(track, $event)"
          @dragstart="onDragStart(track.id, $event)"
          @dragover="onDragOver(track.id, $event)"
          @drop="onDrop(track.id, $event)"
          @dragend="onDragEnd"
        />
      </TrackList>
    </div>

    <SelectionBar
      :count="selection.size.value"
      @more="openBatchMenu"
      @clear="selection.clear"
    />

    <MetadataEditDialog
      :open="isEditOpen"
      :track="editingTrack"
      @close="closeEdit"
    />
  </div>
</template>

<style scoped>
/* An empty or failed list: the message sits in the middle of the page. */
.library__state {
  display: grid;
  place-items: center;
}
</style>
