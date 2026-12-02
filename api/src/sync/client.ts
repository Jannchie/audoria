import type { SyncEntity } from './changeLog.js'
import type { BlobResolver, EntityState } from './entities.js'
import type { OpResult, SyncOp } from './routes.js'
import { createHash, randomUUID } from 'node:crypto'
import { Readable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { and, asc, count, eq, gt } from 'drizzle-orm'
import { config } from '../config.js'
import { __db as db } from '../db/index.js'
import * as schema from '../db/schema.js'
import { getStoredObject } from '../storage.js'
import { applyingRemoteChanges, onChangeRecorded, recordChange } from './changeLog.js'
import { applyDelete, applyUpsert, findTrackFile, InvalidOpError, listAllEntityIds, readEntityState } from './entities.js'
import { afterSyncRound } from './files.js'
import { serverFetch, ServerUnauthorizedError } from './serverClient.js'

// A device's side of sync (see docs/plans/phase-2-sync.md). Each round pushes
// the changes made here, uploading any file the server lacks, then pulls what
// changed on the server and applies it. The server orders everything, so what
// comes back already includes this device's own changes: nothing is merged
// here. An entity changed here and not yet pushed is not overwritten by a pull;
// it goes up with the next push and comes back with the one after.

const ROUND_INTERVAL_MS = 30_000
const MAX_BACKOFF_MS = 5 * 60_000
const PUSH_BATCH = 200
const PULL_PAGE = 500

export type SyncPhase = 'idle' | 'syncing' | 'offline' | 'unauthorized' | 'error'

export interface SyncStatus {
  phase: SyncPhase
  lastSyncedAt: number | null
  /** Changes made here and not yet on the server. */
  pending: number
  lastError: string | null
  /** When changes from the server were last applied here: the pages reload their data then. */
  lastPulledAt: number | null
}

const status: SyncStatus = { phase: 'idle', lastSyncedAt: null, pending: 0, lastError: null, lastPulledAt: null }
let wake: (() => void) | null = null
let roundRunning: Promise<void> | null = null

async function queryGet<T>(query: { get: () => T | Promise<T> }): Promise<T> {
  return await query.get()
}

async function queryAll<T>(query: { all: () => T | Promise<T> }): Promise<T> {
  return await query.all()
}

async function queryRun<T>(query: { run: () => T | Promise<T> }): Promise<T> {
  return await query.run()
}

async function readState(key: string): Promise<string | null> {
  const row = await queryGet<{ value: string } | undefined>(db.select({ value: schema.syncState.value }).from(schema.syncState).where(eq(schema.syncState.key, key)))
  return row?.value ?? null
}

async function writeState(key: string, value: string): Promise<void> {
  await queryRun(db.insert(schema.syncState).values({ key, value }).onConflictDoUpdate({ target: schema.syncState.key, set: { value } }))
}

async function readNumber(key: string): Promise<number> {
  return Number(await readState(key) ?? 0) || 0
}

/** Where this device keeps a file named by its hash: its own copy, or else the server's. */
export const resolveClientBlob: BlobResolver = async (sha256) => {
  const found = await findTrackFile(sha256)
  if (found && found.backend !== 'remote') {
    return { backend: found.backend, key: found.key }
  }
  return { backend: 'remote', key: sha256 }
}

export async function getSyncStatus(): Promise<SyncStatus> {
  return { ...status, pending: await countPending() }
}

async function countPending(): Promise<number> {
  const pushed = await readNumber('pushedSeq')
  const row = await queryGet<{ n: number } | undefined>(db.select({ n: count() }).from(schema.changes).where(gt(schema.changes.seq, pushed)))
  return Number(row?.n ?? 0)
}

const CHANGE_SETTLE_MS = 2000
let settleTimer: NodeJS.Timeout | null = null

/**
 * Starts a round soon, as after a change here: a moment later, so a burst of
 * edits (a reorder writes every row) goes up together.
 */
export function requestSync(): void {
  if (settleTimer) {
    settleTimer.refresh()
    return
  }
  settleTimer = setTimeout(() => {
    settleTimer = null
    wake?.()
  }, CHANGE_SETTLE_MS)
}

/** Starts a round now, or right after the one running. */
export function requestSyncNow(): void {
  wake?.()
}

/**
 * Hands a server everything this library has, the first time it syncs with
 * that server: whole, since the server has none of it (a change logged for
 * only some fields would not create anything there).
 */
async function enqueueExistingLibrary(): Promise<void> {
  if (await readState('enqueuedExisting')) {
    return
  }
  for (const { entity, id } of await listAllEntityIds()) {
    await recordChange(entity, id)
  }
  await writeState('enqueuedExisting', '1')
}

/**
 * Starts afresh with a server (or a sign-in) this library has not synced
 * with: cursors and ids from another belong to that one.
 */
async function resetForNewServer(): Promise<void> {
  const sync = config.sync!
  const identity = `${sync.origin} ${createHash('sha256').update(sync.token).digest('hex').slice(0, 16)}`
  if (await readState('identity') === identity) {
    return
  }
  for (const key of ['clientId', 'pushedSeq', 'pullCursor', 'enqueuedExisting']) {
    await queryRun(db.delete(schema.syncState).where(eq(schema.syncState.key, key)))
  }
  await writeState('identity', identity)
}

/** Uploads a file the server lacks, from where this device keeps it. */
async function uploadFile(sha256: string): Promise<void> {
  const local = await findTrackFile(sha256)
  if (!local || local.backend === 'remote') {
    // Only the server ever had it: nothing to upload.
    return
  }
  const object = await getStoredObject(local)
  const response = await serverFetch(`/sync/blobs/${sha256}`, {
    method: 'PUT',
    headers: { 'Content-Type': local.contentType ?? 'application/octet-stream', 'Content-Length': String(object.contentLength) },
    body: Readable.toWeb(object.body) as unknown as ReadableStream,
    duplex: 'half',
  } as RequestInit)
  if (!response.ok) {
    throw new Error(`Uploading file ${sha256} failed: ${response.status}`)
  }
}

async function buildOps(rows: schema.Change[], clientId: string): Promise<Array<SyncOp & { seq: number }>> {
  const ops: Array<SyncOp & { seq: number }> = []
  for (const row of rows) {
    const id = `${clientId}:${row.seq}`
    const entity = row.entity as SyncEntity
    const state = row.deleted ? null : await readEntityState(entity, row.entityId)
    if (!state) {
      ops.push({ seq: row.seq, id, entity, entityId: row.entityId, deleted: true })
      continue
    }
    const fields: EntityState = row.fields === null
      ? state
      : Object.fromEntries((JSON.parse(row.fields) as string[]).filter(field => field in state).map(field => [field, state[field]]))
    ops.push({ seq: row.seq, id, entity, entityId: row.entityId, fields })
  }
  return ops
}

async function push(clientId: string): Promise<void> {
  while (true) {
    const pushed = await readNumber('pushedSeq')
    const rows = await queryAll<schema.Change[]>(db.select().from(schema.changes)
      .where(gt(schema.changes.seq, pushed))
      .orderBy(asc(schema.changes.seq))
      .limit(PUSH_BATCH))
    if (rows.length === 0) {
      return
    }
    const ops = await buildOps(rows, clientId)
    let results: OpResult[] = []
    // A push that names files the server lacks is answered with them; they are
    // uploaded and the push repeated (applied operations are recognised).
    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await serverFetch('/sync/ops', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ops: ops.map(({ seq: _seq, ...op }) => op) }),
      })
      if (!response.ok) {
        throw new Error(`Pushing changes failed: ${response.status}`)
      }
      const body = await response.json() as { results: OpResult[], missing: string[] }
      results = body.results
      if (body.missing.length === 0) {
        break
      }
      for (const sha256 of body.missing) {
        await uploadFile(sha256)
      }
    }
    const done = ops.slice(0, results.length)
    if (done.length === 0) {
      throw new Error('The server would not take this device’s changes')
    }
    await writeState('pushedSeq', String(done.at(-1)!.seq))
    if (done.length < ops.length) {
      throw new Error('The server is missing files this device could not upload')
    }
  }
}

interface PulledChange {
  seq: number
  entity: SyncEntity
  id: string
  deleted: boolean
  state: EntityState | null
}

async function hasUnpushedChange(entity: SyncEntity, id: string): Promise<boolean> {
  const pushed = await readNumber('pushedSeq')
  const row = await queryGet<{ seq: number } | undefined>(db.select({ seq: schema.changes.seq }).from(schema.changes)
    .where(and(eq(schema.changes.entity, entity), eq(schema.changes.entityId, id))))
  return row !== undefined && row.seq > pushed
}

async function pull(): Promise<void> {
  let cursor = await readNumber('pullCursor')
  while (true) {
    const response = await serverFetch(`/sync/changes?since=${cursor}&limit=${PULL_PAGE}`)
    if (!response.ok) {
      throw new Error(`Pulling changes failed: ${response.status}`)
    }
    const page = await response.json() as { changes: PulledChange[], cursor: number, hasMore: boolean }
    for (const change of page.changes) {
      if (await hasUnpushedChange(change.entity, change.id)) {
        continue
      }
      try {
        status.lastPulledAt = Date.now()
        await applyingRemoteChanges(async () => {
          await (change.deleted || !change.state ? applyDelete(change.entity, change.id) : applyUpsert(change.entity, change.id, change.state, resolveClientBlob))
        })
      }
      catch (error) {
        // An entity this device cannot take yet (a track whose file the server
        // has not hashed) is taken when it changes again.
        if (!(error instanceof InvalidOpError)) {
          throw error
        }
        console.warn(`Skipped ${change.entity} ${change.id}: ${error.message}`)
      }
    }
    cursor = page.cursor
    await writeState('pullCursor', String(cursor))
    if (!page.hasMore) {
      return
    }
  }
}

/** Steps run after each successful round, such as downloading files (see sync/files.ts). */
const afterRound: Array<() => Promise<void>> = []

export function onAfterSyncRound(step: () => Promise<void>): void {
  afterRound.push(step)
}

async function round(): Promise<void> {
  await resetForNewServer()
  let clientId = await readState('clientId')
  if (!clientId) {
    clientId = randomUUID()
    await writeState('clientId', clientId)
  }
  await enqueueExistingLibrary()
  await push(clientId)
  await pull()
  for (const step of afterRound) {
    await step()
  }
}

/** Runs one round now, or waits for the one already running. */
export function syncOnce(): Promise<void> {
  roundRunning ??= (async () => {
    status.phase = 'syncing'
    try {
      await round()
      status.phase = 'idle'
      status.lastSyncedAt = Date.now()
      status.lastError = null
    }
    catch (error) {
      status.lastError = error instanceof Error ? error.message : String(error)
      status.phase = error instanceof ServerUnauthorizedError
        ? 'unauthorized'
        : error instanceof TypeError ? 'offline' : 'error'
      throw error
    }
    finally {
      roundRunning = null
    }
  })()
  return roundRunning
}

/**
 * Syncs every half minute, and at once when asked (requestSync). Failures back
 * off up to five minutes; a revoked device stops until it is signed in again.
 */
export async function startSyncLoop({ signal }: { signal?: AbortSignal } = {}): Promise<void> {
  let failures = 0
  while (!signal?.aborted) {
    try {
      await syncOnce()
      failures = 0
    }
    catch (error) {
      if (error instanceof ServerUnauthorizedError) {
        return
      }
      failures += 1
      console.warn(`Sync failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    const delay = failures === 0 ? ROUND_INTERVAL_MS : Math.min(MAX_BACKOFF_MS, ROUND_INTERVAL_MS * 2 ** (failures - 1))
    const woken = new AbortController()
    wake = () => woken.abort()
    await sleep(delay, undefined, { signal: signal ? AbortSignal.any([signal, woken.signal]) : woken.signal }).catch(() => {})
    wake = null
  }
}

/** Starts syncing in this process: the loop, and a round soon after each change here. */
export function startSyncing({ signal }: { signal?: AbortSignal } = {}): Promise<void> {
  onChangeRecorded(requestSync)
  onAfterSyncRound(afterSyncRound)
  return startSyncLoop({ signal })
}
