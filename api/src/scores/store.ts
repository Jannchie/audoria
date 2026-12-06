import type { ScoreFormat, ScorePart, ScoreSyncPoint } from '@audoria/score-core'
import type { TrackScoreRow } from '../db/schema.js'
import { randomUUID } from 'node:crypto'
import { normalizeParts, normalizeSync } from '@audoria/score-core'
import { inspectScore } from '@audoria/score-core/alphatab'
import { asc, eq, getTableColumns, max } from 'drizzle-orm'
import { __db as db } from '../db/index.js'
import { queryAll, queryGet, queryRun } from '../db/query.js'
import * as schema from '../db/schema.js'
import { recordChange } from '../sync/changeLog.js'

// A track's scores, read and written. A source is read with alphaTab before it is kept, so one
// that won't draw is turned away (ScoreParseError). Every write is recorded for sync, as tracks are.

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

function scoreFromRow<Row extends Omit<TrackScoreRow, 'source'>>(row: Row): Omit<Row, 'format' | 'parts' | 'sync'> & TrackScoreInfo {
  return {
    ...row,
    format: row.format as ScoreFormat,
    parts: JSON.parse(row.parts) as ScorePart[],
    sync: JSON.parse(row.sync) as ScoreSyncPoint[],
  }
}

const t = schema.trackScores
const { source: _source, ...infoColumns } = getTableColumns(t)
const byOrder = [asc(t.sortOrder), asc(t.createdAt)]

/** A track's scores without their sources, in the order they are listed. */
export async function listTrackScores(trackId: string): Promise<TrackScoreInfo[]> {
  const rows = await queryAll<Array<Omit<TrackScoreRow, 'source'>>>(db.select(infoColumns).from(t).where(eq(t.trackId, trackId)).orderBy(...byOrder))
  return rows.map(scoreFromRow)
}

/** A track's scores with their sources, in the order they are listed. */
export async function listTrackScoresWithSources(trackId: string): Promise<TrackScore[]> {
  const rows = await queryAll<TrackScoreRow[]>(db.select().from(t).where(eq(t.trackId, trackId)).orderBy(...byOrder))
  return rows.map(scoreFromRow)
}

/** The track a score belongs to, without reading its source. */
export async function scoreTrackId(id: string): Promise<string | undefined> {
  const row = await queryGet<{ trackId: string } | undefined>(db.select({ trackId: t.trackId }).from(t).where(eq(t.id, id)))
  return row?.trackId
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
  inspectScore(input.format, input.source)
  const last = await queryGet<{ value: number | null } | undefined>(db.select({ value: max(t.sortOrder) }).from(t).where(eq(t.trackId, trackId)))
  const now = Date.now()
  const row: TrackScoreRow = {
    id: randomUUID(),
    trackId,
    name: input.name,
    format: input.format,
    source: input.source,
    parts: JSON.stringify(normalizeParts(input.parts ?? [])),
    sync: JSON.stringify(normalizeSync(input.sync ?? [])),
    sortOrder: (last?.value ?? -1) + 1,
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
  const current = await queryGet<TrackScoreRow | undefined>(db.select().from(t).where(eq(t.id, id)))
  if (!current) {
    return undefined
  }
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
  if (Object.keys(values).length === 0) {
    return scoreFromRow(current)
  }
  if (values.source !== undefined || values.format !== undefined) {
    inspectScore((values.format ?? current.format) as ScoreFormat, values.source ?? current.source)
  }
  values.updatedAt = Date.now()
  await queryRun(db.update(t).set(values).where(eq(t.id, id)))
  await recordChange('score', id, { fields: Object.keys(values) })
  return scoreFromRow({ ...current, ...values })
}

/**
 * Writes a score as another device sent it: whole when it is new, field by field otherwise, the
 * last write of each field winning. Its parts and sync points are kept in order as any write's
 * are; its source was checked where it was written. False when a new score lacks what it needs.
 */
export async function writeSyncedScore(id: string, fields: Partial<TrackScoreRow>): Promise<boolean> {
  const values = { ...fields }
  if (typeof values.parts === 'string') {
    values.parts = JSON.stringify(normalizeParts(JSON.parse(values.parts) as ScorePart[]))
  }
  if (typeof values.sync === 'string') {
    values.sync = JSON.stringify(normalizeSync(JSON.parse(values.sync) as ScoreSyncPoint[]))
  }
  if (await scoreTrackId(id) === undefined) {
    const { trackId, name, format, source } = values
    if (typeof trackId !== 'string' || typeof name !== 'string' || typeof format !== 'string' || typeof source !== 'string') {
      return false
    }
    const now = Date.now()
    await queryRun(db.insert(t).values({ parts: '[]', sync: '[]', sortOrder: 0, createdAt: now, updatedAt: now, ...values, id, trackId, name, format, source }))
    await recordChange('score', id)
    return true
  }
  if (Object.keys(values).length > 0) {
    await queryRun(db.update(t).set(values).where(eq(t.id, id)))
    await recordChange('score', id, { fields: Object.keys(values) })
  }
  return true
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
