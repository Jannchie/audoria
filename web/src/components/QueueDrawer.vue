<script setup lang="ts">
import type { Music } from '../api/types.gen'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDialogFocus } from '../composables/useDialogFocus'
import { resolveApiUrl, useMusicQuery } from '../composables/useMusic'
import { usePlayerState } from '../composables/usePlayerState'
import { useQueuePanel } from '../composables/useQueuePanel'
import { formatTrackDuration } from '../utils/audio'
import LazyCoverImage from './LazyCoverImage.vue'
import SoundWave from './SoundWave.vue'

const { t } = useI18n()
const { close, isOpen } = useQueuePanel()
const { data: tracks } = useMusicQuery()
const {
  clearQueue,
  currentTrackId,
  isPlaying,
  moveInQueue,
  playbackContext,
  removeFromQueueAt,
  selectTrack,
  setPlaying,
  upNextQueue,
} = usePlayerState()

const drawerRef = ref<HTMLElement | null>(null)
// Non-modal: playback shortcuts keep working while the queue is open.
useDialogFocus(isOpen, drawerRef, { trap: false, initialFocus: () => drawerRef.value })

const dragIndex = ref<number | null>(null)
const dragOverIndex = ref<number | null>(null)

const trackMap = computed(() => {
  const map = new Map<string, Music>()
  for (const track of tracks.value ?? []) {
    map.set(track.id, track)
  }
  return map
})

const currentTrack = computed(() => {
  if (!currentTrackId.value) {
    return null
  }
  return trackMap.value.get(currentTrackId.value) ?? null
})

const upNextTracks = computed(() => {
  return upNextQueue.value
    .map((id, index) => ({ id, index, track: trackMap.value.get(id) ?? null }))
})

const contextRemainingTracks = computed<Music[]>(() => {
  const context = playbackContext.value
  if (!context) {
    return []
  }
  const ids = context.trackIds
  const start = currentTrackId.value ? ids.indexOf(currentTrackId.value) : -1
  const slice = start === -1 && currentTrackId.value
    ? []
    : ids.slice(start === -1 ? 0 : start + 1)
  const result: Music[] = []
  for (const id of slice) {
    const track = trackMap.value.get(id)
    if (track) {
      result.push(track)
    }
  }
  return result
})

const contextLabel = computed(() => {
  const context = playbackContext.value
  if (!context) {
    return t('player.queue.title')
  }
  if (context.type === 'playlist') {
    return t('player.queue.nextFromPlaylist')
  }
  return t('player.queue.nextFromLibrary')
})

function coverUrl(track: Music | null): string {
  if (!track) {
    return ''
  }
  const url = track.coverThumbUrl ?? track.coverUrl
  return url ? resolveApiUrl(url) : ''
}

function playContextTrack(trackId: string): void {
  if (currentTrackId.value === trackId) {
    setPlaying(!isPlaying.value)
    return
  }
  selectTrack(trackId)
  setPlaying(true)
}

function playUpNextAt(index: number): void {
  const queue = upNextQueue.value
  if (index < 0 || index >= queue.length) {
    return
  }
  const trackId = queue[index]
  // Remove the items preceding this one (including itself — will be consumed).
  for (let i = 0; i < index; i++) {
    removeFromQueueAt(0)
  }
  selectTrack(trackId, { consumeUpNext: true })
  setPlaying(true)
}

function handleDragStart(index: number, event: DragEvent): void {
  if (!event.dataTransfer) {
    return
  }
  dragIndex.value = index
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', String(index))
}

function handleDragOver(index: number, event: DragEvent): void {
  if (dragIndex.value === null) {
    return
  }
  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'move'
  }
  dragOverIndex.value = index
}

function handleDrop(index: number, event: DragEvent): void {
  event.preventDefault()
  const from = dragIndex.value
  if (from === null || from === index) {
    dragIndex.value = null
    dragOverIndex.value = null
    return
  }
  moveInQueue(from, index)
  dragIndex.value = null
  dragOverIndex.value = null
}

function handleDragEnd(): void {
  dragIndex.value = null
  dragOverIndex.value = null
}

watch(isOpen, (open) => {
  if (!open) {
    dragIndex.value = null
    dragOverIndex.value = null
  }
})
</script>

<template>
  <Teleport to="body">
    <Transition name="queue-drawer-fade">
      <div
        v-if="isOpen"
        class="queue-backdrop"
        @click.self="close"
      >
        <aside
          ref="drawerRef"
          class="queue-drawer"
          role="dialog"
          :aria-label="t('player.queue.label')"
          tabindex="-1"
          @click.stop
        >
          <header class="queue-header">
            <h2 class="queue-title">
              {{ t('player.queue.title') }}
            </h2>
            <button
              type="button"
              class="icon-btn icon-btn--sm"
              :aria-label="t('common.actions.close')"
              @click="close"
            >
              <span
                class="i-jannchie-x"
                aria-hidden="true"
              />
            </button>
          </header>

          <div class="queue-body">
            <!-- Now playing -->
            <section class="queue-section">
              <h3 class="group-label queue-section-title">
                {{ t('player.queue.nowPlaying') }}
              </h3>
              <div
                v-if="currentTrack"
                class="queue-row queue-row--active"
              >
                <div class="queue-cover">
                  <LazyCoverImage
                    v-if="coverUrl(currentTrack)"
                    :src="coverUrl(currentTrack)"
                    :alt="currentTrack.title ?? currentTrack.filename"
                    :thumbhash="currentTrack.coverThumbhash"
                  />
                  <span
                    v-else
                    class="queue-cover-placeholder i-jannchie-music"
                    aria-hidden="true"
                  />
                </div>
                <div class="queue-meta">
                  <p class="queue-track-title queue-track-title--active">
                    {{ currentTrack.title || currentTrack.filename }}
                  </p>
                  <p class="queue-track-sub">
                    {{ currentTrack.artists || '—' }}
                  </p>
                </div>
                <SoundWave :playing="isPlaying" />
              </div>
              <p
                v-else
                class="queue-empty"
              >
                {{ t('player.queue.nothingPlaying') }}
              </p>
            </section>

            <!-- Up next (user-queued) -->
            <section
              v-if="upNextTracks.length > 0"
              class="queue-section"
            >
              <div class="queue-section-head">
                <h3 class="group-label queue-section-title">
                  {{ t('player.queue.upNext') }}
                </h3>
                <button
                  type="button"
                  class="text-link queue-section-action"
                  @click="clearQueue"
                >
                  {{ t('player.queue.clear') }}
                </button>
              </div>
              <ul class="queue-list">
                <li
                  v-for="item in upNextTracks"
                  :key="`up-${item.index}-${item.id}`"
                  class="queue-row queue-row--draggable"
                  :class="{
                    'queue-row--dragging': dragIndex === item.index,
                    'queue-row--drag-over': dragOverIndex === item.index && dragIndex !== item.index,
                  }"
                  draggable="true"
                  @dragstart="handleDragStart(item.index, $event)"
                  @dragover="handleDragOver(item.index, $event)"
                  @drop="handleDrop(item.index, $event)"
                  @dragend="handleDragEnd"
                >
                  <span
                    class="queue-drag-handle i-jannchie-grip-vertical"
                    aria-hidden="true"
                  />
                  <button
                    type="button"
                    class="queue-play-trigger"
                    @click="playUpNextAt(item.index)"
                  >
                    <div class="queue-cover">
                      <LazyCoverImage
                        v-if="coverUrl(item.track)"
                        :src="coverUrl(item.track)"
                        :alt="item.track?.title ?? item.track?.filename ?? ''"
                        :thumbhash="item.track?.coverThumbhash"
                      />
                      <span
                        v-else
                        class="queue-cover-placeholder i-jannchie-music"
                        aria-hidden="true"
                      />
                    </div>
                    <div class="queue-meta">
                      <p class="queue-track-title">
                        {{ item.track ? (item.track.title || item.track.filename) : t('player.queue.unknownTrack') }}
                      </p>
                      <p class="queue-track-sub">
                        {{ item.track?.artists || '—' }}
                      </p>
                    </div>
                  </button>
                  <button
                    type="button"
                    class="icon-btn icon-btn--sm queue-remove"
                    :aria-label="t('common.actions.removeFromQueue')"
                    @click="removeFromQueueAt(item.index)"
                  >
                    <span
                      class="i-jannchie-x"
                      aria-hidden="true"
                    />
                  </button>
                </li>
              </ul>
            </section>

            <!-- Remaining context -->
            <section
              v-if="contextRemainingTracks.length > 0"
              class="queue-section"
            >
              <h3 class="group-label queue-section-title">
                {{ contextLabel }}
              </h3>
              <ul class="queue-list">
                <li
                  v-for="track in contextRemainingTracks"
                  :key="`ctx-${track.id}`"
                  class="queue-row"
                >
                  <button
                    type="button"
                    class="queue-play-trigger"
                    @click="playContextTrack(track.id)"
                  >
                    <div class="queue-cover">
                      <LazyCoverImage
                        v-if="coverUrl(track)"
                        :src="coverUrl(track)"
                        :alt="track.title ?? track.filename"
                        :thumbhash="track.coverThumbhash"
                      />
                      <span
                        v-else
                        class="queue-cover-placeholder i-jannchie-music"
                        aria-hidden="true"
                      />
                    </div>
                    <div class="queue-meta">
                      <p class="queue-track-title">
                        {{ track.title || track.filename }}
                      </p>
                      <p class="queue-track-sub">
                        {{ track.artists || '—' }}
                      </p>
                    </div>
                    <span
                      v-if="track.durationSeconds"
                      class="queue-duration time-code"
                    >{{ formatTrackDuration(track.durationSeconds) }}</span>
                  </button>
                </li>
              </ul>
            </section>

            <p
              v-if="!currentTrack && upNextTracks.length === 0 && contextRemainingTracks.length === 0"
              class="queue-empty"
            >
              {{ t('player.queue.empty') }}
            </p>
          </div>
        </aside>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.queue-backdrop {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  justify-content: flex-end;
  background: var(--scrim);
}

/* Phone: a sheet over the whole screen. */
.queue-drawer {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  background: var(--pop);
  outline: none;
}

/* Desktop: a floating panel at the right edge, clear of the player bar. The
   rest of the window stays usable while it is open. */
@media (--wide) {
  .queue-backdrop {
    padding: 0.5rem 0.5rem calc(var(--player-h) + 0.5rem);
    background: transparent;
    pointer-events: none;
  }

  .queue-drawer {
    width: 22.5rem;
    pointer-events: auto;
    border: 1px solid var(--line-2);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-pop);
  }
}

.queue-header {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: calc(env(safe-area-inset-top, 0px) + 0.75rem) 0.75rem 0.5rem 1rem;
}

@media (--wide) {
  .queue-header {
    padding-top: 0.75rem;
  }
}

.queue-title {
  margin: 0;
  font-size: 0.9375rem;
  font-weight: 500;
  color: var(--text);
}

.queue-body {
  flex: 1;
  overflow-y: auto;
  padding: 0 0.5rem calc(env(safe-area-inset-bottom, 0px) + 1rem);
}

.queue-section + .queue-section {
  margin-top: 1rem;
}

.queue-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding-right: 0.5rem;
}

.queue-section-title {
  padding: 0.375rem 0.5rem;
}

.queue-section-action {
  font-size: 0.75rem;
}

.queue-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.queue-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 3rem;
  padding: 0.25rem 0.5rem;
  border-radius: var(--radius-md);
  transition: background-color var(--duration-fast) var(--ease);
}

/* The drawer keeps the page's ladder (see the roles in style.css), whose
   hover step is all but lost on --pop: a row under the pointer takes the
   top step. */
.queue-row:hover {
  background: var(--fill-active);
}

.queue-row--active,
.queue-row--active:hover {
  gap: 0.75rem;
  background: transparent;
}

.queue-row--dragging {
  opacity: 0.4;
}

/* Where the dragged row will land. */
.queue-row--drag-over {
  box-shadow: inset 0 2px 0 0 var(--accent);
}

.queue-drag-handle {
  flex-shrink: 0;
  margin-left: -0.25rem;
  font-size: 1rem;
  color: var(--text-disabled);
  cursor: grab;
}

.queue-row:hover .queue-drag-handle {
  color: var(--text-3);
}

.queue-drag-handle:active {
  cursor: grabbing;
}

.queue-play-trigger {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  flex: 1;
  min-width: 0;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.queue-play-trigger:focus-visible {
  outline-offset: 4px;
}

.queue-cover {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 2.5rem;
  height: 2.5rem;
  border-radius: var(--radius-sm);
  /* A box on top of a fill (the drawer's --pop): the step the roles keep for
     that, where the page's placeholder would sink in. */
  background: var(--fill-active);
  overflow: hidden;
}

.queue-cover-placeholder {
  font-size: 1rem;
  color: var(--text-3);
}

.queue-meta {
  flex: 1;
  min-width: 0;
}

.queue-track-title {
  margin: 0;
  font-size: 0.875rem;
  font-weight: 500;
  line-height: 1.4;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.queue-track-title--active {
  font-weight: 500;
  color: color-mix(in oklab, var(--track-c) 55%, var(--text));
}

.queue-track-sub {
  margin: 0;
  font-size: 0.8125rem;
  line-height: 1.4;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.queue-duration {
  flex-shrink: 0;
  font-size: 0.8125rem;
  color: var(--text-3);
}

.queue-remove {
  opacity: 0;
}

.queue-row:hover .queue-remove,
.queue-row:focus-within .queue-remove {
  opacity: 1;
}

/* Touch devices have no hover — keep the action reachable. */
@media (hover: none) {
  .queue-remove {
    opacity: 1;
  }
}

.queue-empty {
  margin: 0;
  padding: 0.5rem;
  font-size: 0.8125rem;
  color: var(--text-3);
}

.queue-drawer-fade-enter-active,
.queue-drawer-fade-leave-active {
  transition: opacity var(--duration-base) var(--ease);
}

.queue-drawer-fade-enter-active .queue-drawer,
.queue-drawer-fade-leave-active .queue-drawer {
  transition: transform var(--duration-base) var(--ease);
}

.queue-drawer-fade-enter-from,
.queue-drawer-fade-leave-to {
  opacity: 0;
}

.queue-drawer-fade-enter-from .queue-drawer,
.queue-drawer-fade-leave-to .queue-drawer {
  transform: translateX(1rem);
}
</style>
