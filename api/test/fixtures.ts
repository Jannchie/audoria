import type { TrackRow } from '../src/db/schema.js'
import { randomUUID } from 'node:crypto'
import { __db as db, tracks } from '../src/db/index.js'

/** A track row as storeTrackFile would write it, without a stored file behind it. */
export function makeTrackRow(overrides: Partial<TrackRow> = {}): TrackRow {
  const id = overrides.id ?? randomUUID()
  return {
    id,
    filename: `${id}.mp3`,
    storageBackend: 'fs',
    storageKey: `music/${id}.mp3`,
    coverStorageBackend: null,
    coverStorageKey: null,
    coverContentType: null,
    coverThumbStorageBackend: null,
    coverThumbStorageKey: null,
    coverThumbContentType: null,
    coverThumbhash: null,
    coverMaskRequestedAt: null,
    title: id,
    artists: null,
    album: null,
    source: null,
    sourceIdentifier: null,
    durationText: null,
    durationSeconds: 180,
    size: 1,
    contentType: 'audio/mpeg',
    lyrics: null,
    lyricsDoc: null,
    vocalsStorageBackend: null,
    vocalsStorageKey: null,
    vocalsUpdatedAt: null,
    waveform: null,
    sortOrder: null,
    playCount: 0,
    skipCount: 0,
    listenedSeconds: 0,
    lastPlayedAt: null,
    createdAt: Date.now(),
    audioSha256: null,
    coverSha256: null,
    coverThumbSha256: null,
    coverMaskSha256: null,
    vocalsSha256: null,
    ...overrides,
  }
}

/** Inserts a track row straight into the database, bypassing the change log. */
export function insertTrackRow(overrides: Partial<TrackRow> = {}): TrackRow {
  const record = makeTrackRow(overrides)
  db.insert(tracks).values(record).run()
  return record
}
