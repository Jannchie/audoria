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
    expect(controls.hasTrack.value).toBe(false)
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

  it('maps every play mode to its icon', async () => {
    const { getPlayModeIcon } = await loadControls()

    expect(getPlayModeIcon('sequence')).toBe('i-jannchie-sequence')
    expect(getPlayModeIcon('repeat-all')).toBe('i-jannchie-repeat')
    expect(getPlayModeIcon('repeat-one')).toBe('i-jannchie-repeat-one')
    expect(getPlayModeIcon('shuffle')).toBe('i-jannchie-shuffle')
  })
})

describe('player seek', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new MemoryStorage())
  })

  it('shows the dragged position while scrubbing and the playback time otherwise', async () => {
    vi.resetModules()
    const { usePlayerState } = await import('../composables/usePlayerState')
    const { usePlayerSeek } = await import('../composables/usePlayerSeek')
    const player = usePlayerState()
    const seek = usePlayerSeek(() => null)

    player.updateProgress(30, 200)
    expect(seek.displayedCurrentTime.value).toBe(30)

    seek.scrubTime.value = 120
    player.updateProgress(31, 200)
    expect(seek.displayedCurrentTime.value).toBe(120)

    seek.scrubTime.value = null
    expect(seek.displayedCurrentTime.value).toBe(31)
  })

  it('finds the lyric sung at a position', async () => {
    vi.resetModules()
    const { linesFromDoc } = await import('../composables/useLyrics')
    const { usePlayerSeek } = await import('../composables/usePlayerSeek')
    const lines = linesFromDoc({
      version: 1,
      timing: 'line',
      cues: [{ id: 'a', begin: 10_000, words: [{ text: 'First' }] }, { id: 'b', begin: 12_000, words: [{ text: 'Second' }] }],
      tracks: [],
    })

    expect(usePlayerSeek(() => lines).lyricAt(12.5)).toBe('Second')
    // Before the first line starts, the tooltip already shows it.
    expect(usePlayerSeek(() => lines).lyricAt(1)).toBe('First')
    expect(usePlayerSeek(() => null).lyricAt(12.5)).toBeNull()
  })
})
