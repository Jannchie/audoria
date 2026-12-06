import type { ScoreFormat } from './schema.js'
import { Buffer } from 'node:buffer'
import * as alphaTab from '@coderline/alphatab'

// Reads a score as the player will, so a source that won't draw is turned away when it is
// saved, with alphaTab's own account of where it goes wrong, rather than failing in the player.

// alphaTab logs every failed parse to the console; the error carries all of it.
alphaTab.Logger.logLevel = alphaTab.LogLevel.None

export class ScoreParseError extends Error {}

export interface ScorePartInfo {
  index: number
  name: string
  /** Fretted with a tuning, so it can be shown as tab. */
  stringed: boolean
  /** General MIDI program, which says what instrument the part is for. */
  program: number
  percussion: boolean
}

export interface ScoreInfo {
  title: string
  parts: ScorePartInfo[]
  bars: number
}

interface Diagnostic {
  message: string
  start?: { line: number, col: number }
}

interface DiagnosticBag {
  items?: Diagnostic[]
}

/** alphaTex errors list each problem with where it is; others have only their message. */
function describe(error: unknown): string {
  const cause = (error as { cause?: Record<string, DiagnosticBag | undefined> }).cause
  const items = cause
    ? [cause.lexerDiagnostics, cause.parserDiagnostics, cause.semanticDiagnostics].flatMap(bag => bag?.items ?? [])
    : []
  if (items.length > 0) {
    const lines = items.slice(0, 5).map(item => `${item.start ? `${item.start.line}:${item.start.col} ` : ''}${item.message.slice(0, 200)}`)
    return items.length > 5 ? [...lines, `…and ${items.length - 5} more`].join('\n') : lines.join('\n')
  }
  return error instanceof Error ? error.message : String(error)
}

function load(format: ScoreFormat, source: string): alphaTab.model.Score {
  const settings = new alphaTab.Settings()
  switch (format) {
    case 'alphatex': {
      return alphaTab.importer.ScoreLoader.loadAlphaTex(source, settings)
    }
    case 'musicxml': {
      return alphaTab.importer.ScoreLoader.loadScoreFromBytes(new TextEncoder().encode(source), settings)
    }
    case 'file': {
      const bytes = Buffer.from(source, 'base64')
      if (bytes.length === 0) {
        throw new ScoreParseError('The file is empty, or not base64')
      }
      return alphaTab.importer.ScoreLoader.loadScoreFromBytes(new Uint8Array(bytes), settings)
    }
  }
}

/** Reads a score's parts; throws ScoreParseError when alphaTab can't read it. */
export function inspectScore(format: ScoreFormat, source: string): ScoreInfo {
  let score: alphaTab.model.Score
  try {
    score = load(format, source)
  }
  catch (error) {
    throw new ScoreParseError(describe(error))
  }
  if (score.tracks.length === 0 || score.masterBars.length === 0) {
    throw new ScoreParseError('The score has no notes')
  }
  return {
    title: score.title,
    bars: score.masterBars.length,
    parts: score.tracks.map(track => ({
      index: track.index,
      name: track.name,
      stringed: track.staves.some(staff => staff.isStringed),
      program: track.playbackInfo.program,
      percussion: track.staves.some(staff => staff.isPercussion),
    })),
  }
}
