import type { ScoreFormat, ScoreView } from '../../api/types.gen'
import * as alphaTab from '@coderline/alphatab'

// Reading a score's source into alphaTab's model, and what the player needs to know of its
// parts. Imported only from the lazily loaded score components, so alphaTab stays out of the
// main bundle.

export interface ScorePartInfo {
  index: number
  name: string
  /** Fretted with a tuning, so it can be shown as tab. */
  stringed: boolean
  /** The views the source draws the part in. */
  sourceViews: ScoreView[]
}

interface Diagnostic {
  message: string
  start?: { line: number, col: number }
}

/** alphaTex errors list each problem with where it is; others have only their message. */
function describe(error: unknown): string {
  const cause = (error as { cause?: Record<string, { items?: Diagnostic[] } | undefined> }).cause
  const items = cause
    ? [cause.lexerDiagnostics, cause.parserDiagnostics, cause.semanticDiagnostics].flatMap(bag => bag?.items ?? [])
    : []
  if (items.length > 0) {
    return items.slice(0, 5).map(item => `${item.start ? `${item.start.line}:${item.start.col} ` : ''}${item.message.slice(0, 200)}`).join('\n')
  }
  return error instanceof Error ? error.message : String(error)
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

/** Reads a source; throws an Error saying what is wrong when alphaTab can't. */
export function loadScore(format: ScoreFormat, source: string, settings: alphaTab.Settings = new alphaTab.Settings()): alphaTab.model.Score {
  try {
    switch (format) {
      case 'alphatex': {
        return alphaTab.importer.ScoreLoader.loadAlphaTex(source, settings)
      }
      case 'musicxml': {
        return alphaTab.importer.ScoreLoader.loadScoreFromBytes(new TextEncoder().encode(source), settings)
      }
      case 'file': {
        return alphaTab.importer.ScoreLoader.loadScoreFromBytes(base64ToBytes(source), settings)
      }
    }
  }
  catch (error) {
    throw new Error(describe(error))
  }
}

/**
 * The score written out as AlphaTex, to edit as text. Some of what a Guitar Pro file holds
 * may not survive; the user decides, seeing the result.
 */
export function toAlphaTex(format: ScoreFormat, source: string): string {
  const settings = new alphaTab.Settings()
  return new alphaTab.exporter.AlphaTexExporter().exportToString(loadScore(format, source, settings), settings)
}

function viewsOf(staff: alphaTab.model.Staff): ScoreView[] {
  const views: ScoreView[] = []
  if (staff.showStandardNotation) {
    views.push('score')
  }
  if (staff.showTablature && staff.isStringed) {
    views.push('tabs')
  }
  if (staff.showNumbered) {
    views.push('numbered')
  }
  if (staff.showSlash) {
    views.push('slash')
  }
  return views.length > 0 ? views : ['score']
}

export function describeParts(score: alphaTab.model.Score): ScorePartInfo[] {
  return score.tracks.map(track => ({
    index: track.index,
    name: track.name || track.shortName || `#${track.index + 1}`,
    stringed: track.staves.some(staff => staff.isStringed),
    sourceViews: viewsOf(track.staves[0]),
  }))
}

/** The views a staff can be drawn in: tab needs strings, and something must be drawn. */
export function staffViews(staff: alphaTab.model.Staff, views: ScoreView[]): ScoreView[] {
  const possible = views.filter(view => view !== 'tabs' || staff.isStringed)
  return possible.length > 0 ? possible : ['score']
}
