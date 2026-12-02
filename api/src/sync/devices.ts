import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { and, desc, eq, isNull } from 'drizzle-orm'
import { __db as db } from '../db/index.js'
import * as schema from '../db/schema.js'

// A device that syncs signs in once with the server's SECRET_KEY and gets a
// token of its own, which it sends as `Authorization: Bearer`. The server keeps
// only the token's hash, and each device can be revoked without touching the
// others or the browser's session.

/** How often a device's last-seen time is written, at most. */
const LAST_SEEN_RESOLUTION_MS = 60_000

async function queryGet<T>(query: { get: () => T | Promise<T> }): Promise<T> {
  return await query.get()
}

async function queryAll<T>(query: { all: () => T | Promise<T> }): Promise<T> {
  return await query.all()
}

async function queryRun<T>(query: { run: () => T | Promise<T> }): Promise<T> {
  return await query.run()
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

export interface DeviceSummary {
  id: string
  name: string
  createdAt: number
  lastSeenAt: number | null
}

/** Registers a device; the token is returned once and never stored. */
export async function createDevice(name: string): Promise<{ id: string, token: string }> {
  const id = randomUUID()
  const token = randomBytes(32).toString('base64url')
  await queryRun(db.insert(schema.devices).values({
    id,
    name: name.trim().slice(0, 100) || 'Device',
    tokenHash: hashToken(token),
    createdAt: Date.now(),
    lastSeenAt: null,
    revokedAt: null,
  }))
  return { id, token }
}

/** The device a token belongs to, unless it was revoked. */
export async function findDeviceByToken(token: string): Promise<schema.Device | null> {
  const device = await queryGet<schema.Device | undefined>(db.select().from(schema.devices).where(and(
    eq(schema.devices.tokenHash, hashToken(token)),
    isNull(schema.devices.revokedAt),
  )))
  if (!device) {
    return null
  }
  const now = Date.now()
  if (!device.lastSeenAt || now - device.lastSeenAt > LAST_SEEN_RESOLUTION_MS) {
    await queryRun(db.update(schema.devices).set({ lastSeenAt: now }).where(eq(schema.devices.id, device.id)))
  }
  return device
}

export async function listDevices(): Promise<DeviceSummary[]> {
  const rows = await queryAll<schema.Device[]>(db.select().from(schema.devices)
    .where(isNull(schema.devices.revokedAt))
    .orderBy(desc(schema.devices.createdAt)))
  return rows.map(({ id, name, createdAt, lastSeenAt }) => ({ id, name, createdAt, lastSeenAt }))
}

/** Revokes a device's token. Returns false when there is no such device. */
export async function revokeDevice(id: string): Promise<boolean> {
  const result = await queryRun<{ changes?: number, meta?: { changes?: number } }>(db.update(schema.devices)
    .set({ revokedAt: Date.now() })
    .where(and(eq(schema.devices.id, id), isNull(schema.devices.revokedAt))))
  return Number(result.changes ?? result.meta?.changes ?? 0) > 0
}
