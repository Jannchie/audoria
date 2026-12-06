import type { TrackRow } from '../db/schema.js'

// What devices sync, named once: the entities, and how a track's columns map
// to the fields it is synced by. The change log, the code that writes tracks
// and the code that applies synced entities all read these.

export const syncEntities = ['track', 'playlist', 'playlistTrack', 'playEvent', 'score'] as const

/** What devices sync. A playlist entry's id is `<playlistId>/<trackId>`. */
export type SyncEntity = typeof syncEntities[number]

/** Track columns synced as they are. */
export const trackPlainFields = [
  'filename',
  'title',
  'artists',
  'album',
  'source',
  'sourceIdentifier',
  'durationText',
  'durationSeconds',
  'size',
  'contentType',
  'lyrics',
  'lyricsDoc',
  'waveform',
  'sortOrder',
  'coverThumbhash',
  'vocalsUpdatedAt',
  'createdAt',
] as const satisfies ReadonlyArray<keyof TrackRow>

export interface FileColumns {
  hash: keyof TrackRow
  backend?: keyof TrackRow
  key?: keyof TrackRow
  contentType?: keyof TrackRow
}

export type TrackFileField = 'audio' | 'cover' | 'coverThumb' | 'coverMask' | 'vocals'

/**
 * Track files, synced by hash. Where each is stored stays local to the side
 * that stores it. The cover mask has no location columns: it sits next to the
 * cover (see storage.ts).
 */
export const trackFileFields: Record<TrackFileField, FileColumns> = {
  audio: { hash: 'audioSha256', backend: 'storageBackend', key: 'storageKey' },
  cover: { hash: 'coverSha256', backend: 'coverStorageBackend', key: 'coverStorageKey', contentType: 'coverContentType' },
  coverThumb: { hash: 'coverThumbSha256', backend: 'coverThumbStorageBackend', key: 'coverThumbStorageKey', contentType: 'coverThumbContentType' },
  coverMask: { hash: 'coverMaskSha256' },
  vocals: { hash: 'vocalsSha256', backend: 'vocalsStorageBackend', key: 'vocalsStorageKey' },
}

/** The synced file field each hash column belongs to. */
export const fileFieldOfHashColumn = Object.fromEntries(
  Object.entries(trackFileFields).map(([field, columns]) => [columns.hash, field]),
) as Record<string, TrackFileField>
