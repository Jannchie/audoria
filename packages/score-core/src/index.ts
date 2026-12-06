// Sheet music as Audoria keeps it, shared by the server and the app. A score is one source,
// which may hold several parts; each part can be drawn as staff, tab or numbered notation
// (简谱), all views of the same notes. Nothing here loads alphaTab: reading a source with it is
// in `@audoria/score-core/alphatab`, so the app can import this without pulling it in.

export const scoreFormats = ['alphatex', 'musicxml', 'file'] as const
/** `alphatex` and `musicxml` are text as written; `file` is base64 of a file alphaTab reads. */
export type ScoreFormat = typeof scoreFormats[number]

export const scoreViews = ['score', 'tabs', 'numbered', 'slash'] as const
export type ScoreView = typeof scoreViews[number]

/** Sources are text; a binary file goes in as base64, about a third larger than the file. */
export const SCORE_SOURCE_MAX = 4_000_000

/** What the user set for one part of a score. */
export interface ScorePart {
  /** The part's position in the source, from 0. */
  index: number
  /** Shown instead of the name the source gives the part. */
  label?: string
  /** Views shown by default; left out, the source's own. */
  views?: ScoreView[]
  hidden?: boolean
}

/** Pins a point of the score to a time in the track; times between follow the score's tempo. */
export interface ScoreSyncPoint {
  bar: number
  /** Where in the bar, from 0 (its start) to 1. */
  position: number
  /** Which time the bar is played, for repeats; 0 the first. */
  occurrence: number
  /** Where it falls in the track's audio, in milliseconds. */
  ms: number
}

/** A part as the source has it. */
export interface ScorePartInfo {
  index: number
  name: string
  /** Fretted with a tuning, so it can be shown as tab. */
  stringed: boolean
  /** The views the source draws the part in. */
  sourceViews: ScoreView[]
}

/** Parts by index, one each, with empty settings left out; the last setting of a part wins. */
export function normalizeParts(parts: readonly ScorePart[]): ScorePart[] {
  const byIndex = new Map<number, ScorePart>()
  for (const part of parts) {
    const kept: ScorePart = { index: part.index }
    if (part.label) {
      kept.label = part.label
    }
    if (part.views?.length) {
      kept.views = part.views
    }
    if (part.hidden) {
      kept.hidden = true
    }
    byIndex.set(part.index, kept)
  }
  return [...byIndex.values()].sort((a, b) => a.index - b.index)
}

/** Sync points in playing order, one per point of the score; the first of any duplicate is kept. */
export function normalizeSync(points: readonly ScoreSyncPoint[]): ScoreSyncPoint[] {
  const seen = new Set<string>()
  return [...points]
    .sort((a, b) => a.ms - b.ms)
    .filter((point) => {
      const key = syncKey(point)
      if (seen.has(key)) {
        return false
      }
      seen.add(key)
      return true
    })
}

function syncKey(point: Omit<ScoreSyncPoint, 'ms'>): string {
  return `${point.bar}/${point.occurrence}/${point.position}`
}

/** The sync points with one point of the score pinned to a time, replacing any pin it had. */
export function withSyncPoint(points: readonly ScoreSyncPoint[], point: ScoreSyncPoint): ScoreSyncPoint[] {
  const key = syncKey(point)
  return normalizeSync([...points.filter(item => syncKey(item) !== key), point])
}

/** A part's setting, or an empty one. */
export function partSetting(parts: readonly ScorePart[], index: number): ScorePart {
  return parts.find(part => part.index === index) ?? { index }
}

/** The parts with one part's setting changed. */
export function withPartSetting(parts: readonly ScorePart[], index: number, change: Partial<Omit<ScorePart, 'index'>>): ScorePart[] {
  return normalizeParts([...parts, { ...partSetting(parts, index), ...change, index }])
}

/** The ways a part can be drawn, in the order they are offered; tab only for a fretted part. */
export function viewsFor(stringed: boolean | undefined): ScoreView[] {
  return stringed ? ['numbered', 'score', 'tabs'] : ['numbered', 'score']
}

/** The views with one turned on or off, in the order they are offered; null if none would be left. */
export function toggledViews(current: readonly ScoreView[], view: ScoreView): ScoreView[] | null {
  const next = current.includes(view) ? current.filter(item => item !== view) : [...current, view]
  const ordered = viewsFor(true).filter(item => next.includes(item))
  return ordered.length > 0 ? ordered : null
}

/** How a part opens: the views chosen for it, else the source's own. */
export function partViews(setting: ScorePart | undefined, info: ScorePartInfo | undefined): ScoreView[] {
  return setting?.views ?? info?.sourceViews ?? ['score']
}
