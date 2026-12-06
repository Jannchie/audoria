import { SCORE_SOURCE_MAX, scoreFormats, scoreViews } from '@audoria/score-core'
import { z } from '@hono/zod-openapi'

// Sheet music as the API speaks it; what a score is lives in @audoria/score-core.

export const ScoreFormatSchema = z.enum(scoreFormats).openapi('ScoreFormat', {
  description: '`alphatex` and `musicxml` are text as written; `file` is base64 of a file alphaTab reads (Guitar Pro 3–8, compressed MusicXML .mxl)',
})

export const ScoreViewSchema = z.enum(scoreViews).openapi('ScoreView', {
  description: 'How a part is drawn: standard notation, guitar tab, numbered notation (简谱) or slashes',
})

export const ScorePartSchema = z.object({
  index: z.number().int().min(0).max(255).openapi({ description: 'The part\'s position in the source, from 0' }),
  label: z.string().max(100).optional().openapi({ description: 'Shown instead of the name the source gives the part' }),
  views: z.array(ScoreViewSchema).min(1).max(4).optional().openapi({ description: 'Views shown by default; left out, they follow from the instrument' }),
  hidden: z.boolean().optional(),
}).openapi('ScorePart', { description: 'What the user set for one part of a score' })

export const ScoreSyncPointSchema = z.object({
  bar: z.number().int().min(0).openapi({ description: 'Index of the bar, from 0' }),
  position: z.number().min(0).max(1).openapi({ description: 'Where in the bar, from 0 (its start) to 1' }),
  occurrence: z.number().int().min(0).openapi({ description: 'Which time the bar is played, for repeats; 0 the first' }),
  ms: z.number().int().min(0).openapi({ description: 'Where it falls in the track\'s audio, in milliseconds' }),
}).openapi('ScoreSyncPoint', { description: 'Pins a point of the score to a time in the track; times between follow the score\'s tempo' })

const partsSchema = z.array(ScorePartSchema).max(256)
const syncSchema = z.array(ScoreSyncPointSchema).max(10_000)

export const ScoreInfoSchema = z.object({
  id: z.string(),
  trackId: z.string(),
  name: z.string(),
  format: ScoreFormatSchema,
  parts: partsSchema,
  sync: syncSchema,
  sortOrder: z.number().int(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
}).openapi('ScoreInfo', { description: 'A score without its source' })

export const ScoreSchema = ScoreInfoSchema.extend({
  source: z.string(),
}).openapi('Score')

export const ScoreCreateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  format: ScoreFormatSchema,
  source: z.string().min(1).max(SCORE_SOURCE_MAX),
  parts: partsSchema.optional(),
  sync: syncSchema.optional(),
}).openapi('ScoreCreate')

export const ScoreUpdateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  format: ScoreFormatSchema.optional(),
  source: z.string().min(1).max(SCORE_SOURCE_MAX).optional(),
  parts: partsSchema.optional(),
  sync: syncSchema.optional(),
  sortOrder: z.number().int().optional(),
}).openapi('ScoreUpdate', { description: 'Fields left out stay as they are; a new source needs its format' })
