<script setup lang="ts">
import type { Playlist } from '../api/types.gen'
import { computed, nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import PlaylistCover from '../components/PlaylistCover.vue'
import SoundWave from '../components/SoundWave.vue'
import { useAuth } from '../composables/useAuth'
import { useConfirm } from '../composables/useConfirm'
import { useContextMenu } from '../composables/useContextMenu'
import { useDialogFocus } from '../composables/useDialogFocus'
import { usePlayerState } from '../composables/usePlayerState'
import { useCreatePlaylist, useDeletePlaylist, usePlaylistDetailFetcher, usePlaylistsQuery } from '../composables/usePlaylists'
import { useToast } from '../composables/useToast'

type SortKey = 'updated' | 'created' | 'nameAsc' | 'nameDesc' | 'tracks'

const { t } = useI18n()
const router = useRouter()
const { isGuest } = useAuth()
const { data: playlists, isPending, isError, error } = usePlaylistsQuery()
const createPlaylistMutation = useCreatePlaylist()
const deletePlaylistMutation = useDeletePlaylist()
const { confirm } = useConfirm()
const toast = useToast()
const { openFromAnchor } = useContextMenu()
const nameInput = ref<HTMLInputElement | null>(null)
const searchInput = ref<HTMLInputElement | null>(null)
const createPanel = ref<HTMLElement | null>(null)

const search = ref('')
const sort = ref<SortKey>('updated')
const showCreate = ref(false)
const name = ref('')
const description = ref('')
const formError = ref('')
const { onKeydown: trapCreateFocus } = useDialogFocus(showCreate, createPanel, { initialFocus: () => nameInput.value })

function clearSearch(): void {
  search.value = ''
  searchInput.value?.focus()
}

const sortOptions = computed<Array<{ value: SortKey, label: string }>>(() => [
  { value: 'updated', label: t('playlist.sortUpdatedDesc') },
  { value: 'created', label: t('playlist.sortCreatedDesc') },
  { value: 'nameAsc', label: t('playlist.sortNameAsc') },
  { value: 'nameDesc', label: t('playlist.sortNameDesc') },
  { value: 'tracks', label: t('playlist.sortTracksDesc') },
])

const sortLabel = computed(() => sortOptions.value.find(option => option.value === sort.value)?.label ?? '')

function openSortMenu(event: MouseEvent): void {
  event.stopPropagation()
  const anchor = event.currentTarget as HTMLElement | null
  if (!anchor) {
    return
  }
  openFromAnchor(anchor, sortOptions.value.map(option => ({
    id: `sort:${option.value}`,
    label: option.label,
    icon: sort.value === option.value ? 'i-jannchie-check' : 'i-jannchie-dot',
    onSelect: () => {
      sort.value = option.value
    },
  })))
}

const filteredPlaylists = computed(() => {
  const source = playlists.value ?? []
  const keyword = search.value.trim().toLowerCase()
  const filtered = keyword
    ? source.filter((playlist) => {
        const fields = [playlist.name, playlist.description].filter(Boolean).join(' ').toLowerCase()
        return fields.includes(keyword)
      })
    : [...source]

  return filtered.sort((a, b) => {
    switch (sort.value) {
      case 'nameAsc': { return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      }
      case 'nameDesc': { return b.name.localeCompare(a.name, undefined, { sensitivity: 'base' })
      }
      case 'tracks': { return b.trackCount - a.trackCount
      }
      case 'created': { return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      }
      default: { return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      }
    }
  })
})

const isCreating = computed(() => createPlaylistMutation.isPending.value)

function formatDuration(seconds: number): string {
  const totalMinutes = Math.floor(seconds / 60)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0) {
    return `${hours}h ${minutes}m`
  }
  return `${minutes}m`
}

function resetCreateForm(): void {
  name.value = ''
  description.value = ''
  formError.value = ''
}

async function toggleCreate(): Promise<void> {
  showCreate.value = !showCreate.value
  if (!showCreate.value) {
    resetCreateForm()
    return
  }
  await nextTick()
  nameInput.value?.focus()
}

// Escape and a click on the scrim close the dialog, unless a save is under way.
function closeCreate(): void {
  if (showCreate.value && !isCreating.value) {
    void toggleCreate()
  }
}

function handleCreateKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeCreate()
    return
  }
  trapCreateFocus(event)
}

async function handleCreate(): Promise<void> {
  const trimmedName = name.value.trim()
  if (!trimmedName) {
    formError.value = t('playlist.nameRequired')
    return
  }

  formError.value = ''

  try {
    const playlist = await createPlaylistMutation.mutateAsync({
      name: trimmedName,
      description: description.value.trim() || null,
    })
    resetCreateForm()
    showCreate.value = false
    router.push(`/playlists/${playlist.id}`)
  }
  catch (error_) {
    formError.value = error_ instanceof Error ? error_.message : t('playlist.createFailed')
  }
}

async function handleDelete(playlist: Playlist, event: MouseEvent): Promise<void> {
  event.stopPropagation()
  if (deletePlaylistMutation.isPending.value) {
    return
  }

  const confirmed = await confirm({
    title: t('confirm.deletePlaylistTitle', { name: playlist.name }),
    message: t('confirm.deletePlaylistMessage'),
    confirmLabel: t('confirm.delete'),
    danger: true,
  })
  if (!confirmed) {
    return
  }

  try {
    await deletePlaylistMutation.mutateAsync(playlist.id)
    toast.show({ message: t('feedback.playlistDeleted'), icon: 'i-jannchie-trash' })
  }
  catch {
    toast.show({ message: t('feedback.failed'), icon: 'i-jannchie-alert-circle', tone: 'danger' })
  }
}

function openPlaylist(id: string): void {
  router.push(`/playlists/${id}`)
}

const { isPlaying, playbackContext, selectTrack, setPlaying } = usePlayerState()
const fetchPlaylistDetail = usePlaylistDetailFetcher()
const startingPlaylistId = ref<string | null>(null)

function isCurrentPlaylist(id: string): boolean {
  return playbackContext.value?.type === 'playlist' && playbackContext.value.playlistId === id
}

async function playPlaylist(playlist: Playlist, event: MouseEvent): Promise<void> {
  event.stopPropagation()
  if (startingPlaylistId.value) {
    return
  }
  startingPlaylistId.value = playlist.id
  try {
    const detail = await fetchPlaylistDetail(playlist.id)
    const first = detail.tracks[0]
    if (!first) {
      return
    }
    selectTrack(first.id, {
      contextTracks: detail.tracks,
      context: { type: 'playlist', playlistId: playlist.id },
    })
    setPlaying(true)
  }
  catch {
    toast.show({ message: t('feedback.failed'), icon: 'i-jannchie-alert-circle', tone: 'danger' })
  }
  finally {
    startingPlaylistId.value = null
  }
}
</script>

<template>
  <div class="page playlists">
    <div class="page-top">
      <header class="page-header">
        <div class="page-header__title">
          <h1 class="page-title">
            {{ t('nav.playlists') }}
          </h1>
          <span
            v-if="playlists?.length"
            class="page-header__meta"
          >{{ t('playlist.playlistCount', { n: playlists.length }) }}</span>
        </div>
        <div
          v-if="!isGuest"
          class="page-header__actions"
        >
          <button
            type="button"
            class="btn"
            :disabled="isCreating"
            aria-haspopup="dialog"
            :aria-expanded="showCreate"
            :aria-label="t('playlist.newPlaylist')"
            @click="toggleCreate"
          >
            <span
              class="i-jannchie-plus"
              aria-hidden="true"
            />
            <span class="playlists__create-text">{{ t('playlist.newPlaylist') }}</span>
          </button>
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
            :placeholder="t('playlist.searchPlaceholder')"
            :aria-label="t('playlist.searchPlaceholder')"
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
          :aria-label="t('playlist.sortBy')"
          :title="t('playlist.sortBy')"
          @click="openSortMenu($event)"
        >
          <span
            class="i-jannchie-arrows-up-down"
            aria-hidden="true"
          />
          <span class="list-sort__text">{{ sortLabel }}</span>
        </button>
      </div>
    </div>

    <!-- Error -->
    <div
      v-if="isError"
      class="page-body playlists__state"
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
          {{ t('playlist.listLoadFailed') }}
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
      <div class="card-grid playlist-grid">
        <div
          v-for="index in 6"
          :key="index"
          class="playlist-card playlist-card--skeleton cover-card"
        >
          <div class="playlist-card__skel-cover skeleton" />
          <div>
            <div class="playlist-card__skel-line playlist-card__skel-line--title skeleton" />
            <div class="playlist-card__skel-line playlist-card__skel-line--meta skeleton" />
          </div>
        </div>
      </div>
    </div>

    <!-- Empty -->
    <div
      v-else-if="filteredPlaylists.length === 0"
      class="page-body playlists__state"
    >
      <div class="empty-state">
        <span class="empty-icon">
          <span
            :class="search ? 'i-jannchie-search' : 'i-jannchie-list-music'"
            aria-hidden="true"
          />
        </span>
        <p class="empty-title">
          {{ search ? t('library.noResultsTitle') : t('playlist.emptyListTitle') }}
        </p>
        <p class="empty-text">
          {{ search ? t('library.noResultsHint') : t('playlist.emptyListHint') }}
        </p>
        <button
          v-if="!search && !showCreate && !isGuest"
          type="button"
          class="btn"
          @click="toggleCreate"
        >
          <span
            class="i-jannchie-plus"
            aria-hidden="true"
          />
          {{ t('playlist.newPlaylist') }}
        </button>
      </div>
    </div>

    <!-- Grid -->
    <div
      v-else
      class="page-body"
    >
      <div class="card-grid playlist-grid">
        <article
          v-for="playlist in filteredPlaylists"
          :key="playlist.id"
          class="playlist-card cover-card"
          :class="{ 'is-current': isCurrentPlaylist(playlist.id) }"
        >
          <div class="cover-card__art">
            <PlaylistCover
              :urls="playlist.previewCoverUrls"
              :thumbhashes="playlist.previewCoverThumbhashes"
              size="fill"
              :rounded="false"
            />
            <button
              v-if="playlist.trackCount > 0"
              type="button"
              class="playlist-card__play icon-btn icon-btn--primary icon-btn--round"
              :aria-label="`${t('playlist.playAll')} ${playlist.name}`"
              :disabled="startingPlaylistId === playlist.id"
              @click="playPlaylist(playlist, $event)"
            >
              <span
                :class="startingPlaylistId === playlist.id ? 'i-jannchie-loading-spinner' : 'i-jannchie-fill-play'"
                aria-hidden="true"
              />
            </button>
            <button
              v-if="!isGuest"
              type="button"
              class="playlist-card__delete icon-btn icon-btn--sm"
              :aria-label="t('playlist.deletePlaylist')"
              :title="t('playlist.deletePlaylist')"
              @click="handleDelete(playlist, $event)"
            >
              <span
                class="i-jannchie-trash"
                aria-hidden="true"
              />
            </button>
          </div>
          <div class="playlist-card__body">
            <h2 class="cover-card__title">
              <button
                type="button"
                class="playlist-card__main"
                @click="openPlaylist(playlist.id)"
              >
                {{ playlist.name }}
              </button>
            </h2>
            <p
              v-if="playlist.description"
              class="cover-card__sub"
            >
              {{ playlist.description }}
            </p>
            <p class="playlist-card__meta cover-card__sub">
              <SoundWave
                v-if="isCurrentPlaylist(playlist.id)"
                :playing="isPlaying"
              />
              <span>{{ t('playlist.trackCount', { n: playlist.trackCount }) }}</span>
              <template v-if="playlist.trackCount > 0">
                <span aria-hidden="true">·</span>
                <span>{{ formatDuration(playlist.totalDurationSeconds) }}</span>
              </template>
            </p>
          </div>
        </article>
      </div>
    </div>

    <!-- New playlist -->
    <Teleport to="body">
      <Transition name="overlay">
        <div
          v-if="showCreate"
          class="overlay-backdrop"
          @mousedown.self="closeCreate"
          @keydown="handleCreateKeydown"
        >
          <div
            ref="createPanel"
            class="dialog create-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="create-playlist-title"
            tabindex="-1"
          >
            <header class="dialog__header">
              <h2
                id="create-playlist-title"
                class="dialog__title"
              >
                {{ t('playlist.newPlaylist') }}
              </h2>
              <button
                type="button"
                class="icon-btn icon-btn--sm"
                :aria-label="t('common.actions.close')"
                :disabled="isCreating"
                @click="closeCreate"
              >
                <span
                  class="i-jannchie-x"
                  aria-hidden="true"
                />
              </button>
            </header>
            <div class="dialog__body create-dialog__fields">
              <input
                ref="nameInput"
                v-model="name"
                class="input input--lg"
                type="text"
                maxlength="120"
                :disabled="isCreating"
                :placeholder="t('metadata.fields.title')"
                :aria-label="t('metadata.fields.title')"
                :aria-invalid="formError ? 'true' : undefined"
                @keydown.enter.prevent="handleCreate"
              >
              <textarea
                v-model="description"
                class="input"
                rows="3"
                maxlength="2000"
                :disabled="isCreating"
                :placeholder="t('playlist.descriptionPlaceholder')"
                :aria-label="t('playlist.descriptionPlaceholder')"
              />
              <p
                v-if="formError"
                class="field__hint field__hint--danger"
                role="alert"
              >
                {{ formError }}
              </p>
            </div>
            <footer class="dialog__footer">
              <button
                type="button"
                class="btn btn--ghost"
                :disabled="isCreating"
                @click="closeCreate"
              >
                {{ t('common.actions.cancel') }}
              </button>
              <button
                type="button"
                class="btn btn--primary"
                :disabled="isCreating"
                @click="handleCreate"
              >
                <span
                  v-if="isCreating"
                  class="i-jannchie-loading-spinner"
                  aria-hidden="true"
                />
                {{ t('common.actions.save') }}
              </button>
            </footer>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped src="./list-toolbar.css" />

<style scoped>
/* On a phone the create button is just its plus, so it stays beside the title. */
@media (max-width: 479px) {
  .playlists__create-text {
    display: none;
  }
}

/* An empty or failed list: the message sits in the middle of the page. */
.playlists__state {
  display: grid;
  place-items: center;
}

/* ---- Grid: the shared .card-grid with columns sized for playlists ---- */
.playlist-grid {
  grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr));
  row-gap: 0.5rem;
}

@media (min-width: 768px) {
  .playlist-grid {
    grid-template-columns: repeat(auto-fill, minmax(10.5rem, 1fr));
  }
}

/* ---- Card: the shared .cover-card plus play and delete on the cover ---- */
.playlist-card {
  position: relative;
}

.playlist-card__body {
  min-width: 0;
}

/* The title button stretches over the whole card so the card opens on click;
   play and delete sit above it. */
.playlist-card__main {
  display: block;
  width: 100%;
  padding: 0;
  overflow: hidden;
  border: none;
  background: none;
  font: inherit;
  letter-spacing: inherit;
  color: inherit;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.playlist-card__main::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
}

/* The ring goes around the card, which is what the button covers. */
.playlist-card__main:focus-visible {
  outline: none;
}

.playlist-card:has(.playlist-card__main:focus-visible) {
  background: var(--surface-2);
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}

.playlist-card__meta {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  font-variant-numeric: tabular-nums;
}

.playlist-card__play,
.playlist-card__delete {
  position: absolute;
  z-index: 1;
}

.playlist-card__play {
  right: 0.5rem;
  bottom: 0.5rem;
  width: 2.25rem;
  height: 2.25rem;
}

/* Opaque enough to hold on any artwork. */
.playlist-card__delete {
  top: 0.5rem;
  right: 0.5rem;
  background: color-mix(in srgb, var(--pop) 92%, transparent);
  color: var(--text);
}

.playlist-card__delete:hover,
.playlist-card__delete:focus-visible {
  background: var(--pop);
  color: var(--danger);
}

/* With a pointer, cover actions appear on hover/focus; touch keeps play visible. */
@media (hover: hover) {
  .playlist-card__play,
  .playlist-card__delete {
    opacity: 0;
    transition:
      opacity var(--duration-fast) var(--ease),
      background-color var(--duration-fast) var(--ease),
      color var(--duration-fast) var(--ease);
  }

  .playlist-card:hover .playlist-card__play,
  .playlist-card:focus-within .playlist-card__play,
  .playlist-card:hover .playlist-card__delete,
  .playlist-card:focus-within .playlist-card__delete {
    opacity: 1;
  }
}

/* Always on screen there, so play goes quiet: a light key on every cover
   would outweigh the artwork. Deleting stays on the playlist's own page. */
@media (hover: none) {
  .playlist-card__play {
    background: color-mix(in srgb, var(--pop) 92%, transparent);
    color: var(--text);
  }

  .playlist-card__delete {
    display: none;
  }
}

/* ---- Skeleton ---- */
.playlist-card--skeleton {
  pointer-events: none;
}

.playlist-card__skel-cover {
  aspect-ratio: 1;
  border-radius: var(--radius-md);
}

.playlist-card__skel-line {
  height: 0.625rem;
  border-radius: 3px;
}

.playlist-card__skel-line--title {
  width: 70%;
  margin-top: 0.25rem;
}

.playlist-card__skel-line--meta {
  width: 40%;
  margin-top: 0.5rem;
}

/* ---- New playlist dialog ---- */
.create-dialog {
  width: min(100%, 24rem);
}

.create-dialog__fields {
  display: grid;
  gap: 0.5rem;
}
</style>
