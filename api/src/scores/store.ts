import type { TrackScoreRow } from '../db/schema.js'
import type { ScoreFormat, ScorePart, ScoreSyncPoint } from './schema.js'
import { randomUUID } from 'node:crypto'
import { asc, eq } from 'drizzle-orm'
import { __db as db } from '../db/index.js'
import { queryAll, queryGet, queryRun } from '../db/query.js'
import * as schema from '../db/schema.js'
import { recordChange } from '../sync/changeLog.js'
import { normalizeParts, normalizeSync } from './schema.js'

// A track's scores, read and written. Every write is recorded for sync, as tracks are.

export interface TrackScore {
  id: string
  trackId: string
  name: string
  format: ScoreFormat
  source: string
  parts: ScorePart[]
  sync: ScoreSyncPoint[]
  sortOrder: number
  createdAt: number
  updatedAt: number
}

export type TrackScoreInfo = Omit<TrackScore, 'source'>

export function scoreFromRow(row: TrackScoreRow): TrackScore {
  return {
    ...row,
    format: row.format as ScoreFormat,
    parts: JSON.parse(row.parts) as ScorePart[],
    sync: JSON.parse(row.sync) as ScoreSyncPoint[],
  }
}

const t = schema.trackScores
const { source: _source, ...infoColumns } = {
  id: t.id,
  trackId: t.trackId,
  name: t.name,
  format: t.format,
  source: t.source,
  parts: t.parts,
  sync: t.sync,
  sortOrder: t.sortOrder,
  createdAt: t.createdAt,
  updatedAt: t.updatedAt,
}

/** A track's scores without their sources, in the order they are listed. */
export async function listTrackScores(trackId: string): Promise<TrackScoreInfo[]> {
  const rows = await queryAll<Array<Omit<TrackScoreRow, 'source'>>>(db.select(infoColumns).from(t).where(eq(t.trackId, trackId)).orderBy(asc(t.sortOrder), asc(t.createdAt)))
  return rows.map(row => ({
    ...row,
    format: row.format as ScoreFormat,
    parts: JSON.parse(row.parts) as ScorePart[],
    sync: JSON.parse(row.sync) as ScoreSyncPoint[],
  }))
}

export async function getTrackScore(id: string): Promise<TrackScore | undefined> {
  const row = await queryGet<TrackScoreRow | undefined>(db.select().from(t).where(eq(t.id, id)))
  return row ? scoreFromRow(row) : undefined
}

export async function createTrackScore(trackId: string, input: {
  name: string
  format: ScoreFormat
  source: string
  parts?: ScorePart[]
  sync?: ScoreSyncPoint[]
}): Promise<TrackScore> {
  const existing = await listTrackScores(trackId)
  const now = Date.now()
  const row: TrackScoreRow = {
    id: randomUUID(),
    trackId,
    name: input.name,
    format: input.format,
    source: input.source,
    parts: JSON.stringify(normalizeParts(input.parts ?? [])),
    sync: JSON.stringify(normalizeSync(input.sync ?? [])),
    sortOrder: Math.max(-1, ...existing.map(score => score.sortOrder)) + 1,
    createdAt: now,
    updatedAt: now,
  }
  await queryRun(db.insert(t).values(row))
  await recordChange('score', row.id)
  return scoreFromRow(row)
}

export async function updateTrackScore(id: string, patch: {
  name?: string
  format?: ScoreFormat
  source?: string
  parts?: ScorePart[]
  sync?: ScoreSyncPoint[]
  sortOrder?: number
}): Promise<TrackScore | undefined> {
  const values: Partial<TrackScoreRow> = {}
  if (patch.name !== undefined) {
    values.name = patch.name
  }
  if (patch.format !== undefined) {
    values.format = patch.format
  }
  if (patch.source !== undefined) {
    values.source = patch.source
  }
  if (patch.parts !== undefined) {
    values.parts = JSON.stringify(normalizeParts(patch.parts))
  }
  if (patch.sync !== undefined) {
    values.sync = JSON.stringify(normalizeSync(patch.sync))
  }
  if (patch.sortOrder !== undefined) {
    values.sortOrder = patch.sortOrder
  }
  if (Object.keys(values).length > 0) {
    values.updatedAt = Date.now()
    await queryRun(db.update(t).set(values).where(eq(t.id, id)))
    await recordChange('score', id, { fields: Object.keys(values) })
  }
  return getTrackScore(id)
}

export async function deleteTrackScore(id: string): Promise<void> {
  await queryRun(db.delete(t).where(eq(t.id, id)))
  await recordChange('score', id, { deleted: true })
}

/** Removes a track's scores along with the track. */
export async function deleteTrackScores(trackId: string): Promise<void> {
  const rows = await queryAll<Array<{ id: string }>>(db.select({ id: t.id }).from(t).where(eq(t.trackId, trackId)))
  for (const row of rows) {
    await deleteTrackScore(row.id)
  }
}
