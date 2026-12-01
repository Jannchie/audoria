import type { Music } from '../api/types.gen'

/**
 * Every order a track list can be put in, as its sort menu lists them. The
 * library and a playlist offer the same ones, `manual` included: both keep an
 * order made by hand. Each page brings its own labels.
 */
export const TRACK_SORT_KEYS = [
  'manual',
  'addedDesc',
  'nameAsc',
  'nameDesc',
  'artistAsc',
  'durationDesc',
  'durationAsc',
  'playsDesc',
  'lastPlayedDesc',
] as const

export type TrackSortKey = (typeof TRACK_SORT_KEYS)[number]

export function sortTracks(tracks: Music[], key: TrackSortKey): Music[] {
  if (key === 'manual') {
    return tracks
  }
  const copy = [...tracks]
  const nameOf = (track: Music): string => (track.title || track.filename || '').toLowerCase()
  const artistOf = (track: Music): string => (track.artists || '').toLowerCase()
  const durationOf = (track: Music): number => track.durationSeconds ?? 0
  const addedOf = (track: Music): number => {
    const t = new Date(track.createdAt).getTime()
    return Number.isFinite(t) ? t : 0
  }
  const playsOf = (track: Music): number => track.playCount ?? 0
  const lastPlayedOf = (track: Music): number => {
    const t = track.lastPlayedAt ? new Date(track.lastPlayedAt).getTime() : 0
    return Number.isFinite(t) ? t : 0
  }
  switch (key) {
    case 'nameAsc': {
      copy.sort((a, b) => nameOf(a).localeCompare(nameOf(b), undefined, { sensitivity: 'base' }))
      break
    }
    case 'nameDesc': {
      copy.sort((a, b) => nameOf(b).localeCompare(nameOf(a), undefined, { sensitivity: 'base' }))
      break
    }
    case 'artistAsc': {
      copy.sort((a, b) => artistOf(a).localeCompare(artistOf(b), undefined, { sensitivity: 'base' }))
      break
    }
    case 'durationDesc': {
      copy.sort((a, b) => durationOf(b) - durationOf(a))
      break
    }
    case 'durationAsc': {
      copy.sort((a, b) => durationOf(a) - durationOf(b))
      break
    }
    case 'playsDesc': {
      copy.sort((a, b) => playsOf(b) - playsOf(a) || (b.listenedSeconds ?? 0) - (a.listenedSeconds ?? 0))
      break
    }
    case 'lastPlayedDesc': {
      copy.sort((a, b) => lastPlayedOf(b) - lastPlayedOf(a))
      break
    }
    case 'addedDesc': {
      copy.sort((a, b) => addedOf(b) - addedOf(a))
      break
    }
  }
  return copy
}
