import type { ScoreFormat, ScoreView } from '../../api/types.gen'

// Reading a score file the user picks into the form it is stored in. Plain text that alphaTab
// reads as written is kept as text; anything else is kept whole as base64. No alphaTab here,
// so the editor can take a file before the library has loaded.

const TEXT_FORMATS: Record<string, ScoreFormat> = {
  musicxml: 'musicxml',
  xml: 'musicxml',
  alphatex: 'alphatex',
  atex: 'alphatex',
  tex: 'alphatex',
  txt: 'alphatex',
}

/** Files the editor offers to open. */
export const SCORE_FILE_ACCEPT = '.gp,.gp3,.gp4,.gp5,.gpx,.mxl,.musicxml,.xml,.alphatex,.atex,.tex,.txt'

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 32_768
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary)
}

export async function readScoreFile(file: File): Promise<{ name: string, format: ScoreFormat, source: string }> {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  const name = file.name.replace(/\.[^.]+$/, '')
  const format = TEXT_FORMATS[extension]
  if (format) {
    return { name, format, source: await file.text() }
  }
  return { name, format: 'file', source: bytesToBase64(new Uint8Array(await file.arrayBuffer())) }
}

/** A first score to start from: a voice in numbered notation, the easiest to write out. */
export function starterAlphaTex(title: string): string {
  return [
    String.raw`\title "${title.replaceAll('"', '\'')}"`,
    String.raw`\track "Vocal"`,
    String.raw`\staff {numbered}`,
    ':4 C4 D4 E4 F4 | G4.2 G4.2 | :4 A4 A4 A4 A4 | G4.1',
  ].join('\n')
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
