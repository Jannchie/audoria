import { AsyncLocalStorage } from 'node:async_hooks'
import { and, eq } from 'drizzle-orm'
import { __db as db } from '../db/index.js'
import * as schema from '../db/schema.js'

// Every write to what devices sync goes through recordChange, which keeps the
// latest change of each entity in `changes`. A server hands these out in
// order (GET /sync/changes); a device that syncs pushes the ones it made.
//
// Writes that apply what a device pulled from its server run inside
// `applyingRemoteChanges`, which records nothing: the server already has them,
// and recording them would push them straight back.

/** What devices sync. A playlist entry's id is `<playlistId>/<trackId>`. */
export type SyncEntity = 'track' | 'playlist' | 'playlistTrack' | 'playEvent'

const remote = new AsyncLocalStorage<true>()

/** Runs `apply` without recording its writes as changes of this device's own. */
export function applyingRemoteChanges<T>(apply: () => Promise<T>): Promise<T> {
  return remote.run(true, apply)
}

export function playlistTrackId(playlistId: string, trackId: string): string {
  return `${playlistId}/${trackId}`
}

export function splitPlaylistTrackId(id: string): { playlistId: string, trackId: string } | null {
  const [playlistId, trackId, ...rest] = id.split('/')
  return playlistId && trackId && rest.length === 0 ? { playlistId, trackId } : null
}

async function queryRun<T>(query: { run: () => T | Promise<T> }): Promise<T> {
  return await query.run()
}

async function queryGet<T>(query: { get: () => T | Promise<T> }): Promise<T> {
  return await query.get()
}

/**
 * Records that an entity changed: which fields (for an update), all of it (a
 * new entity, `fields` left out), or that it is gone. Fields recorded earlier
 * and not yet superseded are kept, so a device pushing later sends them all.
 */
export async function recordChange(
  entity: SyncEntity,
  entityId: string,
  change: { fields?: readonly string[], deleted?: boolean } = {},
): Promise<void> {
  if (remote.getStore()) {
    return
  }
  const where = and(eq(schema.changes.entity, entity), eq(schema.changes.entityId, entityId))
  const previous = await queryGet<schema.Change | undefined>(db.select().from(schema.changes).where(where))

  let fields: string[] | null = null
  if (!change.deleted && change.fields) {
    // A new entity (fields null) stays whole until it is pushed; otherwise the
    // fields add up.
    const before = previous && !previous.deleted ? previous.fields : '[]'
    fields = before === null ? null : [...new Set([...JSON.parse(before) as string[], ...change.fields])]
  }

  await queryRun(db.delete(schema.changes).where(where))
  await queryRun(db.insert(schema.changes).values({
    entity,
    entityId,
    deleted: change.deleted ? 1 : 0,
    fields: fields === null ? null : JSON.stringify(fields),
    changedAt: Date.now(),
  }))
}

export async function recordChanges(
  entity: SyncEntity,
  entityIds: readonly string[],
  change: { fields?: readonly string[], deleted?: boolean } = {},
): Promise<void> {
  for (const entityId of entityIds) {
    await recordChange(entity, entityId, change)
  }
}
