import type { SyncEntity } from './changeLog.js'
import type { BlobResolver, EntityState } from './entities.js'
import { Readable } from 'node:stream'
import { asc, eq, gt, sql } from 'drizzle-orm'
import { Hono } from 'hono'
import { z } from 'zod'
import { config } from '../config.js'
import { __db as db } from '../db/index.js'
import * as schema from '../db/schema.js'
import { parseRangeHeader } from '../httpRange.js'
import {
  BlobHashMismatchError,
  blobKey,
  BlobTooLargeError,
  getStoredObject,
  isSha256,
  statStoredObject,
  storeBlob,
} from '../storage.js'
import { applyDelete, applyUpsert, findTrackFile, InvalidOpError, MissingBlobsError, readEntityState, syncEntities } from './entities.js'

// The server's side of sync (see docs/plans/phase-2-sync.md):
// - GET  /sync/changes  what changed after a cursor, as each entity is now;
// - POST /sync/ops      a device's changes, applied in order, each once;
// - HEAD|GET|PUT /sync/blobs/:sha256  files by hash.
// Mounted behind full authentication.

const MAX_PAGE = 1000
const DEFAULT_PAGE = 500
const MAX_BLOB_BYTES = 2 * 1024 * 1024 * 1024
/** How long a server remembers an applied operation, so a retried push applies once. */
const APPLIED_OP_TTL_MS = 30 * 24 * 60 * 60 * 1000

async function queryAll<T>(query: { all: () => T | Promise<T> }): Promise<T> {
  return await query.all()
}

async function queryGet<T>(query: { get: () => T | Promise<T> }): Promise<T> {
  return await query.get()
}

async function queryRun<T>(query: { run: () => T | Promise<T> }): Promise<T> {
  return await query.run()
}

/** Where the server keeps a file named by its hash: a track's, or one a device uploaded. */
export const resolveServerBlob: BlobResolver = async (sha256) => {
  const found = await findTrackFile(sha256)
  if (found) {
    return { backend: found.backend, key: found.key }
  }
  const uploaded = { backend: config.storage.backend, key: blobKey(sha256) }
  return await statStoredObject(uploaded) ? uploaded : null
}

async function latestSeq(): Promise<number> {
  const row = await queryGet<{ seq: number | null } | undefined>(db.select({ seq: sql<number | null>`max(${schema.changes.seq})` }).from(schema.changes))
  return Number(row?.seq ?? 0)
}

const opSchema = z.object({
  id: z.string().min(1).max(128),
  entity: z.enum(syncEntities as [SyncEntity, ...SyncEntity[]]),
  entityId: z.string().min(1).max(256),
  deleted: z.boolean().optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
})

const pushSchema = z.object({
  ops: z.array(opSchema).max(500),
})

export type SyncOp = z.infer<typeof opSchema>

export interface OpResult {
  id: string
  status: 'applied' | 'duplicate' | 'invalid'
  message?: string
}

/**
 * Applies a device's operations in order. One naming a file the server lacks
 * stops the run there, reporting what is missing; the device uploads it and
 * pushes the rest again (those already applied are recognised by their ids).
 */
export async function applyOps(ops: SyncOp[], resolve: BlobResolver = resolveServerBlob): Promise<{ results: OpResult[], missing: string[] }> {
  const results: OpResult[] = []
  for (const op of ops) {
    const seen = await queryGet(db.select().from(schema.appliedOps).where(eq(schema.appliedOps.opId, op.id)))
    if (seen) {
      results.push({ id: op.id, status: 'duplicate' })
      continue
    }
    try {
      await (op.deleted ? applyDelete(op.entity, op.entityId) : applyUpsert(op.entity, op.entityId, (op.fields ?? {}) as EntityState, resolve))
      results.push({ id: op.id, status: 'applied' })
    }
    catch (error) {
      if (error instanceof MissingBlobsError) {
        return { results, missing: error.missing }
      }
      if (!(error instanceof InvalidOpError)) {
        throw error
      }
      // An operation that can never apply is acknowledged as such, so it does
      // not block the device's queue forever.
      results.push({ id: op.id, status: 'invalid', message: error.message })
    }
    await queryRun(db.insert(schema.appliedOps).values({ opId: op.id, appliedAt: Date.now() }).onConflictDoNothing())
  }
  await queryRun(db.delete(schema.appliedOps).where(sql`${schema.appliedOps.appliedAt} < ${Date.now() - APPLIED_OP_TTL_MS}`))
  return { results, missing: [] }
}

export const syncApi = new Hono()

syncApi.get('/changes', async (c) => {
  const since = Math.max(0, Number(c.req.query('since') ?? 0) || 0)
  const limit = Math.min(MAX_PAGE, Math.max(1, Number(c.req.query('limit') ?? DEFAULT_PAGE) || DEFAULT_PAGE))
  const rows = await queryAll<schema.Change[]>(db.select().from(schema.changes)
    .where(gt(schema.changes.seq, since))
    .orderBy(asc(schema.changes.seq))
    .limit(limit + 1))
  const page = rows.slice(0, limit)
  const changes = await Promise.all(page.map(async (row) => {
    const state = row.deleted ? null : await readEntityState(row.entity as SyncEntity, row.entityId)
    return { seq: row.seq, entity: row.entity, id: row.entityId, deleted: state === null, state }
  }))
  return c.json({
    changes,
    cursor: page.at(-1)?.seq ?? since,
    hasMore: rows.length > limit,
  })
})

syncApi.post('/ops', async (c) => {
  const parsed = pushSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json({ message: 'Invalid push', issues: parsed.error.issues }, 400)
  }
  const { results, missing } = await applyOps(parsed.data.ops)
  return c.json({ results, missing, seq: await latestSeq() })
})

async function findBlob(sha256: string) {
  const ref = await resolveServerBlob(sha256)
  if (!ref) {
    return null
  }
  const stats = await statStoredObject(ref)
  if (!stats) {
    return null
  }
  const known = await findTrackFile(sha256)
  return { ref, size: stats.size, contentType: known?.contentType ?? stats.contentType }
}

syncApi.on('HEAD', '/blobs/:sha256', async (c) => {
  const sha256 = c.req.param('sha256')
  if (!isSha256(sha256)) {
    return c.body(null, 400)
  }
  const blob = await findBlob(sha256)
  return blob ? c.body(null, 200, { 'Content-Length': String(blob.size) }) : c.body(null, 404)
})

syncApi.get('/blobs/:sha256', async (c) => {
  const sha256 = c.req.param('sha256')
  if (!isSha256(sha256)) {
    return c.json({ message: 'Not a sha256' }, 400)
  }
  const blob = await findBlob(sha256)
  if (!blob) {
    return c.json({ message: 'No such file' }, 404)
  }
  const rangeHeader = c.req.header('range') ?? null
  const range = parseRangeHeader(rangeHeader, blob.size)
  if (rangeHeader && !range) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${blob.size}` } })
  }
  const object = await getStoredObject(blob.ref, range ?? undefined)
  const headers: Record<string, string> = {
    'Content-Type': blob.contentType ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    // Named by its content, a file never changes.
    'Cache-Control': 'private, max-age=31536000, immutable',
    'Content-Length': String(range ? range.end - range.start + 1 : blob.size),
  }
  if (range) {
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${blob.size}`
  }
  return new Response(Readable.toWeb(object.body) as unknown as ReadableStream, { status: range ? 206 : 200, headers })
})

syncApi.put('/blobs/:sha256', async (c) => {
  const sha256 = c.req.param('sha256')
  if (!isSha256(sha256)) {
    return c.json({ message: 'Not a sha256' }, 400)
  }
  if (await findBlob(sha256)) {
    return c.body(null, 200)
  }
  const body = c.req.raw.body
  if (!body) {
    return c.json({ message: 'Missing body' }, 400)
  }
  try {
    await storeBlob(sha256, Readable.fromWeb(body as never), MAX_BLOB_BYTES, c.req.header('content-type') ?? null)
  }
  catch (error) {
    if (error instanceof BlobHashMismatchError) {
      return c.json({ message: error.message }, 422)
    }
    if (error instanceof BlobTooLargeError) {
      return c.json({ message: error.message }, 413)
    }
    throw error
  }
  return c.body(null, 201)
})

/**
 * A device's own view of its syncing, for its settings: where it stands, and
 * a round started on request. Mounted at /sync-client of the device's API.
 */
export const syncClientApi = new Hono()

syncClientApi.get('/status', async (c) => {
  const { getSyncStatus } = await import('./client.js')
  return c.json({ syncing: config.sync !== null, origin: config.sync?.origin ?? null, ...(await getSyncStatus()) })
})

syncClientApi.post('/run', async (c) => {
  if (!config.sync) {
    return c.json({ message: 'This library does not sync with a server' }, 409)
  }
  const { requestSyncNow } = await import('./client.js')
  requestSyncNow()
  return c.body(null, 202)
})

const pinSchema = z.object({
  entity: z.enum(['track', 'playlist']),
  id: z.string().min(1).max(128),
  pinned: z.boolean(),
})

syncClientApi.get('/pins', async (c) => {
  const { listPins } = await import('./files.js')
  return c.json(await listPins())
})

syncClientApi.put('/pins', async (c) => {
  const parsed = pinSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json({ message: 'Invalid pin' }, 400)
  }
  const { setPin, downloadPinnedAudio, enforceCacheLimit } = await import('./files.js')
  await setPin(parsed.data.entity, parsed.data.id, parsed.data.pinned)
  // Kept right away rather than at the next round; unpinned audio may now
  // have to make room.
  void downloadPinnedAudio().then(enforceCacheLimit).catch((error: unknown) => {
    console.warn(`Could not keep pinned audio: ${error instanceof Error ? error.message : String(error)}`)
  })
  return c.body(null, 204)
})

syncClientApi.get('/cache', async (c) => {
  const { getCacheLimit, getCacheUsage } = await import('./files.js')
  return c.json({ limitBytes: await getCacheLimit(), ...(await getCacheUsage()) })
})

syncClientApi.put('/cache', async (c) => {
  const parsed = z.object({ limitBytes: z.number().int().min(0) }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json({ message: 'Invalid limit' }, 400)
  }
  const { setCacheLimit, enforceCacheLimit } = await import('./files.js')
  await setCacheLimit(parsed.data.limitBytes)
  await enforceCacheLimit()
  return c.body(null, 204)
})
