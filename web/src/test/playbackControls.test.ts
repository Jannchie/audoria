import { beforeEach, describe, expect, it, vi } from 'vitest'

const playerStateStorageKey = 'audoria.player-state'

class MemoryStorage implements Storage {
  private store = new Map<string, string>()

  get length(): number {
    return this.store.size
  }

  clear(): void {
    this.store.clear()
  }

  getItem(key: string): string | null {
    return this.store.get(key) ?? null
  }

  key(index: number): string | null {
    return [...this.store.keys()][index] ?? null
  }

  removeItem(key: string): void {
    this.store.delete(key)
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value)
  }
}

const library = [{ id: 'track-a' }, { id: 'track-b' }, { id: 'track-c' }]

async function loadControls(persisted?: Record<string, unknown>) {
  if (persisted) {
    globalThis.localStorage.setItem(playerStateStorageKey, JSON.stringify(persisted))
  }
  vi.resetModules()
  const { usePlayerState } = await import('../composables/usePlayerState')
  const { attachPlaybackOutput, createPlaybackControls, getPlayModeIcon } = await import('../composables/usePlaybackControls')
  return { attachPlaybackOutput, createPlaybackControls, getPlayModeIcon, player: usePlayerState() }
}

describe('playback controls', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new MemoryStorage())
  })

  it('resolves the current track, standing in the first of the context when none is selected', async () => {
    const { createPlaybackControls, player } = await loadControls({
      context: { type: 'library', trackIds: ['track-gone', 'track-b', 'track-a'] },
    })
    const controls = createPlaybackControls(() => library)

    expect(controls.currentTrack.value).toEqual({ id: 'track-b' })
    expect(controls.resolvedCurrentTrackId.value).toBe('track-b')

    player.selectTrack('track-c')
    expect(controls.resolvedCurrentTrackId.value).toBe('track-c')

    // A selected track that left the library is not replaced by a stand-in.
    player.selectTrack('track-gone')
    expect(controls.currentTrack.value).toBeNull()
    expect(controls.resolvedCurrentTrackId.value).toBeNull()
  })

  it('falls back to the first library track, and to nothing while the library is empty', async () => {
    const { createPlaybackControls } = await loadControls()
    const empty = createPlaybackControls<{ id: string }>(() => {})

    expect(empty.resolvedCurrentTrackId.value).toBeNull()
    expect(empty.togglePlay()).toBe(false)
    expect(empty.isPlaying.value).toBe(false)

    const loaded = createPlaybackControls(() => library)
    expect(loaded.resolvedCurrentTrackId.value).toBe('track-a')
  })

  it('plays the up-next head first and consumes it', async () => {
    const { createPlaybackControls, player } = await loadControls({
      currentTrackId: 'track-a',
      playMode: 'sequence',
    })
    const controls = createPlaybackControls(() => library)
    player.enqueueNext(['track-c'])

    expect(controls.next()).toBe(true)
    expect(player.currentTrackId.value).toBe('track-c')
    expect(player.upNextQueue.value).toEqual([])
    expect(player.isPlaying.value).toBe(true)
    expect(player.playHistory.value).toEqual(['track-a'])
  })

  it('stops at the end of a sequence and wraps when repeating all', async () => {
    const { createPlaybackControls, player } = await loadControls({
      currentTrackId: 'track-c',
      playMode: 'sequence',
    })
    const controls = createPlaybackControls(() => library)

    expect(controls.next()).toBe(false)
    expect(player.currentTrackId.value).toBe('track-c')
    expect(player.isPlaying.value).toBe(false)

    player.setPlayMode('repeat-all')
    expect(controls.next()).toBe(true)
    expect(player.currentTrackId.value).toBe('track-a')
  })

  it('goes back through the history without recording the step', async () => {
    const { createPlaybackControls, player } = await loadControls({
      currentTrackId: 'track-b',
      history: ['track-c'],
      playMode: 'sequence',
    })
    const controls = createPlaybackControls(() => library)

    expect(controls.previous()).toBe(true)
    expect(player.currentTrackId.value).toBe('track-c')
    expect(player.playHistory.value).toEqual([])
    expect(player.isPlaying.value).toBe(true)

    // History spent: the neighbour in the context order.
    expect(controls.previous()).toBe(true)
    expect(player.currentTrackId.value).toBe('track-b')
  })

  it('toggles the stored state when no audio output is attached', async () => {
    const { createPlaybackControls, player } = await loadControls()
    const controls = createPlaybackControls(() => library)

    expect(controls.togglePlay()).toBe(true)
    expect(player.currentTrackId.value).toBe('track-a')
    expect(player.playbackContext.value?.trackIds).toEqual(['track-a', 'track-b', 'track-c'])
    expect(player.isPlaying.value).toBe(true)

    expect(controls.togglePlay()).toBe(true)
    expect(player.isPlaying.value).toBe(false)
  })

  it('asks the attached output whether it is paused, not the stored state', async () => {
    const { attachPlaybackOutput, createPlaybackControls, player } = await loadControls({
      currentTrackId: 'track-b',
      isPlaying: true,
    })
    const controls = createPlaybackControls(() => library)
    let isPaused = true
    const output = { isPaused: () => isPaused, play: vi.fn(), pause: vi.fn() }
    const detach = attachPlaybackOutput(output)

    // Stored as playing, but the element was paused from outside: one press resumes.
    controls.togglePlay()
    expect(output.play).toHaveBeenCalledTimes(1)
    expect(output.pause).not.toHaveBeenCalled()
    expect(player.isPlaying.value).toBe(true)

    isPaused = false
    controls.togglePlay()
    expect(output.pause).toHaveBeenCalledTimes(1)
    expect(player.isPlaying.value).toBe(false)

    // Withdrawn: back to the stored state.
    detach()
    controls.togglePlay()
    expect(output.play).toHaveBeenCalledTimes(1)
    expect(player.isPlaying.value).toBe(true)
  })

  it('selects the stand-in track before starting the output', async () => {
    const { attachPlaybackOutput, createPlaybackControls, player } = await loadControls()
    const controls = createPlaybackControls(() => library)
    const selectedAtPlay: (string | null)[] = []
    const detach = attachPlaybackOutput({
      isPaused: () => true,
      play: () => selectedAtPlay.push(player.currentTrackId.value),
      pause: () => {},
    })

    controls.togglePlay()
    expect(selectedAtPlay).toEqual(['track-a'])
    // Left to the output, which flips it once play() has started.
    expect(player.isPlaying.value).toBe(false)
    detach()
  })

  it('keeps a seek inside the track and hands it to the audio output', async () => {
    const { createPlaybackControls, player } = await loadControls({ currentTrackId: 'track-a' })
    const controls = createPlaybackControls(() => library)

    // No duration yet: there is nothing to seek in.
    expect(controls.seekTo(10)).toBe(false)
    expect(player.seekTarget.value).toBeNull()

    player.updateProgress(30, 200)
    expect(controls.seekTo(120)).toBe(true)
    expect(player.seekTarget.value).toBe(120)
    expect(player.currentTime.value).toBe(120)

    // Short of the very end, so a seek never ends the track by itself.
    controls.seekTo(500)
    expect(player.seekTarget.value).toBe(199.75)
    controls.seekTo(-5)
    expect(player.seekTarget.value).toBe(0)
  })

  it('maps every play mode to its icon', async () => {
    const { getPlayModeIcon } = await loadControls()

    expect(getPlayModeIcon('sequence')).toBe('i-jannchie-sequence')
    expect(getPlayModeIcon('repeat-all')).toBe('i-jannchie-repeat')
    expect(getPlayModeIcon('repeat-one')).toBe('i-jannchie-repeat-one')
    expect(getPlayModeIcon('shuffle')).toBe('i-jannchie-shuffle')
  })
})

describe('the lyric under a seek position', () => {
  it('finds the line sung at a position', async () => {
    const { findLyricLineAtTime, linesFromDoc } = await import('../composables/useLyrics')
    const lines = linesFromDoc({
      version: 1,
      timing: 'line',
      cues: [{ id: 'a', begin: 10_000, words: [{ text: 'First' }] }, { id: 'b', begin: 12_000, words: [{ text: 'Second' }] }],
      tracks: [],
    })

    expect(findLyricLineAtTime(lines, 12.5)?.text).toBe('Second')
    // Before the first line starts, the seek tooltip already shows it.
    expect(findLyricLineAtTime(lines, 1)?.text).toBe('First')
    expect(findLyricLineAtTime(null, 12.5)).toBeNull()
  })
})
