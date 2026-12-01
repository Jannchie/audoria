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
import { useAuth } from '../composables/useAuth'
import { useContextMenu } from '../composables/useContextMenu'
import { useListSelection } from '../composables/useListSelection'
import { useDeleteMusic, useMusicQuery, useReorderMusic } from '../composables/useMusic'
import { usePlayerState } from '../composables/usePlayerState'
import { usePlaylistsQuery } from '../composables/usePlaylists'
import { useTrackContextMenu } from '../composables/useTrackContextMenu'
import { sortTracks } from '../composables/useTrackSort'

const librarySearchStateKey = 'audoria.library-search'
const librarySortStateKey = 'audoria.library-sort'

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
const sortOptions = computed(() => librarySortKeys.map(key => ({ value: key, label: t(`library.sort.${key}`) })))

const search = ref(globalThis.sessionStorage.getItem(librarySearchStateKey) ?? '')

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

const isManualOrder = computed(() => sortKey.value === 'manual')
// Reordering is a write, so guests only get the manual order to read.
const canReorder = computed(() => isManualOrder.value && !isGuest.value)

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

      <ListToolbar
        v-model="search"
        v-model:sort="sortKey"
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
        <TrackRow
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
          :dragging="dragTrackId === track.id"
          :drop-position="dropPosition(track.id)"
          :busy="isDeleting(track.id)"
          :playlist-names="playlistNamesFor(track)"
          :draggable="canReorder"
          show-source
          @click="handleTrackClick(track.id, $event)"
          @activate="activateTrack(track.id)"
          @contextmenu="handleContextMenu(track, $event)"
          @more="openMoreMenu(track, $event)"
          @dragstart="handleDragStart(track.id, $event)"
          @dragover="handleDragOver(track.id, $event)"
          @drop="handleDrop(track.id, $event)"
          @dragend="handleDragEnd"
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
