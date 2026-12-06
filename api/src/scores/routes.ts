import type { TrackScore, TrackScoreInfo } from './store.js'
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { getTrackById } from '../db/index.js'
import { inspectScore, ScoreParseError } from './inspect.js'
import { ScoreCreateSchema, ScoreInfoSchema, ScoreSchema, ScoreUpdateSchema } from './schema.js'
import { createTrackScore, deleteTrackScore, getTrackScore, listTrackScores, updateTrackScore } from './store.js'

// A track's scores: listed without their sources, fetched one at a time, and written whole or
// field by field. A source is read with alphaTab before it is kept, so one that won't draw is
// turned away with the reason.

export const scoresApi = new OpenAPIHono()

const ErrorSchema = z.object({ message: z.string() })
const errorResponse = (description: string) => ({ description, content: { 'application/json': { schema: ErrorSchema } } })
const trackParams = z.object({ id: z.string().min(1) })
const scoreParams = z.object({ id: z.string().min(1), scoreId: z.string().min(1) })

function infoResponse(score: TrackScoreInfo) {
  return {
    id: score.id,
    trackId: score.trackId,
    name: score.name,
    format: score.format,
    parts: score.parts,
    sync: score.sync,
    sortOrder: score.sortOrder,
    createdAt: new Date(score.createdAt).toISOString(),
    updatedAt: new Date(score.updatedAt).toISOString(),
  }
}

function scoreResponse(score: TrackScore) {
  return { ...infoResponse(score), source: score.source }
}

/** The score, when it is one of the track's. */
async function findScore(trackId: string, scoreId: string): Promise<TrackScore | undefined> {
  const score = await getTrackScore(scoreId)
  return score?.trackId === trackId ? score : undefined
}

const listRoute = createRoute({
  method: 'get',
  path: '/music/{id}/scores',
  summary: 'List a track\'s scores, without their sources',
  request: { params: trackParams },
  responses: {
    200: { description: 'The scores, in order', content: { 'application/json': { schema: z.object({ scores: z.array(ScoreInfoSchema) }) } } },
    404: errorResponse('Not found'),
  },
})

scoresApi.openapi(listRoute, async (c) => {
  const { id } = c.req.valid('param')
  if (!await getTrackById(id)) {
    return c.json({ message: 'Music not found' }, 404)
  }
  const scores = await listTrackScores(id)
  return c.json({ scores: scores.map(infoResponse) }, 200)
})

const getRoute = createRoute({
  method: 'get',
  path: '/music/{id}/scores/{scoreId}',
  summary: 'Get a score with its source',
  request: { params: scoreParams },
  responses: {
    200: { description: 'The score', content: { 'application/json': { schema: ScoreSchema } } },
    404: errorResponse('Not found'),
  },
})

scoresApi.openapi(getRoute, async (c) => {
  const { id, scoreId } = c.req.valid('param')
  const score = await findScore(id, scoreId)
  if (!score) {
    return c.json({ message: 'Score not found' }, 404)
  }
  return c.json(scoreResponse(score), 200)
})

const createScoreRoute = createRoute({
  method: 'post',
  path: '/music/{id}/scores',
  summary: 'Add a score to a track',
  request: { params: trackParams, body: { content: { 'application/json': { schema: ScoreCreateSchema } } } },
  responses: {
    201: { description: 'Added', content: { 'application/json': { schema: ScoreSchema } } },
    400: errorResponse('A source alphaTab cannot read'),
    404: errorResponse('Not found'),
  },
})

scoresApi.openapi(createScoreRoute, async (c) => {
  const { id } = c.req.valid('param')
  const input = c.req.valid('json')
  if (!await getTrackById(id)) {
    return c.json({ message: 'Music not found' }, 404)
  }
  try {
    inspectScore(input.format, input.source)
  }
  catch (error) {
    if (error instanceof ScoreParseError) {
      return c.json({ message: error.message }, 400)
    }
    throw error
  }
  return c.json(scoreResponse(await createTrackScore(id, input)), 201)
})

const updateScoreRoute = createRoute({
  method: 'patch',
  path: '/music/{id}/scores/{scoreId}',
  summary: 'Change a score',
  description: 'Fields left out stay as they are. A new source is read with alphaTab first, in the format given or the score\'s own.',
  request: { params: scoreParams, body: { content: { 'application/json': { schema: ScoreUpdateSchema } } } },
  responses: {
    200: { description: 'Changed', content: { 'application/json': { schema: ScoreSchema } } },
    400: errorResponse('A source alphaTab cannot read'),
    404: errorResponse('Not found'),
  },
})

scoresApi.openapi(updateScoreRoute, async (c) => {
  const { id, scoreId } = c.req.valid('param')
  const patch = c.req.valid('json')
  const score = await findScore(id, scoreId)
  if (!score) {
    return c.json({ message: 'Score not found' }, 404)
  }
  if (patch.source !== undefined || patch.format !== undefined) {
    try {
      inspectScore(patch.format ?? score.format, patch.source ?? score.source)
    }
    catch (error) {
      if (error instanceof ScoreParseError) {
        return c.json({ message: error.message }, 400)
      }
      throw error
    }
  }
  const updated = await updateTrackScore(scoreId, patch)
  if (!updated) {
    return c.json({ message: 'Score not found' }, 404)
  }
  return c.json(scoreResponse(updated), 200)
})

const deleteScoreRoute = createRoute({
  method: 'delete',
  path: '/music/{id}/scores/{scoreId}',
  summary: 'Remove a score',
  request: { params: scoreParams },
  responses: {
    204: { description: 'Removed' },
    404: errorResponse('Not found'),
  },
})

scoresApi.openapi(deleteScoreRoute, async (c) => {
  const { id, scoreId } = c.req.valid('param')
  if (!await findScore(id, scoreId)) {
    return c.json({ message: 'Score not found' }, 404)
  }
  await deleteTrackScore(scoreId)
  return c.body(null, 204)
})
