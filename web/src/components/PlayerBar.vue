<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { findLyricLineAtTime, useLyrics, useLyricsDoc } from '../composables/useLyrics'
import { buildDownloadUrl, resolveApiUrl, useMusicQuery } from '../composables/useMusic'
import { usePlayerState } from '../composables/usePlayerState'
import { usePlayTracker } from '../composables/usePlayTracker'
import { useQueuePanel } from '../composables/useQueuePanel'
import { syncTrackLight } from '../composables/useTrackLight'
import { formatPlaybackTime } from '../utils/audio'
import { getSourceDisplay } from '../utils/source'
import IconButton from './IconButton.vue'
import LazyCoverImage from './LazyCoverImage.vue'
import WaveformProgress from './WaveformProgress.vue'

const router = useRouter()
const { t } = useI18n()
const audioRef = ref<HTMLAudioElement | null>(null)
const volumeSlider = ref<HTMLInputElement | null>(null)
const isVolumeDragging = ref(false)
// The position under the pointer while the seek bar is dragged.
const scrubTime = ref<number | null>(null)
const volumePreview = ref<number | null>(null)
const pendingResumeTime = ref<number | null>(null)
const { data: tracks, isPending: isTracksPending } = useMusicQuery()
const {
  currentTrackId,
  isPlaying,
  playMode,
  currentTime,
  duration,
  volume,
  muted,
  selectTrack,
  setPlaying,
  cyclePlayMode,
  updateProgress,
  setVolume,
  toggleMute,
  getAutoAdvanceTrackId,
  getNextTrackId,
  getPreviousTrackId,
  playbackContext,
  pruneQueue,
  getResumeTime,
  syncTrackContext,
  upNextQueue,
  seekTarget,
  finalizeSeek,
} = usePlayerState()
const { toggle: toggleQueuePanel, isOpen: isQueueOpen } = useQueuePanel()

const currentTrack = computed(() => {
  const items = tracks.value ?? []
  if (items.length === 0) {
    return null
  }
  if (currentTrackId.value) {
    return items.find(item => item.id === currentTrackId.value) ?? null
  }
  const contextTrackIds = playbackContext.value?.trackIds ?? []
  for (const trackId of contextTrackIds) {
    const track = items.find(item => item.id === trackId)
    if (track) {
      return track
    }
  }
  return items[0]
})

const resolvedCurrentTrackId = computed(() => currentTrack.value?.id ?? null)

usePlayTracker(audioRef, () => resolvedCurrentTrackId.value)

const audioSrc = computed(() => {
  if (!currentTrack.value) {
    return ''
  }
  return buildDownloadUrl(currentTrack.value.id)
})

const currentTrackCoverUrl = computed(() => {
  const coverUrl = currentTrack.value?.coverThumbUrl ?? currentTrack.value?.coverUrl
  if (!coverUrl) {
    return ''
  }
  return resolveApiUrl(coverUrl)
})
// The one place that knows the current track, so it feeds the shared track colour.
syncTrackLight(currentTrackCoverUrl, () => currentTrack.value?.coverThumbhash)
const lyricsDoc = useLyricsDoc(() => currentTrack.value)
const { parsed } = useLyrics(() => lyricsDoc.value)

const playModeIcon = computed(() => {
  if (playMode.value === 'sequence') {
    return 'i-jannchie-sequence'
  }
  if (playMode.value === 'repeat-all') {
    return 'i-jannchie-repeat'
  }
  if (playMode.value === 'repeat-one') {
    return 'i-jannchie-repeat-one'
  }
  return 'i-jannchie-shuffle'
})

const playModeLabel = computed(() => {
  let mode: string
  switch (playMode.value) {
    case 'sequence': {
      mode = t('player.playModes.sequence')

      break
    }
    case 'repeat-all': {
      mode = t('player.playModes.repeatAll')

      break
    }
    case 'repeat-one': {
      mode = t('player.playModes.repeatOne')

      break
    }
    default: {
      mode = t('player.playModes.shuffle')
    }
  }
  return t('player.playModeLabel', { mode })
})

const volumeIcon = computed(() => {
  if (muted.value || volume.value === 0) {
    return 'i-jannchie-volume-mute'
  }
  if (volume.value < 0.5) {
    return 'i-jannchie-volume-low'
  }
  return 'i-jannchie-volume'
})

const displayedCurrentTime = computed(() => scrubTime.value ?? currentTime.value)

function lyricAt(seconds: number): string | null {
  return findLyricLineAtTime(parsed.value, seconds)?.text || null
}

const displayedVolume = computed(() => {
  if (volumePreview.value !== null) {
    return volumePreview.value
  }
  return muted.value ? 0 : volume.value
})
const actualAudioVolume = computed(() => muted.value ? 0 : volume.value)
const volumeSliderStyle = computed(() => {
  const percent = Math.round(displayedVolume.value * 100)
  return {
    background: `linear-gradient(to right, var(--volume-fill) 0%, var(--volume-fill) ${percent}%, var(--surface-4) ${percent}%, var(--surface-4) 100%)`,
  }
})

// Switching tracks rapidly causes audio.play() to reject with an AbortError
// while the previous load is still in flight. That's expected — handleLoaded
// will retry once the new src is ready. Only real failures (autoplay blocked,
// codec not supported, etc.) should flip isPlaying back to false.
function handlePlayRejection(error: unknown): void {
  const name = error && typeof error === 'object' && 'name' in error
    ? (error as { name?: string }).name
    : null
  if (name === 'AbortError') {
    return
  }
  setPlaying(false)
}

function handleTimeUpdate(): void {
  const audio = audioRef.value
  if (!audio) {
    return
  }
  // Level 1: skip timeupdate during pending seek (race-condition guard)
  if (seekTarget.value !== null) {
    return
  }
  if (pendingResumeTime.value !== null && audio.currentTime < Math.max(0, pendingResumeTime.value - 0.5)) {
    return
  }
  pendingResumeTime.value = null
  updateProgress(audio.currentTime, audio.duration || duration.value)
}

function handleSeeked(): void {
  const audio = audioRef.value
  if (!audio) {
    return
  }
  // Seek completed: clear guard + record iOS imprecision delta
  finalizeSeek(audio.currentTime)
}

function handleLoaded(): void {
  const audio = audioRef.value
  if (!audio) {
    return
  }
  const resumeTime = getResumeTime(audio.duration || 0, pendingResumeTime.value ?? currentTime.value)
  if (resumeTime > 0) {
    audio.currentTime = resumeTime
    updateProgress(resumeTime, audio.duration || 0)
    pendingResumeTime.value = null
    if (isPlaying.value) {
      audio.play().catch(handlePlayRejection)
    }
    return
  }
  pendingResumeTime.value = null
  updateProgress(audio.currentTime, audio.duration || 0)
  if (isPlaying.value) {
    audio.play().catch(handlePlayRejection)
  }
}

function handleNext(): void {
  const nextId = getNextTrackId(tracks.value ?? [])
  if (nextId) {
    const isUpNext = upNextQueue.value[0] === nextId
    selectTrack(nextId, { contextTracks: tracks.value ?? [], consumeUpNext: isUpNext })
    setPlaying(true)
  }
}

function handlePrev(): void {
  const prevId = getPreviousTrackId(tracks.value ?? [])
  if (prevId) {
    selectTrack(prevId, { contextTracks: tracks.value ?? [], history: 'skip' })
    setPlaying(true)
  }
}

function togglePlayPause(): void {
  const audio = audioRef.value
  if (!audio) {
    return
  }
  if (audio.paused) {
    if (!currentTrackId.value && resolvedCurrentTrackId.value) {
      selectTrack(resolvedCurrentTrackId.value, { contextTracks: tracks.value ?? [] })
    }
    audio.play().then(() => setPlaying(true)).catch(handlePlayRejection)
  }
  else {
    audio.pause()
    setPlaying(false)
  }
}

function handleSeek(seconds: number): void {
  const audio = audioRef.value
  if (!audio) {
    return
  }
  const total = audio.duration || duration.value || 0
  if (!total) {
    return
  }
  const next = Math.min(total, Math.max(0, seconds))
  audio.currentTime = next
  updateProgress(next, total)
}

function handleEnded(): void {
  const nextId = getAutoAdvanceTrackId(tracks.value ?? [])
  const audio = audioRef.value
  if (!nextId) {
    setPlaying(false)
    return
  }
  if (nextId === resolvedCurrentTrackId.value && audio) {
    audio.currentTime = 0
    audio.play().catch(handlePlayRejection)
    return
  }
  const isUpNext = upNextQueue.value[0] === nextId
  selectTrack(nextId, { contextTracks: tracks.value ?? [], consumeUpNext: isUpNext })
  setPlaying(true)
}

function goToPlayer(): void {
  router.push('/player')
}

// The bar stays put on the player page (from 768px), so its expand key
// doubles as the way back instead of jumping to a second set of controls.
const route = useRoute()
const isOnPlayerPage = computed(() => route.path === '/player')

function togglePlayerPage(): void {
  if (isOnPlayerPage.value) {
    // Opened straight from a link there is nothing to go back to.
    if (globalThis.history.state?.back) {
      router.back()
    }
    else {
      router.push('/')
    }
    return
  }
  goToPlayer()
}

function handleVolumeInput(event: Event): void {
  const slider = event.target as HTMLInputElement
  const nextVolume = Number(slider.value) / 100
  if (isVolumeDragging.value) {
    volumePreview.value = nextVolume
    return
  }
  setVolume(nextVolume)
}

function handleVolumePointerDown(): void {
  isVolumeDragging.value = true
}

function handleVolumeCommit(event?: Event): void {
  const slider = event?.target instanceof HTMLInputElement
    ? event.target
    : volumeSlider.value
  if (!slider) {
    return
  }
  setVolume(Number(slider.value) / 100)
  volumePreview.value = null
  isVolumeDragging.value = false
}

// Sync volume to audio element
watch(actualAudioVolume, (v) => {
  const audio = audioRef.value
  if (audio) {
    audio.volume = v
  }
}, { immediate: true })

watch(audioSrc, (src) => {
  const audio = audioRef.value
  if (!audio) {
    return
  }
  pendingResumeTime.value = src ? currentTime.value : null
  audio.autoplay = isPlaying.value
  audio.src = src
  audio.load()
  if (!src) {
    audio.pause()
    setPlaying(false)
  }
})

watch(isPlaying, (playing) => {
  const audio = audioRef.value
  if (!audio) {
    return
  }
  audio.autoplay = playing
  if (playing) {
    audio.play().catch(handlePlayRejection)
  }
  else {
    audio.pause()
  }
})

// Level 1: consume seekTarget — PlayerPage requests, PlayerBar executes
watch(seekTarget, (target) => {
  if (target === null) {
    return
  }
  const audio = audioRef.value
  if (!audio) {
    return
  }
  audio.currentTime = target
  // seekTarget stays non-null, blocking stale timeupdate events,
  // until the seek completes and @seeked calls finalizeSeek()
})

watch([tracks, isTracksPending], ([items, pending]) => {
  if (pending) {
    return
  }
  syncTrackContext(items ?? [])
  pruneQueue(new Set((items ?? []).map(item => item.id)))
}, { immediate: true })
</script>

<template>
  <!-- One bar, two shapes: across the window on a desktop, a card over the
       tabs on a phone. -->
  <footer class="playerbar">
    <button
      type="button"
      class="playerbar-track"
      :aria-label="currentTrack ? t('player.openPlayerTrack', { title: currentTrack.title ?? currentTrack.filename }) : t('player.openPlayer')"
      @click="goToPlayer"
    >
      <span class="playerbar-cover">
        <LazyCoverImage
          v-if="currentTrackCoverUrl"
          :alt="currentTrack?.filename ?? t('player.trackCover')"
          :src="currentTrackCoverUrl"
          :thumbhash="currentTrack?.coverThumbhash"
          width="48"
          height="48"
          loading="eager"
        />
        <span
          v-else
          class="i-jannchie-music"
          aria-hidden="true"
        />
      </span>
      <span class="playerbar-meta">
        <span class="playerbar-title">
          {{ currentTrack?.title || currentTrack?.filename || t('player.noTrackSelected') }}
        </span>
        <span class="playerbar-sub">
          <span
            v-if="currentTrack?.source"
            class="playerbar-source"
            :class="getSourceDisplay(currentTrack.source).icon"
            :title="getSourceDisplay(currentTrack.source).label"
            aria-hidden="true"
          />
          <span
            v-if="currentTrack?.artists"
            class="playerbar-artist"
          >{{ currentTrack.artists }}</span>
        </span>
      </span>
    </button>

    <div class="playerbar-transport">
      <IconButton
        class="playerbar-wide"
        :aria-label="t('common.actions.previousTrack')"
        :title="`${t('common.actions.previousTrack')} (P)`"
        aria-keyshortcuts="P"
        icon="i-jannchie-fill-skip-back"
        @click="handlePrev"
      />
      <IconButton
        class="playerbar-play"
        :disabled="!audioSrc"
        :aria-label="isPlaying ? t('common.actions.pause') : t('common.actions.play')"
        :title="`${isPlaying ? t('common.actions.pause') : t('common.actions.play')} (${t('shortcuts.space')})`"
        aria-keyshortcuts="Space K"
        :icon="isPlaying ? 'i-jannchie-fill-pause' : 'i-jannchie-fill-play'"
        tone="primary"
        round
        @click="togglePlayPause"
      />
      <IconButton
        :aria-label="t('common.actions.nextTrack')"
        :title="`${t('common.actions.nextTrack')} (N)`"
        aria-keyshortcuts="N"
        icon="i-jannchie-fill-skip-forward"
        @click="handleNext"
      />
    </div>

    <div class="playerbar-seek">
      <span class="playerbar-time playerbar-wide">{{ formatPlaybackTime(displayedCurrentTime) }}</span>
      <WaveformProgress
        class="playerbar-wave"
        :track-id="resolvedCurrentTrackId"
        :current-time="currentTime"
        :duration="duration"
        :lyric-at="lyricAt"
        :load="isPlaying"
        @seek="handleSeek"
        @scrub="scrubTime = $event"
      />
      <span class="playerbar-time playerbar-time--total playerbar-wide">{{ formatPlaybackTime(duration) }}</span>
    </div>

    <div class="playerbar-side playerbar-wide">
      <IconButton
        class="playerbar-wide"
        :active="playMode !== 'sequence'"
        :aria-label="playModeLabel"
        :title="playModeLabel"
        :icon="playModeIcon"
        @click="cyclePlayMode"
      />
      <IconButton
        class="playerbar-wide"
        :active="isQueueOpen"
        :aria-label="t('player.toggleQueue')"
        :aria-expanded="isQueueOpen"
        :title="`${t('player.toggleQueue')} (Q)`"
        aria-keyshortcuts="Q"
        icon="i-jannchie-list-music"
        @click="toggleQueuePanel"
      />
      <IconButton
        :aria-label="muted ? t('common.actions.unmute') : t('common.actions.mute')"
        :aria-pressed="muted"
        :title="`${muted ? t('common.actions.unmute') : t('common.actions.mute')} (M)`"
        aria-keyshortcuts="M"
        :icon="volumeIcon"
        @click="toggleMute"
      />
      <input
        ref="volumeSlider"
        class="volume-slider"
        :aria-label="t('common.actions.volume')"
        max="100"
        min="0"
        step="1"
        type="range"
        :value="Math.round(displayedVolume * 100)"
        :style="volumeSliderStyle"
        @input="handleVolumeInput"
        @change="handleVolumeCommit"
        @pointerdown="handleVolumePointerDown"
        @pointerup="handleVolumeCommit"
      >
      <IconButton
        :aria-label="isOnPlayerPage ? t('common.actions.close') : t('player.openPlayer')"
        :title="isOnPlayerPage ? t('common.actions.close') : t('player.openPlayer')"
        :active="isOnPlayerPage"
        icon="i-jannchie-fullscreen"
        @click="togglePlayerPage"
      />
    </div>
  </footer>
  <audio
    ref="audioRef"
    class="hidden"
    :autoplay="isPlaying"
    preload="auto"
    :src="audioSrc"
    @ended="handleEnded"
    @loadedmetadata="handleLoaded"
    @timeupdate="handleTimeUpdate"
    @seeked="handleSeeked"
  />
</template>

<style scoped>
/* ── Phone: the top of one sheet with the tab bar (App.vue paints the sheet).
   Track and two keys; the waveform under them only shows progress — seeking
   is for the full player, so a thumb on its way to a key cannot jump the song. ── */
.playerbar {
  display: grid;
  grid-template:
    'track transport' auto
    'seek seek' auto / minmax(0, 1fr) auto;
  gap: 0.375rem 0.25rem;
  align-items: center;
  padding: 0.625rem 0.75rem 0.25rem;
}

@media (max-width: 767.98px) {
  .playerbar-seek {
    padding: 0 0.25rem;
    pointer-events: none;
  }
}

/* Shown from 768px on. */
.playerbar-wide {
  display: none;
}

/* ── Track ── */
.playerbar-track {
  grid-area: track;
  display: flex;
  align-items: center;
  gap: 0.625rem;
  min-width: 0;
  padding: 0;
  border: none;
  border-radius: var(--radius-md);
  background: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.playerbar-cover {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 2.5rem;
  height: 2.5rem;
  overflow: hidden;
  border-radius: var(--radius-sm);
  background: var(--surface-3);
  font-size: 1.125rem;
  color: var(--text-3);
}

.playerbar-meta {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.playerbar-title {
  overflow: hidden;
  font-size: 0.875rem;
  font-weight: 500;
  line-height: 1.4;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.playerbar-sub {
  display: flex;
  align-items: center;
  gap: 0.3125rem;
  min-height: 1.125rem;
  overflow: hidden;
  font-size: 0.8125rem;
  line-height: 1.4;
  color: var(--text-3);
  white-space: nowrap;
}

.playerbar-source {
  flex-shrink: 0;
  font-size: 0.8125rem;
}

.playerbar-artist {
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ── Transport ── */
.playerbar-transport {
  grid-area: transport;
  display: flex;
  align-items: center;
  gap: 0.125rem;
}

/* On the card the play key is as quiet as the one beside it. */
.playerbar-play {
  background: transparent;
  font-size: 1.25rem;
  color: var(--text);
}

.playerbar-play:hover,
.playerbar-play:active {
  background: var(--surface-4);
  color: var(--text);
}

.playerbar-play:disabled {
  background: transparent;
  color: var(--text-disabled);
}

/* ── Seek ── */
.playerbar-seek {
  grid-area: seek;
  display: flex;
  align-items: center;
  gap: 0.625rem;
  min-width: 0;
}

.playerbar-wave {
  --wave-h: 0.875rem;

  flex: 1;
}

.playerbar-time {
  flex: 0 0 2.5rem;
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  text-align: right;
}

.playerbar-time--total {
  text-align: left;
}

/* ── Desktop: one row across the window, under the sidebar and the page.
   Keys and waveform sit side by side rather than stacked, so a click aimed
   at a key never lands on the waveform and vice versa. ── */
@media (min-width: 768px) {
  .playerbar {
    grid-template: 'track transport seek side' auto / minmax(0, 15rem) auto minmax(0, 1fr) auto;
    gap: 1.5rem;
    min-height: var(--player-h);
    padding: 0 1rem;
  }

  .playerbar-wide {
    display: inline-flex;
  }

  .playerbar-time {
    display: block;
  }

  .playerbar-track {
    justify-self: start;
    max-width: 100%;
    gap: 0.75rem;
  }

  .playerbar-cover {
    width: 3rem;
    height: 3rem;
    border-radius: var(--radius-md);
    background: var(--surface-2);
  }

  .playerbar-track:hover .playerbar-title {
    color: var(--accent-hover);
  }

  .playerbar-transport {
    gap: 0.25rem;
  }

  /* On a tablet the rail and the keys leave little room: the track keeps its cover. */
  @media (max-width: 1023.98px) {
    .playerbar {
      grid-template-columns: auto auto minmax(0, 1fr) auto;
      gap: 1rem;
    }

    .playerbar-meta {
      display: none;
    }
  }

  /* The one filled key of the bar. */
  .playerbar-play,
  .playerbar-play:active {
    margin: 0 0.375rem;
    background: var(--accent);
    font-size: 1rem;
    color: var(--accent-contrast);
  }

  .playerbar-play:hover {
    background: var(--accent-hover);
    color: var(--accent-contrast);
  }

  .playerbar-play:disabled {
    background: var(--surface-3);
    color: var(--text-3);
  }

  .playerbar-seek {
    gap: 0.75rem;
  }

  .playerbar-wave {
    --wave-h: 1.75rem;
  }

  .playerbar-side {
    grid-area: side;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 0.25rem;
    min-width: 0;
  }
}

/* ── Volume ── */
.volume-slider {
  --volume-fill: var(--text-2);

  -webkit-appearance: none;
  appearance: none;
  display: none;
  width: 5.5rem;
  height: 4px;
  margin-right: 0.5rem;
  border-radius: var(--radius-full);
  outline: none;
  cursor: pointer;
}

@media (min-width: 1024px) {
  .volume-slider {
    display: block;
  }
}

.volume-slider:hover,
.volume-slider:focus-visible {
  --volume-fill: var(--text);
}

.volume-slider:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 6px;
}

/* The knob shows up when the slider is in use. */
.volume-slider::-webkit-slider-thumb {
  -webkit-appearance: none;
  appearance: none;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--text);
  opacity: 0;
  cursor: pointer;
}

.volume-slider:hover::-webkit-slider-thumb,
.volume-slider:focus-visible::-webkit-slider-thumb {
  opacity: 1;
}

.volume-slider::-moz-range-thumb {
  width: 12px;
  height: 12px;
  border: none;
  border-radius: 50%;
  background: var(--text);
  opacity: 0;
  cursor: pointer;
}

.volume-slider:hover::-moz-range-thumb,
.volume-slider:focus-visible::-moz-range-thumb {
  opacity: 1;
}

.volume-slider::-moz-range-track {
  height: 4px;
  background: transparent;
}
</style>
