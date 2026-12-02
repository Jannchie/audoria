import type { TrackRow } from '../db/schema.js'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { and, asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { config } from '../config.js'
import { __db as db } from '../db/index.js'
import * as schema from '../db/schema.js'
import { deleteUnreferencedObjects, getStoredObject, putLocalObject } from '../storage.js'

// On a device that syncs, which of the server's files are kept here:
// - covers, thumbnails and cover masks: all of them, being small;
// - audio: what was played lately, up to the cache limit, and what is pinned
//   for offline use (a track, or every track of a playlist).
// Where a file is kept is this device's own business: none of this is logged
// as a change or synced.

const DEFAULT_CACHE_LIMIT_BYTES = 10 * 1024 * 1024 * 1024
/** How often playing a cached track updates its last use, at most. */
const LAST_USED_RESOLUTION_MS = 60_000

async function queryAll<T>(query: { all: () => T | Promise<T> }): Promise<T> {
  return await query.all()
}

async function queryGet<T>(query: { get: () => T | Promise<T> }): Promise<T> {
  return await query.get()
}

async function queryRun<T>(query: { run: () => T | Promise<T> }): Promise<T> {
  return await query.run()
}

// ── Pins ──

export type PinEntity = 'track' | 'playlist'

export async function setPin(entity: PinEntity, id: string, pinned: boolean): Promise<void> {
  const where = and(eq(schema.offlinePins.entity, entity), eq(schema.offlinePins.entityId, id))
  await (pinned ? queryRun(db.insert(schema.offlinePins).values({ entity, entityId: id, pinnedAt: Date.now() }).onConflictDoNothing()) : queryRun(db.delete(schema.offlinePins).where(where)))
}

export async function listPins(): Promise<{ tracks: string[], playlists: string[] }> {
  const rows = await queryAll<schema.InferPin[]>(db.select().from(schema.offlinePins))
  return {
    tracks: rows.filter(row => row.entity === 'track').map(row => row.entityId),
    playlists: rows.filter(row => row.entity === 'playlist').map(row => row.entityId),
  }
}

/** Tracks kept for offline use: pinned themselves, or in a pinned playlist. */
async function pinnedTrackIds(): Promise<Set<string>> {
  const pins = await listPins()
  const ids = new Set(pins.tracks)
  if (pins.playlists.length > 0) {
    const entries = await queryAll<Array<{ trackId: string }>>(db.select({ trackId: schema.playlistTracks.trackId })
      .from(schema.playlistTracks)
      .where(inArray(schema.playlistTracks.playlistId, pins.playlists)))
    for (const entry of entries) {
      ids.add(entry.trackId)
    }
  }
  return ids
}

// ── Downloading ──

async function fetchVerified(sha256: string): Promise<Buffer> {
  const object = await getStoredObject({ backend: 'remote', key: sha256 })
  const chunks: Buffer[] = []
  const hash = createHash('sha256')
  for await (const chunk of object.body) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    hash.update(buffer)
    chunks.push(buffer)
  }
  if (hash.digest('hex') !== sha256) {
    throw new Error(`The server's file ${sha256} did not match its hash`)
  }
  return Buffer.concat(chunks)
}

function getTrackRow(id: string): Promise<TrackRow | undefined> {
  return queryGet<TrackRow | undefined>(db.select().from(schema.tracks).where(eq(schema.tracks.id, id)))
}

const caching = new Map<string, Promise<void>>()

/** Downloads a track's audio from the server and keeps it here, once at a time per track. */
export function cacheTrackAudio(trackId: string): Promise<void> {
  const running = caching.get(trackId)
  if (running) {
    return running
  }
  const task = (async () => {
    const track = await getTrackRow(trackId)
    if (!track || track.storageBackend !== 'remote' || !track.audioSha256) {
      return
    }
    const sha256 = track.audioSha256
    const body = await fetchVerified(sha256)
    const key = `music/${track.id}-${track.filename}`
    await putLocalObject(key, Readable.from([body]), track.contentType, body.byteLength)
    // Only if the track still points at what was fetched: a pull may have
    // given it another file meanwhile.
    await queryRun(db.update(schema.tracks)
      .set({ storageBackend: 'fs', storageKey: key })
      .where(and(eq(schema.tracks.id, trackId), eq(schema.tracks.audioSha256, sha256), eq(schema.tracks.storageBackend, 'remote'))))
    const now = Date.now()
    await queryRun(db.insert(schema.audioCache).values({ trackId, size: body.byteLength, cachedAt: now, lastUsedAt: now })
      .onConflictDoUpdate({ target: schema.audioCache.trackId, set: { size: body.byteLength, lastUsedAt: now } }))
  })().finally(() => caching.delete(trackId))
  caching.set(trackId, task)
  return task
}

const lastNoted = new Map<string, number>()

/**
 * Called as a track's audio is served for playing: audio only the server has
 * is fetched in the background to be kept, and cached audio counts as used.
 */
export function noteTrackPlayed(track: Pick<TrackRow, 'id' | 'storageBackend'>): void {
  if (!config.sync) {
    return
  }
  if (track.storageBackend === 'remote') {
    void cacheTrackAudio(track.id).then(enforceCacheLimit).catch((error: unknown) => {
      console.warn(`Could not keep ${track.id} for offline: ${error instanceof Error ? error.message : String(error)}`)
    })
    return
  }
  const now = Date.now()
  if (now - (lastNoted.get(track.id) ?? 0) < LAST_USED_RESOLUTION_MS) {
    return
  }
  lastNoted.set(track.id, now)
  void queryRun(db.update(schema.audioCache).set({ lastUsedAt: now }).where(eq(schema.audioCache.trackId, track.id)))
}

/**
 * Keeps every cover, thumbnail and mask here, so lists look right offline.
 * The mask goes first: it is found next to the cover once the cover is local.
 */
export async function downloadSmallAssets(): Promise<void> {
  const tracks = await queryAll<TrackRow[]>(db.select().from(schema.tracks).where(or(
    eq(schema.tracks.coverStorageBackend, 'remote'),
    eq(schema.tracks.coverThumbStorageBackend, 'remote'),
  )))
  for (const track of tracks) {
    try {
      const update: Partial<TrackRow> = {}
      if (track.coverStorageBackend === 'remote' && track.coverSha256) {
        if (track.coverMaskSha256) {
          await putLocalObject(`covers/${track.id}/mask-v1.png`, Readable.from([await fetchVerified(track.coverMaskSha256)]), 'image/png')
        }
        const key = `covers/${track.id}/cover.webp`
        await putLocalObject(key, Readable.from([await fetchVerified(track.coverSha256)]), track.coverContentType)
        Object.assign(update, { coverStorageBackend: 'fs', coverStorageKey: key })
      }
      if (track.coverThumbStorageBackend === 'remote' && track.coverThumbSha256) {
        const key = `covers/${track.id}/thumb.webp`
        await putLocalObject(key, Readable.from([await fetchVerified(track.coverThumbSha256)]), track.coverThumbContentType)
        Object.assign(update, { coverThumbStorageBackend: 'fs', coverThumbStorageKey: key })
      }
      if (Object.keys(update).length > 0) {
        await queryRun(db.update(schema.tracks).set(update).where(and(
          eq(schema.tracks.id, track.id),
          eq(sql`coalesce(${schema.tracks.coverSha256}, '')`, track.coverSha256 ?? ''),
        )))
      }
    }
    catch (error) {
      console.warn(`Could not keep the cover of ${track.id}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

/** Fetches the audio of every pinned track that only the server has. */
export async function downloadPinnedAudio(): Promise<void> {
  const pinned = [...await pinnedTrackIds()]
  if (pinned.length === 0) {
    return
  }
  const remote = await queryAll<Array<{ id: string }>>(db.select({ id: schema.tracks.id }).from(schema.tracks).where(and(
    inArray(schema.tracks.id, pinned),
    eq(schema.tracks.storageBackend, 'remote'),
    isNotNull(schema.tracks.audioSha256),
  )))
  for (const { id } of remote) {
    try {
      await cacheTrackAudio(id)
    }
    catch (error) {
      console.warn(`Could not keep ${id} for offline: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

// ── Cache limit ──

export async function getCacheLimit(): Promise<number> {
  const row = await queryGet<{ value: string } | undefined>(db.select({ value: schema.syncState.value }).from(schema.syncState).where(eq(schema.syncState.key, 'cacheLimitBytes')))
  const value = Number(row?.value)
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_CACHE_LIMIT_BYTES
}

export async function setCacheLimit(bytes: number): Promise<void> {
  const value = String(Math.max(0, Math.round(bytes)))
  await queryRun(db.insert(schema.syncState).values({ key: 'cacheLimitBytes', value })
    .onConflictDoUpdate({ target: schema.syncState.key, set: { value } }))
}

/** How much cached audio there is, pinned and not. */
export async function getCacheUsage(): Promise<{ pinnedBytes: number, cachedBytes: number }> {
  const pinned = await pinnedTrackIds()
  const rows = await queryAll<schema.AudioCacheEntry[]>(db.select().from(schema.audioCache))
  let pinnedBytes = 0
  let cachedBytes = 0
  for (const row of rows) {
    if (pinned.has(row.trackId)) {
      pinnedBytes += row.size
    }
    else {
      cachedBytes += row.size
    }
  }
  return { pinnedBytes, cachedBytes }
}

/**
 * Gives cached audio back to the server, least recently played first, until
 * what is not pinned fits the limit. The tracks stay, playable online.
 */
export async function enforceCacheLimit(): Promise<void> {
  const rows = await queryAll<schema.AudioCacheEntry[]>(db.select().from(schema.audioCache).orderBy(asc(schema.audioCache.lastUsedAt)))
  const pinned = await pinnedTrackIds()
  const limit = await getCacheLimit()
  const entries: Array<schema.AudioCacheEntry & { track: TrackRow }> = []
  for (const row of rows) {
    const track = await getTrackRow(row.trackId)
    // Gone, or given another file by a pull: no longer cached here.
    if (!track || track.storageBackend === 'remote' || !track.audioSha256) {
      await queryRun(db.delete(schema.audioCache).where(eq(schema.audioCache.trackId, row.trackId)))
      continue
    }
    entries.push({ ...row, track })
  }
  let used = entries.filter(entry => !pinned.has(entry.trackId)).reduce((sum, entry) => sum + entry.size, 0)
  for (const entry of entries) {
    if (used <= limit) {
      return
    }
    if (pinned.has(entry.trackId)) {
      continue
    }
    const { track } = entry
    const local = { backend: track.storageBackend, key: track.storageKey }
    await queryRun(db.update(schema.tracks)
      .set({ storageBackend: 'remote', storageKey: track.audioSha256! })
      .where(eq(schema.tracks.id, track.id)))
    await deleteUnreferencedObjects([{ ...local, backend: local.backend as 'fs', role: 'audio' }])
    await queryRun(db.delete(schema.audioCache).where(eq(schema.audioCache.trackId, track.id)))
    used -= entry.size
  }
}

/** What a device does with files after each sync round. */
export async function afterSyncRound(): Promise<void> {
  await downloadSmallAssets()
  await downloadPinnedAudio()
  await enforceCacheLimit()
}
