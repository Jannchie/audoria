import type { TrackRow } from '../db/schema.js'
import { and, asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { config } from '../config.js'
import { __db as db, getTrackRowById } from '../db/index.js'
import { queryAll, queryRun } from '../db/query.js'
import * as schema from '../db/schema.js'
import { deleteUnreferencedObjects, keepServerFile, keepServerMask } from '../storage.js'
import { bumpLibraryRevision } from './revision.js'
import { readState, writeState } from './state.js'

// On a device that syncs, which of the server's files are kept here:
// - covers, thumbnails and cover masks: all of them, being small;
// - audio: what was played lately, up to the cache limit, and what is pinned
//   for offline use (a track, or every track of a playlist).
// Where a file is kept is this device's own business: none of this is logged
// as a change or synced.

const DEFAULT_CACHE_LIMIT_BYTES = 10 * 1024 * 1024 * 1024
/** How often playing a cached track updates its last use, at most. */
const LAST_USED_RESOLUTION_MS = 60_000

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

const caching = new Map<string, Promise<void>>()

/** Downloads a track's audio from the server and keeps it here, once at a time per track. */
export function cacheTrackAudio(trackId: string): Promise<void> {
  const running = caching.get(trackId)
  if (running) {
    return running
  }
  const task = (async () => {
    const track = await getTrackRowById(trackId)
    if (!track || track.storageBackend !== 'remote' || !track.audioSha256) {
      return
    }
    const sha256 = track.audioSha256
    const kept = await keepServerFile(sha256, track.contentType)
    // Only if the track still points at what was fetched: a pull may have
    // given it another file meanwhile.
    await queryRun(db.update(schema.tracks)
      .set({ storageBackend: kept.backend, storageKey: kept.key })
      .where(and(eq(schema.tracks.id, trackId), eq(schema.tracks.audioSha256, sha256), eq(schema.tracks.storageBackend, 'remote'))))
    const now = Date.now()
    await queryRun(db.insert(schema.audioCache).values({ trackId, size: kept.size, cachedAt: now, lastUsedAt: now })
      .onConflictDoUpdate({ target: schema.audioCache.trackId, set: { size: kept.size, lastUsedAt: now } }))
    bumpLibraryRevision()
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
  const t = schema.tracks
  const tracks = await queryAll<Array<Pick<TrackRow, 'id' | 'coverStorageBackend' | 'coverSha256' | 'coverContentType' | 'coverMaskSha256' | 'coverThumbStorageBackend' | 'coverThumbSha256' | 'coverThumbContentType'>>>(db.select({
    id: t.id,
    coverStorageBackend: t.coverStorageBackend,
    coverSha256: t.coverSha256,
    coverContentType: t.coverContentType,
    coverMaskSha256: t.coverMaskSha256,
    coverThumbStorageBackend: t.coverThumbStorageBackend,
    coverThumbSha256: t.coverThumbSha256,
    coverThumbContentType: t.coverThumbContentType,
  }).from(t).where(or(eq(t.coverStorageBackend, 'remote'), eq(t.coverThumbStorageBackend, 'remote'))))
  let changed = false
  for (const track of tracks) {
    try {
      const update: Partial<TrackRow> = {}
      if (track.coverStorageBackend === 'remote' && track.coverSha256) {
        // The mask has no location of its own: it is found next to the
        // cover's track (see storage.ts), so it goes there before the cover.
        if (track.coverMaskSha256) {
          await keepServerMask(track.id, track.coverMaskSha256)
        }
        const kept = await keepServerFile(track.coverSha256, track.coverContentType)
        Object.assign(update, { coverStorageBackend: kept.backend, coverStorageKey: kept.key })
      }
      if (track.coverThumbStorageBackend === 'remote' && track.coverThumbSha256) {
        const kept = await keepServerFile(track.coverThumbSha256, track.coverThumbContentType)
        Object.assign(update, { coverThumbStorageBackend: kept.backend, coverThumbStorageKey: kept.key })
      }
      if (Object.keys(update).length > 0) {
        changed = true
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
  if (changed) {
    bumpLibraryRevision()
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
  const value = Number(await readState('cacheLimitBytes'))
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_CACHE_LIMIT_BYTES
}

export async function setCacheLimit(bytes: number): Promise<void> {
  const value = String(Math.max(0, Math.round(bytes)))
  await writeState('cacheLimitBytes', value)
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
  const c = schema.audioCache
  const t = schema.tracks
  const rows = await queryAll<Array<{ trackId: string, size: number, storageBackend: string | null, storageKey: string | null, audioSha256: string | null }>>(db
    .select({ trackId: c.trackId, size: c.size, storageBackend: t.storageBackend, storageKey: t.storageKey, audioSha256: t.audioSha256 })
    .from(c)
    .leftJoin(t, eq(t.id, c.trackId))
    .orderBy(asc(c.lastUsedAt)))
  const pinned = await pinnedTrackIds()
  const limit = await getCacheLimit()
  const entries: typeof rows = []
  for (const row of rows) {
    // Gone, or given another file by a pull: no longer cached here.
    if (!row.storageBackend || row.storageBackend === 'remote' || !row.audioSha256) {
      await queryRun(db.delete(c).where(eq(c.trackId, row.trackId)))
      continue
    }
    entries.push(row)
  }
  let used = entries.filter(entry => !pinned.has(entry.trackId)).reduce((sum, entry) => sum + entry.size, 0)
  let evicted = false
  for (const entry of entries) {
    if (used <= limit) {
      break
    }
    if (pinned.has(entry.trackId)) {
      continue
    }
    await queryRun(db.update(t)
      .set({ storageBackend: 'remote', storageKey: entry.audioSha256! })
      .where(eq(t.id, entry.trackId)))
    await deleteUnreferencedObjects([{ backend: entry.storageBackend as 'fs', key: entry.storageKey!, role: 'audio' }])
    await queryRun(db.delete(c).where(eq(c.trackId, entry.trackId)))
    used -= entry.size
    evicted = true
  }
  if (evicted) {
    bumpLibraryRevision()
  }
}

/** What a device does with files after each sync round. */
export async function afterSyncRound(): Promise<void> {
  await downloadSmallAssets()
  await downloadPinnedAudio()
  await enforceCacheLimit()
}
