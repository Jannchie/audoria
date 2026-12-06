import type { TrackRow } from '../db/schema.js'
import type { SyncEntity } from './fields.js'
import { and, eq, or } from 'drizzle-orm'
import { config } from '../config.js'
import {
  __db as db,
  deletePlaylist,
  deleteTrackRecord,
  getTrackRowById,
  removeTrackFromAllPlaylists,
  removeTrackFromPlaylist,
} from '../db/index.js'
import { deletePlayEventsForTrack, refreshTrackPlayStats } from '../db/playStats.js'
import { queryAll, queryGet, queryRun } from '../db/query.js'
import * as schema from '../db/schema.js'
import { deleteTrackScores } from '../scores/store.js'
import { deleteUnreferencedObjects, trackObjectRefs } from '../storage.js'
import { playlistTrackId, recordChange, splitPlaylistTrackId } from './changeLog.js'
import { trackFileFields, trackPlainFields } from './fields.js'

// What an entity looks like on the wire, and how one is written from it. The
// same code applies a device's push on the server and a server's changes on
// the device; they differ only in where a file named by its hash is found
// (see BlobResolver).

/** A file as synced: its hash, and the type to serve it with where that is kept. */
export interface FileState {
  sha256: string
  contentType?: string | null
}

export type EntityState = Record<string, unknown>

const playlistFields = ['name', 'description', 'createdAt', 'updatedAt'] as const
const playlistTrackFields = ['position', 'createdAt'] as const
const playEventFields = ['trackId', 'startedAt', 'updatedAt', 'endedAt', 'listenedSeconds', 'durationSeconds', 'counted', 'completed', 'skipped', 'endReason'] as const
const scoreFields = ['trackId', 'name', 'format', 'source', 'parts', 'sync', 'sortOrder', 'createdAt', 'updatedAt'] as const

/** Where a file named by its hash is kept on this side, or null when it is not here. */
export type BlobResolver = (sha256: string) => Promise<{ backend: string, key: string } | null>

/** A push named files the server does not have: the device uploads them and pushes again. */
export class MissingBlobsError extends Error {
  constructor(readonly missing: string[]) {
    super(`Missing files: ${missing.join(', ')}`)
  }
}

export class InvalidOpError extends Error {}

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
      const row = await getTrackRowById(id)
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
    case 'score': {
      const row = await queryGet<schema.TrackScoreRow | undefined>(db.select().from(schema.trackScores).where(eq(schema.trackScores.id, id)))
      return row ? pick(row, scoreFields) : null
    }
  }
}

function only(fields: EntityState, allowed: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([field]) => allowed.includes(field)))
}

/**
 * The columns a track's synced files come to on this side. A file the
 * resolver cannot place is reported in `missing`: a server asks the device
 * for it, a device's resolver always places it (on the server, at worst).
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
  const existing = await getTrackRowById(id)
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
  const replaced = trackObjectRefs(existing).filter(ref => ref.role in fields
    && (fields[ref.role] as FileState | null)?.sha256 !== existing[trackFileFields[ref.role].hash])
  await deleteUnreferencedObjects(replaced)
}

async function deleteTrack(id: string): Promise<void> {
  const existing = await getTrackRowById(id)
  if (!existing) {
    return
  }
  await removeTrackFromAllPlaylists(id)
  await deletePlayEventsForTrack(id)
  await deleteTrackScores(id)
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

/** A score is written whole or field by field, the last write of each field winning. */
async function applyScore(id: string, fields: EntityState): Promise<void> {
  const values = only(fields, scoreFields) as Partial<schema.TrackScoreRow>
  const existing = await queryGet(db.select({ id: schema.trackScores.id }).from(schema.trackScores).where(eq(schema.trackScores.id, id)))
  if (!existing) {
    if (typeof values.trackId !== 'string' || typeof values.name !== 'string' || typeof values.format !== 'string' || typeof values.source !== 'string') {
      throw new InvalidOpError(`Score ${id} is new but its push lacks its track, name or source`)
    }
    const now = Date.now()
    await queryRun(db.insert(schema.trackScores).values({
      parts: '[]',
      sync: '[]',
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
      ...values,
      id,
      trackId: values.trackId,
      name: values.name,
      format: values.format,
      source: values.source,
    }))
    await recordChange('score', id)
    return
  }
  if (Object.keys(values).length > 0) {
    await queryRun(db.update(schema.trackScores).set(values).where(eq(schema.trackScores.id, id)))
    await recordChange('score', id, { fields: Object.keys(values) })
  }
}

async function deleteScore(id: string): Promise<void> {
  await queryRun(db.delete(schema.trackScores).where(eq(schema.trackScores.id, id)))
  await recordChange('score', id, { deleted: true })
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
    case 'score': {
      return applyScore(id, fields)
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
    case 'score': {
      return deleteScore(id)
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
  const ref = row && trackObjectRefs(row).find(ref => row[trackFileFields[ref.role].hash] === sha256)
  if (!row || !ref) {
    return null
  }
  const typeColumn = ref.role === 'audio' ? 'contentType' : trackFileFields[ref.role].contentType
  const contentType = ref.role === 'coverMask' ? 'image/png' : typeColumn ? row[typeColumn] as string | null : null
  return { backend: ref.backend, key: ref.key, contentType }
}

/** Every track's id, for a device that starts syncing a library it already has. */
export async function listAllEntityIds(): Promise<Array<{ entity: SyncEntity, id: string }>> {
  const trackRows = await queryAll<Array<{ id: string }>>(db.select({ id: schema.tracks.id }).from(schema.tracks))
  const playlistRows = await queryAll<Array<{ id: string }>>(db.select({ id: schema.playlists.id }).from(schema.playlists))
  const entryRows = await queryAll<Array<{ playlistId: string, trackId: string }>>(db.select({ playlistId: schema.playlistTracks.playlistId, trackId: schema.playlistTracks.trackId }).from(schema.playlistTracks))
  const eventRows = await queryAll<Array<{ id: string }>>(db.select({ id: schema.playEvents.id }).from(schema.playEvents))
  const scoreRows = await queryAll<Array<{ id: string }>>(db.select({ id: schema.trackScores.id }).from(schema.trackScores))
  return [
    ...trackRows.map(row => ({ entity: 'track' as const, id: row.id })),
    ...playlistRows.map(row => ({ entity: 'playlist' as const, id: row.id })),
    ...entryRows.map(row => ({ entity: 'playlistTrack' as const, id: playlistTrackId(row.playlistId, row.trackId) })),
    ...eventRows.map(row => ({ entity: 'playEvent' as const, id: row.id })),
    ...scoreRows.map(row => ({ entity: 'score' as const, id: row.id })),
  ]
}

/**
 * Logs, whole, every entity that has no change logged: what a server held
 * before it kept a change log, which no device could otherwise pull. Returns
 * how many it logged; once all are, it logs none.
 */
export async function logUnloggedEntities(): Promise<number> {
  const logged = await queryAll<Array<{ entity: string, entityId: string }>>(db.select({ entity: schema.changes.entity, entityId: schema.changes.entityId }).from(schema.changes))
  const known = new Set(logged.map(row => `${row.entity} ${row.entityId}`))
  let count = 0
  for (const { entity, id } of await listAllEntityIds()) {
    if (!known.has(`${entity} ${id}`)) {
      await recordChange(entity, id)
      count += 1
    }
  }
  return count
}
