import type { ScoreFormat, ScorePartInfo, ScoreSyncPoint, ScoreView } from './index.js'
import * as alphaTab from '@coderline/alphatab'

// Reading a score's source with alphaTab, the same way on the server (to turn away a source that
// won't draw, with alphaTab's own account of where it goes wrong) and in the app (to draw it).

// alphaTab logs every failed parse to the console; the error carries all of it.
alphaTab.Logger.logLevel = alphaTab.LogLevel.None

export class ScoreParseError extends Error {}

interface Diagnostic {
  message: string
  start?: { line: number, col: number }
}

const SHOWN_DIAGNOSTICS = 5

/** alphaTex errors list each problem with where it is; others have only their message. */
function describe(error: unknown): string {
  const cause = (error as { cause?: Record<string, { items?: Diagnostic[] } | undefined> }).cause
  const items = cause
    ? [cause.lexerDiagnostics, cause.parserDiagnostics, cause.semanticDiagnostics].flatMap(bag => bag?.items ?? [])
    : []
  if (items.length === 0) {
    return error instanceof Error ? error.message : String(error)
  }
  const lines = items.slice(0, SHOWN_DIAGNOSTICS).map(item => `${item.start ? `${item.start.line}:${item.start.col} ` : ''}${item.message.slice(0, 200)}`)
  if (items.length > SHOWN_DIAGNOSTICS) {
    lines.push(`…and ${items.length - SHOWN_DIAGNOSTICS} more`)
  }
  return lines.join('\n')
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index)
  }
  return bytes
}

function read(format: ScoreFormat, source: string, settings: alphaTab.Settings): alphaTab.model.Score {
  switch (format) {
    case 'alphatex': {
      return alphaTab.importer.ScoreLoader.loadAlphaTex(source, settings)
    }
    case 'musicxml': {
      return alphaTab.importer.ScoreLoader.loadScoreFromBytes(new TextEncoder().encode(source), settings)
    }
    case 'file': {
      const bytes = base64ToBytes(source)
      if (bytes.length === 0) {
        throw new ScoreParseError('The file is empty')
      }
      return alphaTab.importer.ScoreLoader.loadScoreFromBytes(bytes, settings)
    }
  }
}

/** Reads a source; throws ScoreParseError saying what is wrong when alphaTab can't, or it has no notes. */
export function loadScore(format: ScoreFormat, source: string, settings: alphaTab.Settings = new alphaTab.Settings()): alphaTab.model.Score {
  let score: alphaTab.model.Score
  try {
    score = read(format, source, settings)
  }
  catch (error) {
    throw error instanceof ScoreParseError ? error : new ScoreParseError(describe(error))
  }
  if (score.tracks.length === 0 || score.masterBars.length === 0) {
    throw new ScoreParseError('The score has no notes')
  }
  return score
}

function sourceViewsOf(staff: alphaTab.model.Staff): ScoreView[] {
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

/** The parts a score holds, as its source has them. */
export function scoreParts(score: alphaTab.model.Score): ScorePartInfo[] {
  return score.tracks.map(track => ({
    index: track.index,
    name: track.name || track.shortName || `#${track.index + 1}`,
    stringed: track.staves.some(staff => staff.isStringed),
    sourceViews: sourceViewsOf(track.staves[0]),
  }))
}

/** Reads a source's parts; throws ScoreParseError when alphaTab can't read it. */
export function inspectScore(format: ScoreFormat, source: string): ScorePartInfo[] {
  return scoreParts(loadScore(format, source))
}

/** Sets which views a part's staves draw in; tab only where there are strings, and never none. */
export function showViews(track: alphaTab.model.Track, views: readonly ScoreView[]): void {
  for (const staff of track.staves) {
    const possible = views.filter(view => view !== 'tabs' || staff.isStringed)
    const shown = possible.length > 0 ? possible : ['score']
    staff.showStandardNotation = shown.includes('score')
    staff.showTablature = shown.includes('tabs')
    staff.showNumbered = shown.includes('numbered')
    staff.showSlash = shown.includes('slash')
  }
}

/** Puts a score in time with the track's audio. */
export function applySync(score: alphaTab.model.Score, points: readonly ScoreSyncPoint[]): void {
  score.applyFlatSyncPoints(points.map(point => ({
    barIndex: point.bar,
    barPosition: point.position,
    barOccurence: point.occurrence,
    millisecondOffset: point.ms,
  })))
}

/**
 * The score written out as AlphaTex, to edit as text. Some of what a Guitar Pro file holds
 * may not survive; the user decides, seeing the result.
 */
export function toAlphaTex(format: ScoreFormat, source: string): string {
  const settings = new alphaTab.Settings()
  return new alphaTab.exporter.AlphaTexExporter().exportToString(loadScore(format, source, settings), settings)
}

export * as alphaTab from '@coderline/alphatab'
