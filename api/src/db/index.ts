import { randomUUID } from 'node:crypto'
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm'
import { config } from '../config.js'
import { playlistTrackId, recordChange, recordChanges } from '../sync/changeLog.js'
import { fileFieldOfHashColumn } from '../sync/fields.js'
import { queryAll, queryGet, queryRun } from './query.js'
import * as schema from './schema.js'

export type {
  MusicImportCandidate,
  MusicImportJob,
  MusicImportJobStatus,
  Playlist,
  PlaylistSummary,
  Track,
  Track as TrackLike,
  TrackRow,
} from './schema.js'

let db: any
let driver: 'sqlite' | 'd1' = 'sqlite'

export function getDriver(): 'sqlite' | 'd1' {
  return driver
}

export function setDb(drizzleInstance: any, dbDriver: 'sqlite' | 'd1'): void {
  db = drizzleInstance
  driver = dbDriver
}

export { db as __db }

// Re-export schema tables for direct use
export { tracks } from './schema.js'

async function runTransaction<T>(callback: () => T | Promise<T>): Promise<T> {
  // Note: better-sqlite3 transaction() requires a synchronous callback.
  // Drizzle ORM SQLite operations are sync under the hood and the connection
  // is serialized, so we execute the callback directly for SQLite.
  if (driver === 'sqlite') {
    return await callback()
  }
  return await db.transaction(callback)
}

function normalizePlaylistName(name: string): string {
  return name.trim()
}

async function reindexPlaylistTracksWithinTransaction(playlistId: string): Promise<void> {
  const items = await queryAll<Array<{ trackId: string }>>(db
    .select({
      trackId: schema.playlistTracks.trackId,
    })
    .from(schema.playlistTracks)
    .where(eq(schema.playlistTracks.playlistId, playlistId))
    .orderBy(asc(schema.playlistTracks.position), asc(schema.playlistTracks.createdAt)))

  for (const [index, item] of items.entries()) {
    await queryRun(db.update(schema.playlistTracks)
      .set({ position: index })
      .where(and(eq(schema.playlistTracks.playlistId, playlistId), eq(schema.playlistTracks.trackId, item.trackId))),
    )
    await recordChange('playlistTrack', playlistTrackId(playlistId, item.trackId), { fields: ['position'] })
  }
}

// ── Track queries ──

export async function listTracks(order?: 'manual' | 'default'): Promise<schema.Track[]> {
  if (order === 'manual') {
    return await queryAll<schema.Track[]>(
      db.select(schema.trackColumns).from(schema.tracks).orderBy(asc(schema.tracks.sortOrder), desc(schema.tracks.createdAt)),
    )
  }
  return await queryAll<schema.Track[]>(db.select(schema.trackColumns).from(schema.tracks).orderBy(desc(schema.tracks.createdAt)))
}

/**
 * Tracks with a stored file not yet hashed. A track without a cover mask
 * comes back while its mask request is settled, as the mask may still exist.
 */
export async function listTracksMissingHashes(): Promise<schema.Track[]> {
  const t = schema.tracks
  return await queryAll<schema.Track[]>(db.select(schema.trackColumns).from(t).where(or(
    isNull(t.audioSha256),
    and(isNotNull(t.coverStorageKey), isNull(t.coverSha256)),
    and(isNotNull(t.coverThumbStorageKey), isNull(t.coverThumbSha256)),
    and(isNotNull(t.vocalsStorageKey), isNull(t.vocalsSha256)),
    and(isNotNull(t.coverStorageKey), isNull(t.coverMaskSha256), isNull(t.coverMaskRequestedAt)),
  )))
}

export async function getTrackById(id: string): Promise<schema.Track | undefined> {
  return await queryGet<schema.Track | undefined>(db.select(schema.trackColumns).from(schema.tracks).where(eq(schema.tracks.id, id)))
}

/** A track's whole row, waveform included, as sync reads and writes it. */
export async function getTrackRowById(id: string): Promise<schema.TrackRow | undefined> {
  return await queryGet<schema.TrackRow | undefined>(db.select().from(schema.tracks).where(eq(schema.tracks.id, id)))
}

/** The stored waveform of a track, null while it has none; undefined when there is no such track. */
export async function getTrackWaveform(id: string): Promise<string | null | undefined> {
  const row = await queryGet<{ waveform: string | null } | undefined>(db
    .select({ waveform: schema.tracks.waveform })
    .from(schema.tracks)
    .where(eq(schema.tracks.id, id)))
  return row?.waveform
}

/**
 * Writes columns of a track and records, for sync, only those whose value
 * changed. An edit form sends every field it shows; were the untouched ones
 * recorded too, pushing them would overwrite what another device changed in
 * the meantime.
 */
async function updateTrackFields(id: string, values: Partial<schema.TrackRow>): Promise<void> {
  const columns = Object.fromEntries(Object.keys(values).map(field => [field, schema.tracks[field as keyof schema.TrackRow]]))
  const before = await queryGet<Partial<schema.TrackRow> | undefined>(db.select(columns).from(schema.tracks).where(eq(schema.tracks.id, id)))
  await queryRun(db.update(schema.tracks).set(values).where(eq(schema.tracks.id, id)))
  const changed = Object.keys(values).filter(field => before?.[field as keyof schema.TrackRow] !== values[field as keyof schema.TrackRow])
  if (changed.length > 0) {
    await recordChange('track', id, { fields: changed })
  }
}

export async function updateTrackEditableMetadata(id: string, metadata: {
  title: string | null
  artists: string | null
  album: string | null
  source: string | null
  lyrics: string | null
  lyricsDoc: string | null
}): Promise<void> {
  await updateTrackFields(id, {
    title: metadata.title,
    artists: metadata.artists,
    album: metadata.album,
    source: metadata.source,
    lyrics: metadata.lyrics,
    lyricsDoc: metadata.lyricsDoc,
  })
}

export async function updateTrackLyrics(id: string, lyrics: {
  lyrics: string | null
  lyricsDoc: string | null
}): Promise<void> {
  await updateTrackFields(id, lyrics)
}

export async function updateTrackFileFormat(id: string, format: {
  filename: string
  contentType: string
}): Promise<void> {
  await queryRun(db.update(schema.tracks)
    .set({
      filename: format.filename,
      contentType: format.contentType,
    })
    .where(eq(schema.tracks.id, id)),
  )
  await recordChange('track', id, { fields: ['filename', 'contentType'] })
}

export async function updateTrackStoredFile(id: string, file: {
  storageBackend: string
  storageKey: string
  filename: string
  contentType: string | null
  size: number
  audioSha256: string | null
}): Promise<void> {
  await queryRun(db.update(schema.tracks)
    .set(file)
    .where(eq(schema.tracks.id, id)),
  )
  await recordChange('track', id, { fields: ['filename', 'contentType', 'size', 'audio'] })
}

export async function updateTrackCover(id: string, cover: {
  backend: string | null
  key: string | null
  contentType: string | null
  sha256: string | null
  thumbBackend: string | null
  thumbKey: string | null
  thumbContentType: string | null
  thumbSha256: string | null
  thumbhash: string | null
}): Promise<void> {
  await queryRun(db.update(schema.tracks)
    .set({
      coverStorageBackend: cover.backend,
      coverStorageKey: cover.key,
      coverContentType: cover.contentType,
      coverSha256: cover.sha256,
      coverThumbStorageBackend: cover.thumbBackend,
      coverThumbStorageKey: cover.thumbKey,
      coverThumbContentType: cover.thumbContentType,
      coverThumbSha256: cover.thumbSha256,
      coverThumbhash: cover.thumbhash,
      coverMaskRequestedAt: cover.key ? Date.now() : null,
      // The mask belonged to the cover that was replaced.
      coverMaskSha256: null,
    })
    .where(eq(schema.tracks.id, id)),
  )
  await recordChange('track', id, { fields: ['cover', 'coverThumb', 'coverThumbhash', 'coverMask'] })
}

export async function updateTrackVocals(id: string, vocals: {
  backend: string | null
  key: string | null
  sha256: string | null
}): Promise<void> {
  await queryRun(db.update(schema.tracks)
    .set({
      vocalsStorageBackend: vocals.backend,
      vocalsStorageKey: vocals.key,
      vocalsSha256: vocals.sha256,
      vocalsUpdatedAt: vocals.key ? Date.now() : null,
    })
    .where(eq(schema.tracks.id, id)),
  )
  await recordChange('track', id, { fields: ['vocals', 'vocalsUpdatedAt'] })
}

export async function updateTrackCoverMask(id: string, sha256: string | null): Promise<void> {
  await queryRun(db.update(schema.tracks)
    .set({ coverMaskSha256: sha256 })
    .where(eq(schema.tracks.id, id)),
  )
  await recordChange('track', id, { fields: ['coverMask'] })
}

type TrackAssetHashes = Pick<schema.TrackRow, 'audioSha256' | 'coverSha256' | 'coverThumbSha256' | 'coverMaskSha256' | 'vocalsSha256'>

/** Fills in file hashes found for a track stored before files were hashed. */
export async function updateTrackAssetHashes(id: string, hashes: Partial<TrackAssetHashes>): Promise<void> {
  await queryRun(db.update(schema.tracks)
    .set(hashes)
    .where(eq(schema.tracks.id, id)),
  )
  await recordChange('track', id, { fields: Object.keys(hashes).map(column => fileFieldOfHashColumn[column]) })
}

export async function updateTrackWaveform(id: string, waveform: string | null): Promise<void> {
  await queryRun(db.update(schema.tracks)
    .set({ waveform })
    .where(eq(schema.tracks.id, id)),
  )
  await recordChange('track', id, { fields: ['waveform'] })
}

export async function updateTrackImportedMetadata(id: string, metadata: {
  coverStorageBackend: string | null
  coverStorageKey: string | null
  coverContentType: string | null
  coverThumbStorageBackend: string | null
  coverThumbStorageKey: string | null
  coverThumbContentType: string | null
  coverThumbhash: string | null
  coverSha256: string | null
  coverThumbSha256: string | null
  coverMaskSha256: string | null
  lyrics: string | null
  lyricsDoc: string | null
  title: string | null
  artists: string | null
  album: string | null
  source: string | null
  sourceIdentifier: string | null
  durationText: string | null
  durationSeconds: number | null
  coverMaskRequestedAt: number | null
}): Promise<void> {
  await queryRun(db.update(schema.tracks)
    .set({
      coverMaskRequestedAt: metadata.coverMaskRequestedAt,
      coverStorageBackend: metadata.coverStorageBackend,
      coverStorageKey: metadata.coverStorageKey,
      coverContentType: metadata.coverContentType,
      coverThumbStorageBackend: metadata.coverThumbStorageBackend,
      coverThumbStorageKey: metadata.coverThumbStorageKey,
      coverThumbContentType: metadata.coverThumbContentType,
      coverThumbhash: metadata.coverThumbhash,
      coverSha256: metadata.coverSha256,
      coverThumbSha256: metadata.coverThumbSha256,
      coverMaskSha256: metadata.coverMaskSha256,
      lyrics: metadata.lyrics,
      lyricsDoc: metadata.lyricsDoc,
      title: metadata.title,
      artists: metadata.artists,
      album: metadata.album,
      source: metadata.source,
      sourceIdentifier: metadata.sourceIdentifier,
      durationText: metadata.durationText,
      durationSeconds: metadata.durationSeconds,
    })
    .where(eq(schema.tracks.id, id)),
  )
  await recordChange('track', id, { fields: ['cover', 'coverThumb', 'coverThumbhash', 'coverMask', 'lyrics', 'lyricsDoc', 'title', 'artists', 'album', 'source', 'sourceIdentifier', 'durationText', 'durationSeconds'] })
}

export async function getNextTrackAwaitingCoverMask(): Promise<schema.Track | undefined> {
  return await queryGet<schema.Track | undefined>(db.select(schema.trackColumns)
    .from(schema.tracks)
    .where(isNotNull(schema.tracks.coverMaskRequestedAt))
    .orderBy(asc(schema.tracks.coverMaskRequestedAt))
    .limit(1))
}

// Only clears the request it was given, so a cover replaced while its mask was
// being generated keeps its newer request.
export async function clearTrackCoverMaskRequest(id: string, requestedAt: number): Promise<void> {
  await queryRun(db.update(schema.tracks)
    .set({ coverMaskRequestedAt: null })
    .where(and(eq(schema.tracks.id, id), eq(schema.tracks.coverMaskRequestedAt, requestedAt))),
  )
}

export async function deleteTrackRecord(id: string): Promise<void> {
  await queryRun(db.delete(schema.tracks).where(eq(schema.tracks.id, id)))
  await recordChange('track', id, { deleted: true })
}

export async function reorderTracks(orderedTrackIds: string[]): Promise<void> {
  await runTransaction(async () => {
    for (const [index, trackId] of orderedTrackIds.entries()) {
      // Only the tracks that moved are recorded (see updateTrackFields).
      await updateTrackFields(trackId, { sortOrder: index })
    }
  })
}

// ── Playlist queries ──

export async function listPlaylists(): Promise<schema.PlaylistSummary[]> {
  const items = await queryAll<schema.Playlist[]>(
    db.select().from(schema.playlists).orderBy(desc(schema.playlists.updatedAt), desc(schema.playlists.createdAt)),
  )

  return await Promise.all(items.map(async (playlist: schema.Playlist) => {
    const aggregates = await queryGet<{ trackCount: number, totalDurationSeconds: number } | undefined>(db
      .select({
        trackCount: sql<number>`count(${schema.playlistTracks.trackId})`,
        totalDurationSeconds: sql<number>`coalesce(sum(${schema.tracks.durationSeconds}), 0)`,
      })
      .from(schema.playlistTracks)
      .leftJoin(schema.tracks, eq(schema.playlistTracks.trackId, schema.tracks.id))
      .where(eq(schema.playlistTracks.playlistId, playlist.id)),
    )

    const previewCovers = await queryAll<Array<{ trackId: string, coverThumbhash: string | null }>>(db
      .select({
        trackId: schema.playlistTracks.trackId,
        coverThumbhash: schema.tracks.coverThumbhash,
      })
      .from(schema.playlistTracks)
      .innerJoin(schema.tracks, eq(schema.playlistTracks.trackId, schema.tracks.id))
      .where(and(
        eq(schema.playlistTracks.playlistId, playlist.id),
        sql`(${schema.tracks.coverThumbStorageKey} IS NOT NULL OR ${schema.tracks.coverStorageKey} IS NOT NULL)`,
      ))
      .orderBy(asc(schema.playlistTracks.position), asc(schema.playlistTracks.createdAt))
      .limit(4),
    )

    return {
      ...playlist,
      trackCount: Number(aggregates?.trackCount ?? 0),
      totalDurationSeconds: Number(aggregates?.totalDurationSeconds ?? 0),
      previewTrackIds: previewCovers.map(row => row.trackId),
      previewCoverThumbhashes: previewCovers.map(row => row.coverThumbhash),
    }
  }))
}

export async function createPlaylist(input: {
  name: string
  description: string | null
}): Promise<schema.Playlist> {
  const now = Date.now()
  const record: schema.Playlist = {
    id: randomUUID(),
    name: normalizePlaylistName(input.name),
    description: input.description,
    createdAt: now,
    updatedAt: now,
  }
  await queryRun(db.insert(schema.playlists).values(record))
  await recordChange('playlist', record.id)
  return record
}

async function touchPlaylist(playlistId: string): Promise<void> {
  await queryRun(db.update(schema.playlists)
    .set({ updatedAt: Date.now() })
    .where(eq(schema.playlists.id, playlistId)),
  )
  await recordChange('playlist', playlistId, { fields: ['updatedAt'] })
}

export async function getPlaylistById(id: string): Promise<schema.Playlist | undefined> {
  return await queryGet<schema.Playlist | undefined>(db.select().from(schema.playlists).where(eq(schema.playlists.id, id)))
}

export async function updatePlaylist(id: string, input: {
  name: string
  description: string | null
}): Promise<void> {
  const before = await getPlaylistById(id)
  const values = { name: normalizePlaylistName(input.name), description: input.description }
  await queryRun(db.update(schema.playlists)
    .set({ ...values, updatedAt: Date.now() })
    .where(eq(schema.playlists.id, id)),
  )
  // Only what changed, as for tracks (see updateTrackFields).
  const changed = (Object.keys(values) as Array<keyof typeof values>).filter(field => before?.[field] !== values[field])
  await recordChange('playlist', id, { fields: [...changed, 'updatedAt'] })
}

export async function deletePlaylist(id: string): Promise<void> {
  await runTransaction(async () => {
    const trackIds = await getPlaylistTrackIds(id)
    await queryRun(db.delete(schema.playlistTracks).where(eq(schema.playlistTracks.playlistId, id)))
    await queryRun(db.delete(schema.playlists).where(eq(schema.playlists.id, id)))
    await recordChanges('playlistTrack', trackIds.map(trackId => playlistTrackId(id, trackId)), { deleted: true })
    await recordChange('playlist', id, { deleted: true })
  })
}

export async function getPlaylistTracks(playlistId: string): Promise<schema.Track[]> {
  const rows = await queryAll<Array<{ track: schema.Track }>>(db
    .select({
      track: schema.trackColumns,
    })
    .from(schema.playlistTracks)
    .innerJoin(schema.tracks, eq(schema.playlistTracks.trackId, schema.tracks.id))
    .where(eq(schema.playlistTracks.playlistId, playlistId))
    .orderBy(asc(schema.playlistTracks.position), asc(schema.playlistTracks.createdAt)))

  return rows.map(row => row.track)
}

export async function getPlaylistTrackIds(playlistId: string): Promise<string[]> {
  const rows = await queryAll<Array<{ trackId: string }>>(db
    .select({
      trackId: schema.playlistTracks.trackId,
    })
    .from(schema.playlistTracks)
    .where(eq(schema.playlistTracks.playlistId, playlistId))
    .orderBy(asc(schema.playlistTracks.position), asc(schema.playlistTracks.createdAt)))

  return rows.map(row => row.trackId)
}

export async function addTrackToPlaylist(playlistId: string, trackId: string): Promise<void> {
  const existing = await queryGet(
    db.select().from(schema.playlistTracks).where(and(eq(schema.playlistTracks.playlistId, playlistId), eq(schema.playlistTracks.trackId, trackId))),
  )

  if (existing) {
    throw new Error('Track already exists in playlist')
  }

  const maxPositionRow = await queryGet<{ position: number } | undefined>(db
    .select({
      position: sql<number>`max(${schema.playlistTracks.position})`,
    })
    .from(schema.playlistTracks)
    .where(eq(schema.playlistTracks.playlistId, playlistId)),
  )

  await queryRun(db.insert(schema.playlistTracks).values({
    playlistId,
    trackId,
    position: Number(maxPositionRow?.position ?? -1) + 1,
    createdAt: Date.now(),
  }))
  await recordChange('playlistTrack', playlistTrackId(playlistId, trackId))

  await touchPlaylist(playlistId)
}

export async function removeTrackFromPlaylist(playlistId: string, trackId: string): Promise<boolean> {
  return await runTransaction(async () => {
    const deleted = await queryRun<{ changes: number }>(db.delete(schema.playlistTracks)
      .where(and(eq(schema.playlistTracks.playlistId, playlistId), eq(schema.playlistTracks.trackId, trackId))),
    )

    if (deleted.changes === 0) {
      return false
    }
    await recordChange('playlistTrack', playlistTrackId(playlistId, trackId), { deleted: true })

    await reindexPlaylistTracksWithinTransaction(playlistId)
    await touchPlaylist(playlistId)
    return true
  })
}

export async function reorderPlaylistTracks(playlistId: string, orderedTrackIds: string[]): Promise<void> {
  await runTransaction(async () => {
    for (const [index, trackId] of orderedTrackIds.entries()) {
      await queryRun(db.update(schema.playlistTracks)
        .set({ position: index })
        .where(and(eq(schema.playlistTracks.playlistId, playlistId), eq(schema.playlistTracks.trackId, trackId))),
      )
      await recordChange('playlistTrack', playlistTrackId(playlistId, trackId), { fields: ['position'] })
    }

    await touchPlaylist(playlistId)
  })
}

export async function getPlaylistIdsForTracks(trackIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>()
  if (trackIds.length === 0) {
    return map
  }
  const rows = await queryAll<Array<{ trackId: string, playlistId: string }>>(db
    .select({
      trackId: schema.playlistTracks.trackId,
      playlistId: schema.playlistTracks.playlistId,
    })
    .from(schema.playlistTracks)
    .where(inArray(schema.playlistTracks.trackId, trackIds)))

  for (const row of rows) {
    const list = map.get(row.trackId)
    if (list) {
      list.push(row.playlistId)
    }
    else {
      map.set(row.trackId, [row.playlistId])
    }
  }
  return map
}

export async function listAllTrackPlaylistPairs(): Promise<Map<string, string[]>> {
  const rows = await queryAll<Array<{ trackId: string, playlistId: string }>>(db
    .select({
      trackId: schema.playlistTracks.trackId,
      playlistId: schema.playlistTracks.playlistId,
    })
    .from(schema.playlistTracks),
  )

  const map = new Map<string, string[]>()
  for (const row of rows) {
    const list = map.get(row.trackId)
    if (list) {
      list.push(row.playlistId)
    }
    else {
      map.set(row.trackId, [row.playlistId])
    }
  }
  return map
}

export async function removeTrackFromAllPlaylists(trackId: string): Promise<void> {
  const playlistIds = await queryAll<Array<{ playlistId: string }>>(db
    .select({
      playlistId: schema.playlistTracks.playlistId,
    })
    .from(schema.playlistTracks)
    .where(eq(schema.playlistTracks.trackId, trackId)))

  if (playlistIds.length === 0) {
    return
  }

  await runTransaction(async () => {
    await queryRun(db.delete(schema.playlistTracks).where(eq(schema.playlistTracks.trackId, trackId)))
    const uniquePlaylistIds = [...new Set(playlistIds.map(p => p.playlistId))]
    for (const playlistId of uniquePlaylistIds) {
      await recordChange('playlistTrack', playlistTrackId(playlistId, trackId), { deleted: true })
      await reindexPlaylistTracksWithinTransaction(playlistId)
      await touchPlaylist(playlistId)
    }
  })
}

// ── Music import candidate queries ──

export async function insertMusicImportCandidates(candidates: Array<Omit<schema.MusicImportCandidate, 'id' | 'createdAt'>>): Promise<schema.MusicImportCandidate[]> {
  const createdAt = Date.now()
  const records = candidates.map(candidate => ({
    id: randomUUID(),
    createdAt,
    ...candidate,
  }))
  if (records.length > 0) {
    await queryRun(db.insert(schema.musicImportCandidates).values(records))
  }
  return records
}

export async function pruneExpiredMusicImportCandidates(now = Date.now()): Promise<void> {
  const cutoff = now - config.importCandidateTtlMs
  await queryRun(db.delete(schema.musicImportCandidates).where(lt(schema.musicImportCandidates.createdAt, cutoff)))
}

export async function getMusicImportCandidateById(id: string): Promise<schema.MusicImportCandidate | undefined> {
  return await queryGet<schema.MusicImportCandidate | undefined>(
    db.select().from(schema.musicImportCandidates).where(eq(schema.musicImportCandidates.id, id)),
  )
}

// ── Music import job queries ──

export async function createMusicImportJobFromCandidate(candidate: schema.MusicImportCandidate, overrides?: {
  source?: string
  songName?: string
  singers?: string
  songInfoJson?: string
}): Promise<schema.MusicImportJob> {
  const now = Date.now()
  const record: schema.MusicImportJob = {
    id: randomUUID(),
    source: overrides?.source ?? candidate.source,
    songName: overrides?.songName ?? candidate.songName,
    singers: overrides?.singers ?? candidate.singers,
    status: 'queued',
    songInfoJson: overrides?.songInfoJson ?? candidate.songInfoJson,
    trackId: null,
    errorMessage: null,
    progressBytes: 0,
    totalBytes: null,
    progressPercent: null,
    createdAt: now,
    updatedAt: now,
    startedAt: null,
    finishedAt: null,
  }
  await queryRun(db.insert(schema.musicImportJobs).values(record))
  return record
}

export async function getMusicImportJobById(id: string): Promise<schema.MusicImportJob | undefined> {
  return await queryGet<schema.MusicImportJob | undefined>(
    db.select().from(schema.musicImportJobs).where(eq(schema.musicImportJobs.id, id)),
  )
}

export async function requeueRunningMusicImportJobs(): Promise<void> {
  const now = Date.now()
  await queryRun(db.update(schema.musicImportJobs)
    .set({
      status: 'queued',
      updatedAt: now,
      startedAt: null,
      errorMessage: null,
      progressBytes: 0,
      totalBytes: null,
      progressPercent: null,
    })
    .where(eq(schema.musicImportJobs.status, 'running')),
  )
}

export async function claimNextQueuedMusicImportJob(): Promise<schema.MusicImportJob | null> {
  const queuedJob = await queryGet<schema.MusicImportJob | undefined>(db
    .select()
    .from(schema.musicImportJobs)
    .where(eq(schema.musicImportJobs.status, 'queued'))
    .orderBy(schema.musicImportJobs.createdAt),
  )

  if (!queuedJob) {
    return null
  }

  const now = Date.now()
  const updateResult = await queryRun<{ changes: number }>(db.update(schema.musicImportJobs)
    .set({
      status: 'running',
      updatedAt: now,
      startedAt: now,
      errorMessage: null,
      progressBytes: 0,
      totalBytes: null,
      progressPercent: null,
    })
    .where(and(eq(schema.musicImportJobs.id, queuedJob.id), eq(schema.musicImportJobs.status, 'queued'))),
  )

  if (updateResult.changes === 0) {
    return null
  }

  return (await getMusicImportJobById(queuedJob.id)) ?? null
}

export async function updateMusicImportJobProgress(id: string, progress: {
  progressBytes: number
  totalBytes: number | null
}): Promise<void> {
  const normalizedProgressBytes = Math.max(0, Math.floor(progress.progressBytes))
  const normalizedTotalBytes = progress.totalBytes === null ? null : Math.max(0, Math.floor(progress.totalBytes))
  const progressPercent = normalizedTotalBytes && normalizedTotalBytes > 0
    ? Math.min(100, Math.floor((normalizedProgressBytes / normalizedTotalBytes) * 100))
    : null

  await queryRun(db.update(schema.musicImportJobs)
    .set({
      progressBytes: normalizedProgressBytes,
      totalBytes: normalizedTotalBytes,
      progressPercent,
      updatedAt: Date.now(),
    })
    .where(eq(schema.musicImportJobs.id, id)),
  )
}

export async function markMusicImportJobSucceeded(id: string, trackId: string, size: number): Promise<void> {
  const now = Date.now()
  await queryRun(db.update(schema.musicImportJobs)
    .set({
      status: 'succeeded',
      trackId,
      progressBytes: size,
      totalBytes: size,
      progressPercent: 100,
      updatedAt: now,
      finishedAt: now,
      errorMessage: null,
    })
    .where(eq(schema.musicImportJobs.id, id)),
  )
}

export async function markMusicImportJobFailed(id: string, errorMessage: string): Promise<void> {
  const now = Date.now()
  await queryRun(db.update(schema.musicImportJobs)
    .set({
      status: 'failed',
      errorMessage,
      updatedAt: now,
      finishedAt: now,
    })
    .where(eq(schema.musicImportJobs.id, id)),
  )
}
