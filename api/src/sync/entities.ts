import type { TrackRow } from '../db/schema.js'
import type { SyncEntity } from './changeLog.js'
import { and, eq, or } from 'drizzle-orm'
import { config } from '../config.js'
import {
  __db as db,
  deletePlaylist,
  deleteTrackRecord,
  removeTrackFromAllPlaylists,
  removeTrackFromPlaylist,
} from '../db/index.js'
import { deletePlayEventsForTrack, refreshTrackPlayStats } from '../db/playStats.js'
import * as schema from '../db/schema.js'
import { deleteUnreferencedObjects, trackObjectRefs } from '../storage.js'
import { playlistTrackId, recordChange, splitPlaylistTrackId } from './changeLog.js'

// What an entity looks like on the wire, and how one is written from it. The
// same code applies a device's push on the server and a server's changes on
// the device; they differ only in where a file named by its hash is found
// (see BlobResolver).

export const syncEntities: readonly SyncEntity[] = ['track', 'playlist', 'playlistTrack', 'playEvent']

/** A file as synced: its hash, and the type to serve it with where that is kept. */
export interface FileState {
  sha256: string
  contentType?: string | null
}

export type EntityState = Record<string, unknown>

/** Track columns synced as they are. */
const trackPlainFields = [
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

interface FileColumns {
  hash: keyof TrackRow
  backend?: keyof TrackRow
  key?: keyof TrackRow
  contentType?: keyof TrackRow
}

/**
 * Track files, synced by hash. Where each is stored stays local to the side
 * that stores it. The cover mask has no location columns: it sits next to the
 * cover (see storage.ts).
 */
export const trackFileFields: Record<string, FileColumns> = {
  audio: { hash: 'audioSha256', backend: 'storageBackend', key: 'storageKey' },
  cover: { hash: 'coverSha256', backend: 'coverStorageBackend', key: 'coverStorageKey', contentType: 'coverContentType' },
  coverThumb: { hash: 'coverThumbSha256', backend: 'coverThumbStorageBackend', key: 'coverThumbStorageKey', contentType: 'coverThumbContentType' },
  coverMask: { hash: 'coverMaskSha256' },
  vocals: { hash: 'vocalsSha256', backend: 'vocalsStorageBackend', key: 'vocalsStorageKey' },
}

const playlistFields = ['name', 'description', 'createdAt', 'updatedAt'] as const
const playlistTrackFields = ['position', 'createdAt'] as const
const playEventFields = ['trackId', 'startedAt', 'updatedAt', 'endedAt', 'listenedSeconds', 'durationSeconds', 'counted', 'completed', 'skipped', 'endReason'] as const

/** Where a file named by its hash is kept on this side, or null when it is not here. */
export type BlobResolver = (sha256: string) => Promise<{ backend: string, key: string } | null>

/** A push named files the server does not have: the device uploads them and pushes again. */
export class MissingBlobsError extends Error {
  constructor(readonly missing: string[]) {
    super(`Missing files: ${missing.join(', ')}`)
  }
}

export class InvalidOpError extends Error {}

async function queryGet<T>(query: { get: () => T | Promise<T> }): Promise<T> {
  return await query.get()
}

async function queryAll<T>(query: { all: () => T | Promise<T> }): Promise<T> {
  return await query.all()
}

async function queryRun<T>(query: { run: () => T | Promise<T> }): Promise<T> {
  return await query.run()
}

function getTrackRow(id: string): Promise<TrackRow | undefined> {
  return queryGet<TrackRow | undefined>(db.select().from(schema.tracks).where(eq(schema.tracks.id, id)))
}

function trackState(row: TrackRow): EntityState {
  const state: EntityState = {}
  for (const field of trackPlainFields) {
    state[field] = row[field]
  }
  for (const [field, columns] of Object.entries(trackFileFields)) {
    const sha256 = row[columns.hash] as string | null
    state[field] = sha256
      ? { sha256, ...(columns.contentType ? { contentType: row[columns.contentType] as string | null } : {}) }
      : null
  }
  return state
}

function pick(row: Record<string, unknown>, fields: readonly string[]): EntityState {
  return Object.fromEntries(fields.map(field => [field, row[field]]))
}

/** An entity as it is now, or null when there is none. */
export async function readEntityState(entity: SyncEntity, id: string): Promise<EntityState | null> {
  switch (entity) {
    case 'track': {
      const row = await getTrackRow(id)
      return row ? trackState(row) : null
    }
    case 'playlist': {
      const row = await queryGet<schema.Playlist | undefined>(db.select().from(schema.playlists).where(eq(schema.playlists.id, id)))
      return row ? pick(row, playlistFields) : null
    }
    case 'playlistTrack': {
      const key = splitPlaylistTrackId(id)
      if (!key) {
        return null
      }
      const row = await queryGet<schema.PlaylistTrack | undefined>(db.select().from(schema.playlistTracks).where(and(
        eq(schema.playlistTracks.playlistId, key.playlistId),
        eq(schema.playlistTracks.trackId, key.trackId),
      )))
      return row ? pick(row, playlistTrackFields) : null
    }
    case 'playEvent': {
      const row = await queryGet<schema.PlayEvent | undefined>(db.select().from(schema.playEvents).where(eq(schema.playEvents.id, id)))
      return row ? pick(row, playEventFields) : null
    }
  }
}

function only(fields: EntityState, allowed: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([field]) => allowed.includes(field)))
}

/**
 * The columns a track's synced files come to on this side. A file this side
 * lacks is reported, so that a server can ask for it; `allowMissing` (a
 * device) records it as found elsewhere instead.
 */
async function resolveTrackFiles(
  fields: EntityState,
  resolve: BlobResolver,
  missing: string[],
): Promise<Partial<TrackRow>> {
  const columns: Record<string, unknown> = {}
  for (const [field, target] of Object.entries(trackFileFields)) {
    if (!(field in fields)) {
      continue
    }
    const file = fields[field] as FileState | null
    if (target.contentType) {
      columns[target.contentType] = file?.contentType ?? null
    }
    columns[target.hash] = file?.sha256 ?? null
    if (!target.backend || !target.key) {
      continue
    }
    if (!file) {
      columns[target.backend] = null
      columns[target.key] = null
      continue
    }
    const placed = await resolve(file.sha256)
    if (!placed) {
      missing.push(file.sha256)
      continue
    }
    columns[target.backend] = placed.backend
    columns[target.key] = placed.key
  }
  return columns as Partial<TrackRow>
}

async function applyTrack(id: string, fields: EntityState, resolve: BlobResolver): Promise<void> {
  const existing = await getTrackRow(id)
  const missing: string[] = []
  const files = await resolveTrackFiles(fields, resolve, missing)
  if (missing.length > 0) {
    throw new MissingBlobsError(missing)
  }
  const plain = only(fields, trackPlainFields) as Partial<TrackRow>
  // A new cover needs its foreground mask made where masks are made.
  const coverChanged = 'cover' in fields && (fields.cover as FileState | null)?.sha256 !== existing?.coverSha256
  const maskRequest = coverChanged && config.features.coverMask && !('coverMask' in fields && fields.coverMask)
    ? { coverMaskRequestedAt: fields.cover ? Date.now() : null }
    : {}

  if (!existing) {
    if (!('audio' in fields) || !files.storageKey || typeof plain.size !== 'number' || typeof plain.filename !== 'string') {
      throw new InvalidOpError(`Track ${id} is new but its push lacks its audio`)
    }
    await queryRun(db.insert(schema.tracks).values({
      id,
      filename: plain.filename,
      storageBackend: files.storageBackend!,
      storageKey: files.storageKey,
      size: plain.size,
      createdAt: typeof plain.createdAt === 'number' ? plain.createdAt : Date.now(),
      ...plain,
      ...files,
      ...maskRequest,
    } as TrackRow))
    await recordChange('track', id)
    return
  }

  const update = { ...plain, ...files, ...maskRequest }
  if (Object.keys(update).length === 0) {
    return
  }
  await queryRun(db.update(schema.tracks).set(update).where(eq(schema.tracks.id, id)))
  await recordChange('track', id, { fields: Object.keys(fields) })
  // Files the track no longer points at go, unless another track keeps them.
  await deleteUnreferencedObjects(trackObjectRefs(existing))
}

async function deleteTrack(id: string): Promise<void> {
  const existing = await getTrackRow(id)
  if (!existing) {
    return
  }
  await removeTrackFromAllPlaylists(id)
  await deletePlayEventsForTrack(id)
  await deleteTrackRecord(id)
  await deleteUnreferencedObjects(trackObjectRefs(existing))
}

async function applyPlaylist(id: string, fields: EntityState): Promise<void> {
  const values = only(fields, playlistFields) as Partial<schema.Playlist>
  const existing = await queryGet(db.select({ id: schema.playlists.id }).from(schema.playlists).where(eq(schema.playlists.id, id)))
  if (!existing) {
    if (typeof values.name !== 'string') {
      throw new InvalidOpError(`Playlist ${id} is new but its push lacks a name`)
    }
    const now = Date.now()
    await queryRun(db.insert(schema.playlists).values({ id, description: null, createdAt: now, updatedAt: now, ...values, name: values.name }))
    await recordChange('playlist', id)
    return
  }
  if (Object.keys(values).length > 0) {
    await queryRun(db.update(schema.playlists).set(values).where(eq(schema.playlists.id, id)))
    await recordChange('playlist', id, { fields: Object.keys(values) })
  }
}

async function applyPlaylistTrack(id: string, fields: EntityState): Promise<void> {
  const key = splitPlaylistTrackId(id)
  if (!key) {
    throw new InvalidOpError(`Not a playlist entry: ${id}`)
  }
  const values = only(fields, playlistTrackFields) as Partial<schema.PlaylistTrack>
  const where = and(eq(schema.playlistTracks.playlistId, key.playlistId), eq(schema.playlistTracks.trackId, key.trackId))
  const existing = await queryGet(db.select().from(schema.playlistTracks).where(where))
  if (!existing) {
    await queryRun(db.insert(schema.playlistTracks).values({
      ...key,
      position: typeof values.position === 'number' ? values.position : 0,
      createdAt: typeof values.createdAt === 'number' ? values.createdAt : Date.now(),
    }))
    await recordChange('playlistTrack', id)
    return
  }
  if (Object.keys(values).length > 0) {
    await queryRun(db.update(schema.playlistTracks).set(values).where(where))
    await recordChange('playlistTrack', playlistTrackId(key.playlistId, key.trackId), { fields: Object.keys(values) })
  }
}

/**
 * A listening session only grows, wherever it is reported: what was listened
 * to is never taken back. So two versions of one session merge into the most
 * of each, and the track's counts are recomputed from its sessions.
 */
async function applyPlayEvent(id: string, fields: EntityState): Promise<void> {
  const incoming = only(fields, playEventFields) as Partial<schema.PlayEvent>
  const existing = await queryGet<schema.PlayEvent | undefined>(db.select().from(schema.playEvents).where(eq(schema.playEvents.id, id)))
  const trackId = existing?.trackId ?? incoming.trackId
  if (typeof trackId !== 'string' || typeof (existing?.startedAt ?? incoming.startedAt) !== 'number') {
    throw new InvalidOpError(`Listening session ${id} is new but its push lacks its track or start`)
  }
  const max = (a: number | null | undefined, b: number | null | undefined) => Math.max(a ?? 0, b ?? 0)
  const counted = max(existing?.counted, incoming.counted)
  const merged: schema.PlayEvent = {
    id,
    trackId,
    startedAt: Math.min(existing?.startedAt ?? Number.POSITIVE_INFINITY, incoming.startedAt ?? Number.POSITIVE_INFINITY),
    updatedAt: max(existing?.updatedAt, incoming.updatedAt),
    endedAt: existing?.endedAt ?? incoming.endedAt ?? null,
    listenedSeconds: max(existing?.listenedSeconds, incoming.listenedSeconds),
    durationSeconds: existing?.durationSeconds ?? incoming.durationSeconds ?? null,
    counted,
    completed: max(existing?.completed, incoming.completed),
    // A skip means the track was left before it counted.
    skipped: counted ? 0 : max(existing?.skipped, incoming.skipped),
    endReason: existing?.endReason ?? incoming.endReason ?? null,
  }
  await queryRun(db.insert(schema.playEvents).values(merged).onConflictDoUpdate({ target: schema.playEvents.id, set: merged }))
  await recordChange('playEvent', id)
  await refreshTrackPlayStats(trackId)
}

async function deletePlayEvent(id: string): Promise<void> {
  const existing = await queryGet<schema.PlayEvent | undefined>(db.select().from(schema.playEvents).where(eq(schema.playEvents.id, id)))
  if (!existing) {
    return
  }
  await queryRun(db.delete(schema.playEvents).where(eq(schema.playEvents.id, id)))
  await recordChange('playEvent', id, { deleted: true })
  await refreshTrackPlayStats(existing.trackId)
}

/** Writes an entity's fields, creating it when it is new. */
export async function applyUpsert(entity: SyncEntity, id: string, fields: EntityState, resolve: BlobResolver): Promise<void> {
  switch (entity) {
    case 'track': {
      return applyTrack(id, fields, resolve)
    }
    case 'playlist': {
      return applyPlaylist(id, fields)
    }
    case 'playlistTrack': {
      return applyPlaylistTrack(id, fields)
    }
    case 'playEvent': {
      return applyPlayEvent(id, fields)
    }
  }
}

/** Removes an entity, and what goes with it (a track's entries, sessions and files). */
export async function applyDelete(entity: SyncEntity, id: string): Promise<void> {
  switch (entity) {
    case 'track': {
      return deleteTrack(id)
    }
    case 'playlist': {
      return deletePlaylist(id)
    }
    case 'playlistTrack': {
      const key = splitPlaylistTrackId(id)
      if (key) {
        await removeTrackFromPlaylist(key.playlistId, key.trackId)
      }
      return
    }
    case 'playEvent': {
      return deletePlayEvent(id)
    }
  }
}

/**
 * Where a file named by its hash is stored here, if any track keeps it: its
 * audio, cover, thumbnail or vocal analysis.
 */
export async function findTrackFile(sha256: string): Promise<{ backend: string, key: string, contentType: string | null } | null> {
  const t = schema.tracks
  const row = await queryGet<TrackRow | undefined>(db.select().from(t).where(or(
    eq(t.audioSha256, sha256),
    eq(t.coverSha256, sha256),
    eq(t.coverThumbSha256, sha256),
    eq(t.vocalsSha256, sha256),
    eq(t.coverMaskSha256, sha256),
  )).limit(1))
  if (!row) {
    return null
  }
  for (const [field, columns] of Object.entries(trackFileFields)) {
    if (row[columns.hash] !== sha256) {
      continue
    }
    if (field === 'coverMask') {
      const ref = trackObjectRefs(row).find(ref => ref.role === 'coverMask')
      if (ref) {
        return { backend: ref.backend, key: ref.key, contentType: 'image/png' }
      }
      continue
    }
    const backend = row[columns.backend!] as string | null
    const key = row[columns.key!] as string | null
    if (backend && key) {
      const contentType = field === 'audio' ? row.contentType : columns.contentType ? row[columns.contentType] as string | null : null
      return { backend, key, contentType: contentType ?? null }
    }
  }
  return null
}

/** Every track's id, for a device that starts syncing a library it already has. */
export async function listAllEntityIds(): Promise<Array<{ entity: SyncEntity, id: string }>> {
  const trackRows = await queryAll<Array<{ id: string }>>(db.select({ id: schema.tracks.id }).from(schema.tracks))
  const playlistRows = await queryAll<Array<{ id: string }>>(db.select({ id: schema.playlists.id }).from(schema.playlists))
  const entryRows = await queryAll<Array<{ playlistId: string, trackId: string }>>(db.select({ playlistId: schema.playlistTracks.playlistId, trackId: schema.playlistTracks.trackId }).from(schema.playlistTracks))
  const eventRows = await queryAll<Array<{ id: string }>>(db.select({ id: schema.playEvents.id }).from(schema.playEvents))
  return [
    ...trackRows.map(row => ({ entity: 'track' as const, id: row.id })),
    ...playlistRows.map(row => ({ entity: 'playlist' as const, id: row.id })),
    ...entryRows.map(row => ({ entity: 'playlistTrack' as const, id: playlistTrackId(row.playlistId, row.trackId) })),
    ...eventRows.map(row => ({ entity: 'playEvent' as const, id: row.id })),
  ]
}

export { type SyncEntity } from './changeLog.js'
