import { eq } from 'drizzle-orm'
import { config } from '../config.js'
import { __db as db } from '../db/index.js'
import { queryGet, queryRun } from '../db/query.js'
import * as schema from '../db/schema.js'

// Small values a device that syncs keeps between runs, by name.

export type SyncStateKey = 'clientId' | 'identity' | 'pushedSeq' | 'pullCursor' | 'enqueuedExisting' | 'cacheLimitBytes'

export async function readState(key: SyncStateKey): Promise<string | null> {
  const row = await queryGet<{ value: string } | undefined>(db.select({ value: schema.syncState.value }).from(schema.syncState).where(eq(schema.syncState.key, key)))
  return row?.value ?? null
}

export async function readNumber(key: SyncStateKey): Promise<number> {
  return Number(await readState(key) ?? 0) || 0
}

export async function writeState(key: SyncStateKey, value: string): Promise<void> {
  await queryRun(db.insert(schema.syncState).values({ key, value }).onConflictDoUpdate({ target: schema.syncState.key, set: { value } }))
}

export async function deleteState(key: SyncStateKey): Promise<void> {
  await queryRun(db.delete(schema.syncState).where(eq(schema.syncState.key, key)))
}

/**
 * The last of this device's changes the server has: those after it are still
 * to push. A server never pushes, so there it is always 0, read from nowhere.
 */
export async function readPushedSeq(): Promise<number> {
  return config.sync ? readNumber('pushedSeq') : 0
}
