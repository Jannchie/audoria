<script setup lang="ts">
import type { TrackSortKey } from '../composables/useTrackSort'
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import LazyCoverImage from '../components/LazyCoverImage.vue'
import PlaylistCover from '../components/PlaylistCover.vue'
import SoundWave from '../components/SoundWave.vue'
import TrackPlayMeta from '../components/TrackPlayMeta.vue'
import { useAuth } from '../composables/useAuth'
import { useConfirm } from '../composables/useConfirm'
import { useContextMenu } from '../composables/useContextMenu'
import { useListSelection } from '../composables/useListSelection'
import { resolveApiUrl } from '../composables/useMusic'
import { usePlayerState } from '../composables/usePlayerState'
import {
  useDeletePlaylist,
  usePlaylistDetailQuery,
  useReorderPlaylistTracks,
  useUpdatePlaylist,
} from '../composables/usePlaylists'
import { useToast } from '../composables/useToast'
import { useTrackContextMenu } from '../composables/useTrackContextMenu'
import { sortTracks } from '../composables/useTrackSort'
import { formatTrackDuration } from '../utils/audio'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const { isGuest } = useAuth()
const playlistId = computed(() => {
  const value = route.params.id
  return typeof value === 'string' ? value : null
})

const playlistQuery = usePlaylistDetailQuery(playlistId)
const updatePlaylistMutation = useUpdatePlaylist()
const deletePlaylistMutation = useDeletePlaylist()
const reorderMutation = useReorderPlaylistTracks()
const {
  currentTrackId,
  isPlaying,
  playbackContext,
  selectTrack,
  setPlayMode,
  setPlaying,
  syncTrackContext,
} = usePlayerState()
const { confirm } = useConfirm()
const toast = useToast()
const skeletonTitleWidths = [72, 56, 80, 48, 68, 60]
const skeletonMetaWidths = [38, 30, 44, 26, 40, 34]
const { buildItems } = useTrackContextMenu()
const { openFromEvent, openFromAnchor } = useContextMenu()

const name = ref('')
const description = ref('')
const formError = ref('')
const isEditing = ref(false)
const nameInput = ref<HTMLInputElement | null>(null)
const dragTrackId = ref<string | null>(null)
const dragOverTrackId = ref<string | null>(null)
const pendingOrder = ref<string[] | null>(null)
const sortKey = ref<TrackSortKey>('manual')
const playlistSortKeys: TrackSortKey[] = ['manual', 'addedDesc', 'nameAsc', 'nameDesc', 'artistAsc', 'durationDesc', 'durationAsc', 'playsDesc', 'lastPlayedDesc']

const playlist = computed(() => playlistQuery.data.value ?? null)
const baseTracks = computed(() => {
  const base = playlist.value?.tracks ?? []
  const override = pendingOrder.value
  if (!override) {
    return base
  }
  const map = new Map(base.map(track => [track.id, track]))
  const ordered = override.map(id => map.get(id)).filter(Boolean) as typeof base
  const remaining = base.filter(track => !override.includes(track.id))
  return [...ordered, ...remaining]
})

const tracks = computed(() => sortTracks(baseTracks.value, sortKey.value))
const isManualOrder = computed(() => sortKey.value === 'manual')
// Reordering is a write, so guests only get the manual order to read.
const canReorder = computed(() => isManualOrder.value && !isGuest.value)

function trackCoverUrl(track: { coverUrl: string | null, coverThumbUrl: string | null }): string {
  const url = track.coverThumbUrl ?? track.coverUrl
  return url ? resolveApiUrl(url) : ''
}

const selection = useListSelection(() => tracks.value.map(track => track.id))

watch(tracks, (list) => {
  selection.prune(new Set(list.map(track => track.id)))
})
const isCurrentPlaylistContext = computed(() =>
  playbackContext.value?.type === 'playlist'
  && playbackContext.value.playlistId === playlistId.value,
)

watch(playlist, (value) => {
  name.value = value?.name ?? ''
  description.value = value?.description ?? ''
}, { immediate: true })

watch(playlist, (value) => {
  if (!value || !playlistId.value || !isCurrentPlaylistContext.value) {
    return
  }
  syncTrackContext(value.tracks, { type: 'playlist', playlistId: playlistId.value })
}, { immediate: true })

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const remainingMinutes = minutes % 60
  if (hours > 0) {
    return `${hours}h ${remainingMinutes}m`
  }
  return `${remainingMinutes}m`
}

function isTrackActive(trackId: string): boolean {
  return currentTrackId.value === trackId && isCurrentPlaylistContext.value
}

// The index column is as wide as the longest row number.
const indexDigits = computed(() => Math.max(2, String(tracks.value.length).length))

function playTrack(trackId: string, event?: MouseEvent): void {
  if (!playlist.value || !playlistId.value) {
    return
  }
  if (event) {
    const { handled } = selection.handleClick(trackId, event)
    if (handled) {
      return
    }
  }
  selection.clear()

  if (isTrackActive(trackId)) {
    setPlaying(!isPlaying.value)
    return
  }

  selectTrack(trackId, {
    contextTracks: playlist.value.tracks,
    context: { type: 'playlist', playlistId: playlistId.value },
  })
  setPlaying(true)
}

function playAll(): void {
  const firstTrackId = tracks.value[0]?.id
  if (!firstTrackId || !playlistId.value) {
    return
  }

  selectTrack(firstTrackId, {
    contextTracks: tracks.value,
    context: { type: 'playlist', playlistId: playlistId.value },
  })
  setPlaying(true)
}

function shuffleAll(): void {
  const ids = tracks.value.map(track => track.id)
  if (ids.length === 0 || !playlistId.value) {
    return
  }
  setPlayMode('shuffle')
  const startId = ids[Math.floor(Math.random() * ids.length)]
  selectTrack(startId, {
    contextTracks: tracks.value,
    context: { type: 'playlist', playlistId: playlistId.value },
  })
  setPlaying(true)
}

async function savePlaylist(): Promise<void> {
  if (!playlistId.value) {
    return
  }

  const trimmedName = name.value.trim()
  if (!trimmedName) {
    formError.value = t('playlist.nameRequired')
    return
  }

  formError.value = ''

  try {
    const updated = await updatePlaylistMutation.mutateAsync({
      id: playlistId.value,
      name: trimmedName,
      description: description.value.trim() || null,
    })
    if (isCurrentPlaylistContext.value) {
      syncTrackContext(updated.tracks, { type: 'playlist', playlistId: updated.id })
    }
    isEditing.value = false
  }
  catch (error_) {
    formError.value = error_ instanceof Error ? error_.message : t('playlist.updateFailed')
  }
}

// Editing starts in the name field.
watch(isEditing, async (editing) => {
  if (editing) {
    await nextTick()
    nameInput.value?.focus()
  }
})

function cancelEdit(): void {
  name.value = playlist.value?.name ?? ''
  description.value = playlist.value?.description ?? ''
  formError.value = ''
  isEditing.value = false
}

function openHeaderMenu(event: MouseEvent): void {
  event.stopPropagation()
  const anchor = event.currentTarget as HTMLElement | null
  if (!anchor) {
    return
  }
  openFromAnchor(anchor, [
    {
      id: 'edit',
      label: t('common.actions.editMetadata'),
      icon: 'i-jannchie-edit',
      onSelect: () => {
        isEditing.value = true
      },
    },
    {
      id: 'add-tracks',
      label: t('playlist.addTracks'),
      icon: 'i-jannchie-list-music-plus',
      onSelect: () => goToLibrary(),
    },
    { id: 'div', label: '', divider: true },
    {
      id: 'delete',
      label: t('playlist.deletePlaylist'),
      icon: 'i-jannchie-trash',
      danger: true,
      onSelect: () => handleDeletePlaylist(),
    },
  ])
}

async function reorderTracks(trackIds: string[]): Promise<void> {
  if (!playlistId.value) {
    return
  }

  const updated = await reorderMutation.mutateAsync({
    playlistId: playlistId.value,
    trackIds,
  })

  if (isCurrentPlaylistContext.value) {
    syncTrackContext(updated.tracks, { type: 'playlist', playlistId: updated.id })
  }
}

async function handleDeletePlaylist(): Promise<void> {
  if (!playlistId.value) {
    return
  }

  const confirmed = await confirm({
    title: t('confirm.deletePlaylistTitle', { name: playlist.value?.name ?? '' }),
    message: t('confirm.deletePlaylistMessage'),
    confirmLabel: t('confirm.delete'),
    danger: true,
  })
  if (!confirmed) {
    return
  }

  try {
    await deletePlaylistMutation.mutateAsync(playlistId.value)
  }
  catch {
    toast.show({ message: t('feedback.failed'), icon: 'i-jannchie-alert-circle', tone: 'danger' })
    return
  }
  toast.show({ message: t('feedback.playlistDeleted'), icon: 'i-jannchie-trash' })

  if (isCurrentPlaylistContext.value) {
    selectTrack(null, {
      contextTracks: [],
      context: { type: 'library' },
      history: 'skip',
    })
  }

  router.push('/playlists')
}

function goToLibrary(): void {
  router.push('/library')
}

function menuItemsForTrack(trackId: string) {
  const byId = new Map(tracks.value.map(track => [track.id, track]))
  const selectedIds = selection.toArray()
  const useBatch = selectedIds.length > 1 && selectedIds.includes(trackId)
  const targetTracks = useBatch
    ? selectedIds.map(id => byId.get(id)).filter(Boolean) as typeof tracks.value
    : [byId.get(trackId)].filter(Boolean) as typeof tracks.value
  if (targetTracks.length === 0) {
    return []
  }
  return buildItems({
    tracks: targetTracks,
    playlistContext: playlistId.value ? { playlistId: playlistId.value } : undefined,
  })
}

function handleTrackContextMenu(trackId: string, event: MouseEvent): void {
  event.preventDefault()
  if (!selection.isSelected(trackId) && selection.hasSelection.value) {
    selection.selectOne(trackId)
  }
  openFromEvent(event, menuItemsForTrack(trackId))
}

function openTrackMoreMenu(trackId: string, event: MouseEvent): void {
  event.stopPropagation()
  const anchor = event.currentTarget as HTMLElement | null
  if (anchor) {
    openFromAnchor(anchor, menuItemsForTrack(trackId))
  }
}

function openSelectionMenu(event: MouseEvent): void {
  event.stopPropagation()
  const ids = selection.toArray()
  if (ids.length === 0) {
    return
  }
  const byId = new Map(tracks.value.map(track => [track.id, track]))
  const targetTracks = ids.map(id => byId.get(id)).filter(Boolean) as typeof tracks.value
  const items = buildItems({
    tracks: targetTracks,
    playlistContext: playlistId.value ? { playlistId: playlistId.value } : undefined,
  })
  const anchor = event.currentTarget as HTMLElement | null
  if (anchor) {
    openFromAnchor(anchor, items)
  }
}

function openSortMenu(event: MouseEvent): void {
  event.stopPropagation()
  const anchor = event.currentTarget as HTMLElement | null
  if (!anchor) {
    return
  }
  openFromAnchor(anchor, playlistSortKeys.map(key => ({
    id: `sort:${key}`,
    label: t(`playlist.trackSort.${key}`),
    icon: sortKey.value === key ? 'i-jannchie-check' : 'i-jannchie-dot',
    onSelect: () => {
      sortKey.value = key
    },
  })))
}

function handleDragStart(trackId: string, event: DragEvent): void {
  if (!canReorder.value) {
    event.preventDefault()
    return
  }
  if (!event.dataTransfer) {
    return
  }
  dragTrackId.value = trackId
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', trackId)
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
  const ids = tracks.value.map(track => track.id)
  const fromIndex = ids.indexOf(sourceId)
  const toIndex = ids.indexOf(targetTrackId)
  if (fromIndex === -1 || toIndex === -1) {
    return
  }
  const nextOrder = [...ids]
  const [moved] = nextOrder.splice(fromIndex, 1)
  nextOrder.splice(toIndex, 0, moved)
  pendingOrder.value = nextOrder
  try {
    await reorderTracks(nextOrder)
  }
  finally {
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
  const ids = tracks.value.map(track => track.id)
  return ids.indexOf(sourceId) < ids.indexOf(targetId) ? 'after' : 'before'
})

function dropPosition(trackId: string): 'before' | 'after' | null {
  return dragOverTrackId.value === trackId ? dropEdge.value : null
}
</script>

<template>
  <div class="page playlist-detail">
    <!-- Error -->
    <div
      v-if="playlistQuery.isError.value"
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
          {{ t('playlist.loadFailed') }}
        </p>
        <p
          v-if="(playlistQuery.error.value as Error)?.message"
          class="empty-text"
        >
          {{ (playlistQuery.error.value as Error).message }}
        </p>
        <RouterLink
          class="btn"
          to="/playlists"
        >
          {{ t('nav.playlists') }}
        </RouterLink>
      </div>
    </div>

    <template v-else-if="playlist">
      <!-- Cover, name, facts and the main actions in one row. -->
      <div class="page-top detail-top">
        <header
          class="detail-head"
          :class="{ 'detail-head--editing': isEditing }"
        >
          <div class="detail-head__cover">
            <PlaylistCover
              :urls="playlist.previewCoverUrls"
              :thumbhashes="playlist.previewCoverThumbhashes"
              size="fill"
              :rounded="false"
            />
          </div>

          <div class="detail-head__text">
            <template v-if="isEditing">
              <input
                ref="nameInput"
                v-model="name"
                class="input"
                type="text"
                maxlength="120"
                :aria-label="t('metadata.fields.title')"
                :aria-invalid="formError ? 'true' : undefined"
                :disabled="updatePlaylistMutation.isPending.value"
                @keydown.enter.prevent="savePlaylist"
                @keydown.esc.stop.prevent="cancelEdit"
              >
              <textarea
                v-model="description"
                class="input"
                rows="2"
                maxlength="2000"
                :placeholder="t('playlist.descriptionPlaceholder')"
                :aria-label="t('playlist.descriptionPlaceholder')"
                :disabled="updatePlaylistMutation.isPending.value"
                @keydown.esc.stop.prevent="cancelEdit"
              />
            </template>
            <template v-else>
              <h1 class="page-title">
                {{ playlist.name }}
              </h1>
              <p
                v-if="playlist.description"
                class="detail-head__description"
                :title="playlist.description"
              >
                {{ playlist.description }}
              </p>
            </template>
            <p
              v-if="formError"
              class="field__hint field__hint--danger"
              role="alert"
            >
              {{ formError }}
            </p>
            <p class="detail-head__meta">
              <RouterLink
                class="text-link"
                to="/playlists"
              >
                {{ t('nav.playlists') }}
              </RouterLink>
              <span aria-hidden="true">·</span>
              <span>{{ t('playlist.trackCount', { n: playlist.trackCount }) }}</span>
              <template v-if="playlist.trackCount > 0">
                <span aria-hidden="true">·</span>
                <span>{{ formatDuration(playlist.totalDurationSeconds) }}</span>
              </template>
            </p>
          </div>

          <div class="detail-head__actions">
            <template v-if="isEditing">
              <button
                type="button"
                class="btn btn--ghost"
                :disabled="updatePlaylistMutation.isPending.value"
                @click="cancelEdit"
              >
                {{ t('common.actions.cancel') }}
              </button>
              <button
                type="button"
                class="btn btn--primary"
                :disabled="updatePlaylistMutation.isPending.value"
                @click="savePlaylist"
              >
                <span
                  :class="updatePlaylistMutation.isPending.value ? 'i-jannchie-loading-spinner' : 'i-jannchie-check'"
                  aria-hidden="true"
                />
                {{ t('common.actions.save') }}
              </button>
            </template>
            <template v-else>
              <button
                type="button"
                class="detail-head__grow btn btn--primary"
                :disabled="tracks.length === 0"
                @click="playAll"
              >
                <span
                  class="i-jannchie-fill-play"
                  aria-hidden="true"
                />
                {{ t('playlist.playAll') }}
              </button>
              <button
                type="button"
                class="detail-head__grow btn"
                :disabled="tracks.length === 0"
                @click="shuffleAll"
              >
                <span
                  class="i-jannchie-shuffle"
                  aria-hidden="true"
                />
                {{ t('playlist.shuffle') }}
              </button>
              <button
                v-if="tracks.length > 0"
                type="button"
                class="btn btn--ghost"
                :aria-label="t('library.sort.label')"
                :title="t('library.sort.label')"
                @click="openSortMenu($event)"
              >
                <span
                  class="i-jannchie-arrows-up-down"
                  aria-hidden="true"
                />
                <span class="detail-head__sort-text">{{ t(`playlist.trackSort.${sortKey}`) }}</span>
              </button>
              <button
                v-if="!isGuest"
                type="button"
                class="icon-btn"
                :aria-label="t('common.actions.moreOptions')"
                :title="t('common.actions.moreOptions')"
                @click="openHeaderMenu($event)"
              >
                <span
                  class="i-jannchie-dots"
                  aria-hidden="true"
                />
              </button>
            </template>
          </div>
        </header>
      </div>

      <!-- Empty -->
      <div
        v-if="tracks.length === 0"
        class="page-body track-body track-body--state"
      >
        <div class="empty-state">
          <span class="empty-icon">
            <span
              class="i-jannchie-list-music"
              aria-hidden="true"
            />
          </span>
          <p class="empty-text">
            {{ t('playlist.empty') }}
          </p>
          <RouterLink
            class="btn"
            to="/library"
          >
            <span
              class="i-jannchie-list-music-plus"
              aria-hidden="true"
            />
            {{ t('playlist.addTracks') }}
          </RouterLink>
        </div>
      </div>

      <!-- Track list -->
      <div
        v-else
        class="page-body track-body"
        :class="{ 'track-body--selecting': selection.hasSelection.value }"
      >
        <!-- Numbered at every width: the order of a playlist is part of it. -->
        <div
          class="list track-list--numbered"
          :style="{ '--index-ch': indexDigits }"
        >
          <div
            v-for="(track, index) in tracks"
            :key="track.id"
            class="track-row list-row"
            :class="{
              'is-current': isTrackActive(track.id),
              'is-selected': selection.isSelected(track.id),
              'is-dragging': dragTrackId === track.id,
              'is-drop-before': dropPosition(track.id) === 'before',
              'is-drop-after': dropPosition(track.id) === 'after',
            }"
            :draggable="canReorder"
            role="button"
            tabindex="0"
            :aria-label="isTrackActive(track.id) && isPlaying ? t('library.pauseTrack', { title: track.title || track.filename }) : t('library.playTrack', { title: track.title || track.filename })"
            :aria-current="isTrackActive(track.id) ? 'true' : undefined"
            @click="playTrack(track.id, $event)"
            @keydown.enter.self.prevent="playTrack(track.id)"
            @keydown.space.self.prevent="playTrack(track.id)"
            @contextmenu="handleTrackContextMenu(track.id, $event)"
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
                v-else-if="isTrackActive(track.id)"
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
            </div>

            <div class="list-row__main">
              <p class="list-row__title">
                {{ track.title || track.filename }}
              </p>
              <p class="list-row__sub">
                {{ track.artists || track.filename }}
              </p>
            </div>

            <span class="track-row__album">{{ track.album }}</span>

            <div class="track-row__info">
              <TrackPlayMeta :track="track" />
            </div>

            <span class="track-row__duration list-row__meta">{{ formatTrackDuration(track.durationSeconds) }}</span>

            <span class="list-row__actions">
              <button
                type="button"
                class="icon-btn icon-btn--sm"
                :aria-label="t('common.actions.moreOptions')"
                @click.stop="openTrackMoreMenu(track.id, $event)"
              >
                <span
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
              @click="openSelectionMenu($event)"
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
    </template>

    <!-- Loading -->
    <template v-else-if="playlistQuery.isPending.value">
      <div
        class="detail-head"
        aria-busy="true"
      >
        <div class="detail-head__cover skeleton" />
        <div class="detail-head__text">
          <div class="detail-head__skel-line detail-head__skel-line--title skeleton" />
          <div class="detail-head__skel-line detail-head__skel-line--meta skeleton" />
        </div>
      </div>
      <div class="page-body track-body">
        <div class="list track-list--numbered">
          <div
            v-for="i in 6"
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
    </template>
  </div>
</template>

<style scoped src="./track-list.css" />

<style scoped>
/* ---- Head: cover, name and facts, actions ----
   One row from 768px up, where it also sticks (it is a .page-top). On a phone
   the actions take a second row and the head scrolls away with the page. */
.detail-head {
  display: grid;
  grid-template-areas:
    'cover text'
    'actions actions';
  grid-template-columns: 4rem minmax(0, 1fr);
  align-items: center;
  gap: 0.875rem;
  padding: 0.75rem var(--page-pad);
}

.detail-head__cover {
  grid-area: cover;
  overflow: hidden;
  aspect-ratio: 1;
  border-radius: var(--radius-md);
  background: var(--surface-2);
}

.detail-head__text {
  display: grid;
  grid-area: text;
  gap: 0.125rem;
  min-width: 0;
}

.detail-head__description {
  display: -webkit-box;
  margin: 0;
  overflow: hidden;
  font-size: 0.8125rem;
  line-height: 1.45;
  color: var(--text-2);
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

.detail-head__meta {
  display: flex;
  align-items: baseline;
  gap: 0.375rem;
  margin: 0;
  font-size: 0.8125rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  white-space: nowrap;
}

.detail-head__actions {
  display: flex;
  grid-area: actions;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
}

/* On a phone the two play buttons share the row. */
.detail-head__grow {
  flex: 1 1 0;
  min-width: 0;
}

.detail-head__sort-text {
  display: none;
}

/* Edit mode: the name and description fields take the text column. */
.detail-head--editing {
  align-items: start;
}

.detail-head--editing .detail-head__text {
  gap: 0.5rem;
}

.detail-head--editing .detail-head__actions {
  justify-content: flex-end;
}

.detail-head__skel-line {
  height: 0.625rem;
  border-radius: 3px;
}

.detail-head__skel-line--title {
  width: min(14rem, 70%);
  height: 1rem;
}

.detail-head__skel-line--meta {
  width: 7rem;
  margin-top: 0.5rem;
}

@media (max-width: 767px) {
  .detail-top {
    position: static;
    animation: none;
  }
}

@media (min-width: 768px) {
  .detail-head {
    grid-template-areas: 'cover text actions';
    grid-template-columns: 4.5rem minmax(0, 1fr) auto;
    gap: 1rem;
  }

  .detail-head__description {
    -webkit-line-clamp: 1;
    line-clamp: 1;
  }

  .detail-head__grow {
    flex: 0 0 auto;
  }

  .detail-head--editing .detail-head__text {
    max-width: 32rem;
  }
}

@media (min-width: 1024px) {
  .detail-head__sort-text {
    display: inline;
  }
}
</style>
