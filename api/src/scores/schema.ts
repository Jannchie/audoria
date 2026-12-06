import { z } from '@hono/zod-openapi'

// Sheet music as the API speaks it. A score is one file, which may hold several parts; each
// part can be shown as staff, tab or numbered notation (简谱), all views of the same notes.

export const scoreFormats = ['alphatex', 'musicxml', 'file'] as const
export type ScoreFormat = typeof scoreFormats[number]

export const scoreViews = ['score', 'tabs', 'numbered', 'slash'] as const
export type ScoreView = typeof scoreViews[number]

export const partRoles = ['vocal', 'piano', 'guitar', 'bass', 'drums', 'strings', 'winds', 'other'] as const

/** Sources are text; a binary file goes in as base64, about a third larger than the file. */
export const SCORE_SOURCE_MAX = 4_000_000

export const ScoreFormatSchema = z.enum(scoreFormats).openapi('ScoreFormat', {
  description: '`alphatex` and `musicxml` are text as written; `file` is base64 of a file alphaTab reads (Guitar Pro 3–8, compressed MusicXML .mxl)',
})

export const ScoreViewSchema = z.enum(scoreViews).openapi('ScoreView', {
  description: 'How a part is drawn: standard notation, guitar tab, numbered notation (简谱) or slashes',
})

export const ScorePartSchema = z.object({
  index: z.number().int().min(0).max(255).openapi({ description: 'The part\'s position in the source, from 0' }),
  label: z.string().max(100).optional().openapi({ description: 'Shown instead of the name the source gives the part' }),
  role: z.enum(partRoles).optional(),
  views: z.array(ScoreViewSchema).min(1).max(4).optional().openapi({ description: 'Views shown by default; left out, they follow from the instrument' }),
  hidden: z.boolean().optional(),
}).openapi('ScorePart', { description: 'What the user set for one part of a score' })

export const ScoreSyncPointSchema = z.object({
  bar: z.number().int().min(0).openapi({ description: 'Index of the bar, from 0' }),
  position: z.number().min(0).max(1).openapi({ description: 'Where in the bar, from 0 (its start) to 1' }),
  occurrence: z.number().int().min(0).openapi({ description: 'Which time the bar is played, for repeats; 0 the first' }),
  ms: z.number().int().min(0).openapi({ description: 'Where it falls in the track\'s audio, in milliseconds' }),
}).openapi('ScoreSyncPoint', { description: 'Pins a point of the score to a time in the track; times between follow the score\'s tempo' })

export type ScorePart = z.infer<typeof ScorePartSchema>
export type ScoreSyncPoint = z.infer<typeof ScoreSyncPointSchema>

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

/** Sync points in playing order, one per point of the score; the first of any duplicate is kept. */
export function normalizeSync(points: ScoreSyncPoint[]): ScoreSyncPoint[] {
  const seen = new Set<string>()
  return [...points]
    .sort((a, b) => a.ms - b.ms)
    .filter((point) => {
      const key = `${point.bar}/${point.occurrence}/${point.position}`
      if (seen.has(key)) {
        return false
      }
      seen.add(key)
      return true
    })
}

/** Parts by index, one each; the last setting of a part wins. */
export function normalizeParts(parts: ScorePart[]): ScorePart[] {
  const byIndex = new Map(parts.map(part => [part.index, part]))
  return [...byIndex.values()].sort((a, b) => a.index - b.index)
}
