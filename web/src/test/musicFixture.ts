import type { Music } from '../api/types.gen'

let nextId = 0

/** A track with only the given fields set, named after its title. */
export function musicFixture(fields: Partial<Music>): Music {
  nextId += 1
  return {
    id: `t${nextId}`,
    filename: `${fields.title ?? 'track'}.mp3`,
    size: 0,
    contentType: null,
    coverUrl: null,
    coverThumbUrl: null,
    coverThumbhash: null,
    lyrics: null,
    hasLyricsDoc: false,
    hasVocals: true,
    availableOffline: true,
    title: null,
    artists: null,
    album: null,
    source: null,
    sourceIdentifier: null,
    durationText: null,
    durationSeconds: null,
    playlistIds: [],
    playCount: 0,
    skipCount: 0,
    listenedSeconds: 0,
    lastPlayedAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    ...fields,
  }
}

export const hitTitles = (hits: { track: Music }[]): (string | null)[] => hits.map(hit => hit.track.title)
