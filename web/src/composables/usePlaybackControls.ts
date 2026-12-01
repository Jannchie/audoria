import type { PlayMode, TrackLike } from './usePlayerState'
import { computed, effectScope } from 'vue'
import { translate } from '../i18n'
import { useMusicQuery } from './useMusic'
import { usePlayerState } from './usePlayerState'

const repeatCycle: PlayMode[] = ['sequence', 'repeat-all', 'repeat-one']
let lastLinearMode: PlayMode = 'repeat-all'

const playModeDisplay: Record<PlayMode, { icon: string, messageKey: string }> = {
  'sequence': { icon: 'i-jannchie-sequence', messageKey: 'player.playModes.sequence' },
  'repeat-all': { icon: 'i-jannchie-repeat', messageKey: 'player.playModes.repeatAll' },
  'repeat-one': { icon: 'i-jannchie-repeat-one', messageKey: 'player.playModes.repeatOne' },
  'shuffle': { icon: 'i-jannchie-shuffle', messageKey: 'player.playModes.shuffle' },
}

export function getPlayModeIcon(mode: PlayMode): string {
  return playModeDisplay[mode].icon
}

/** "Play mode: Shuffle", in the current locale. */
export function getPlayModeLabel(mode: PlayMode): string {
  return translate('player.playModeLabel', { mode: translate(playModeDisplay[mode].messageKey) })
}

/**
 * What the owner of the `<audio>` element (PlayerBar) lends to the controls,
 * so play/pause can act on the element itself instead of going through the
 * stored `isPlaying`.
 */
export interface PlaybackOutput {
  /** Whether the element is paused right now, which `isPlaying` can disagree with. */
  isPaused: () => boolean
  /** Starts playback at once and reports the outcome through `setPlaying`. */
  play: () => void
  pause: () => void
}

let playbackOutput: PlaybackOutput | null = null

/** Registers the audio output; returns a function that withdraws it. */
export function attachPlaybackOutput(output: PlaybackOutput): () => void {
  playbackOutput = output
  return () => {
    if (playbackOutput === output) {
      playbackOutput = null
    }
  }
}

/**
 * The current track and the playback actions over a list of tracks. Split from
 * `usePlaybackControls` so it can run without the library query.
 */
export function createPlaybackControls<T extends TrackLike>(tracks: () => T[] | null | undefined) {
  const {
    currentTime,
    currentTrackId,
    duration,
    getNextTrackId,
    getPreviousTrackId,
    isPlaying,
    muted,
    playMode,
    playbackContext,
    requestSeek,
    selectTrack,
    setPlayMode,
    setPlaying,
    setVolume,
    toggleMute,
    upNextQueue,
    volume,
  } = usePlayerState()

  const allTracks = computed(() => tracks() ?? [])
  // Looked up on every track change and for each id of a context, so by id
  // rather than by walking the library.
  const tracksById = computed(() => new Map(allTracks.value.map(track => [track.id, track])))

  // With nothing selected yet, the first track of the current context (or of
  // the library) stands in: it is what the player shows and what "play" starts.
  // A selected track that is not in the library resolves to nothing.
  const currentTrack = computed<T | null>(() => {
    const items = allTracks.value
    if (items.length === 0) {
      return null
    }
    if (currentTrackId.value) {
      return tracksById.value.get(currentTrackId.value) ?? null
    }
    for (const trackId of playbackContext.value?.trackIds ?? []) {
      const track = tracksById.value.get(trackId)
      if (track) {
        return track
      }
    }
    return items[0]
  })

  const resolvedCurrentTrackId = computed(() => currentTrack.value?.id ?? null)

  function togglePlay(): boolean {
    const trackId = resolvedCurrentTrackId.value
    if (!trackId) {
      return false
    }
    const output = playbackOutput
    // The element is asked, not isPlaying: the system can pause it behind the
    // app's back (a call, headphones unplugged), and one press should resume.
    const isPaused = output ? output.isPaused() : !isPlaying.value
    if (!isPaused) {
      output?.pause()
      setPlaying(false)
      return true
    }
    if (!currentTrackId.value) {
      selectTrack(trackId, { contextTracks: allTracks.value })
    }
    if (output) {
      // Called here rather than left to the isPlaying watcher, so play() runs
      // inside the user's gesture and isPlaying turns true only once it does.
      output.play()
    }
    else {
      setPlaying(true)
    }
    return true
  }

  function next(): boolean {
    const nextId = getNextTrackId(allTracks.value)
    if (!nextId) {
      return false
    }
    const isUpNext = upNextQueue.value[0] === nextId
    selectTrack(nextId, { contextTracks: allTracks.value, consumeUpNext: isUpNext })
    setPlaying(true)
    return true
  }

  function previous(): boolean {
    const prevId = getPreviousTrackId(allTracks.value)
    if (!prevId) {
      return false
    }
    selectTrack(prevId, { contextTracks: allTracks.value, history: 'skip' })
    setPlaying(true)
    return true
  }

  function seekTo(seconds: number): boolean {
    const total = duration.value
    if (!total) {
      return false
    }
    requestSeek(Math.min(Math.max(0, seconds), Math.max(0, total - 0.25)))
    return true
  }

  function seekBy(deltaSeconds: number): boolean {
    return seekTo(currentTime.value + deltaSeconds)
  }

  function seekToRatio(ratio: number): boolean {
    return seekTo(Math.min(1, Math.max(0, ratio)) * duration.value)
  }

  /** Returns the new effective volume (0..1). */
  function adjustVolume(delta: number): number {
    const base = muted.value ? 0 : volume.value
    const nextVolume = Math.round(Math.min(1, Math.max(0, base + delta)) * 100) / 100
    setVolume(nextVolume)
    return nextVolume
  }

  /** Toggle shuffle on/off, restoring the previous repeat mode when leaving it. */
  function toggleShuffle(): PlayMode {
    if (playMode.value === 'shuffle') {
      setPlayMode(lastLinearMode)
    }
    else {
      lastLinearMode = playMode.value
      setPlayMode('shuffle')
    }
    return playMode.value
  }

  /** Cycle sequence → repeat all → repeat one. Leaves shuffle for repeat all. */
  function cycleRepeat(): PlayMode {
    const index = repeatCycle.indexOf(playMode.value)
    const nextMode = index === -1 ? 'repeat-all' : repeatCycle[(index + 1) % repeatCycle.length]
    setPlayMode(nextMode)
    lastLinearMode = nextMode
    return nextMode
  }

  return {
    adjustVolume,
    currentTrack,
    cycleRepeat,
    isPlaying,
    muted,
    next,
    playMode,
    playModeIcon: computed(() => getPlayModeIcon(playMode.value)),
    playModeLabel: computed(() => getPlayModeLabel(playMode.value)),
    previous,
    resolvedCurrentTrackId,
    seekBy,
    seekTo,
    seekToRatio,
    toggleMute,
    togglePlay,
    toggleShuffle,
    volume,
  }
}

type SharedPlaybackControls = ReturnType<typeof createSharedPlaybackControls>

function createSharedPlaybackControls() {
  const { data: tracks } = useMusicQuery()
  return createPlaybackControls(() => tracks.value)
}

let sharedControls: SharedPlaybackControls | undefined

/**
 * The one implementation of "what is playing" and of the transport actions,
 * shared by the player bar, the player page, keyboard shortcuts and the Media
 * Session. PlayerBar owns the `<audio>` element: everything here drives it
 * through the player state (isPlaying, seekTarget, volume), except play/pause,
 * which uses the output PlayerBar attaches.
 *
 * One instance for the app: every caller reads the same computeds instead of
 * each resolving the current track again. It is built on first use, which has
 * to be inside a component's setup (the library query needs the app's
 * injections), in a scope of its own so it outlives that component.
 */
export function usePlaybackControls(): SharedPlaybackControls {
  sharedControls ??= effectScope(true).run(createSharedPlaybackControls)!
  return sharedControls
}
