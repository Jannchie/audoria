import type { Music } from '../api/types.gen'

// Searching the library: which tracks a query finds, and in what order.
//
// A query is split on spaces and every word has to be found somewhere in the
// track, each in whichever field it fits best, so "米津 lemon" finds the song
// by its artist and title together. A word scores by where it lands (the
// whole field, its start, the start of a word in it, anywhere in it) times
// how much that field says about the track: the title most, the lyrics least.
// Text is compared after folding width, case and katakana into one form and
// dropping punctuation and spaces, so "ＬＯＶＥ", "love" and "Love!" are the
// same word and "ヒグチアイ" finds "ひぐちあい".

/** Where a word was found, best first. */
const PLACE_SCORE = {
  whole: 1,
  start: 0.85,
  wordStart: 0.7,
  inside: 0.5,
} as const

/** How much a match in each field counts. */
const FIELD_WEIGHT = {
  title: 1,
  artist: 0.9,
  album: 0.6,
  filename: 0.5,
  playlist: 0.45,
  lyrics: 0.35,
  source: 0.3,
} as const

type FieldKind = keyof typeof FIELD_WEIGHT

interface Field {
  kind: FieldKind
  /** Folded text without separators. */
  text: string
  /** Offsets in `text` where a word begins. */
  wordStarts: Set<number>
  /** For lyrics: the line as written, shown beside the track. */
  line?: string
}

export interface TrackSearchHit {
  track: Music
  score: number
  /** The lyric line a word was found in, when the lyrics are what matched. */
  lyricLine: string | null
}

export interface TrackSearchContext {
  /** Names of the playlists a track is in, searched too. */
  playlistNames?: (track: Music) => string[]
}

const KEPT = /[\p{L}\p{N}]/u
const KATAKANA = /\p{Script=Katakana}/gu
// LRC time tags and word tags, and header lines such as [ar:...].
const LRC_TAG = /\[[^\]]*\]|<\d+:\d+(?:[.:]\d+)?>/g

function foldChars(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll(KATAKANA, (char) => {
      const code = char.codePointAt(0)!
      // ァ (U+30A1) to ヶ (U+30F6) sit 0x60 above their hiragana; ー and the rest have none.
      return code >= 0x30_A1 && code <= 0x30_F6 ? String.fromCodePoint(code - 0x60) : char
    })
}

/** The text in the form searched: folded, with spaces and punctuation gone. */
export function foldSearchText(value: string): string {
  let out = ''
  for (const char of foldChars(value)) {
    if (KEPT.test(char)) {
      out += char
    }
  }
  return out
}

function makeField(kind: FieldKind, value: string, line?: string): Field | null {
  let text = ''
  const wordStarts = new Set<number>()
  let afterSeparator = true
  for (const char of foldChars(value)) {
    if (!KEPT.test(char)) {
      afterSeparator = true
      continue
    }
    if (afterSeparator) {
      wordStarts.add(text.length)
    }
    afterSeparator = false
    text += char
  }
  return text ? { kind, text, wordStarts, line } : null
}

function lyricLines(lyrics: string): string[] {
  const lines: string[] = []
  for (const raw of lyrics.split(/\r?\n/)) {
    const line = raw.replaceAll(LRC_TAG, '').trim()
    if (line) {
      lines.push(line)
    }
  }
  return lines
}

// The fields of a track depend only on the track object, which the query cache
// keeps until the library changes, so they are worked out once per object.
const fieldCache = new WeakMap<Music, Field[]>()

function trackFields(track: Music): Field[] {
  const cached = fieldCache.get(track)
  if (cached) {
    return cached
  }
  const fields: Field[] = []
  const add = (field: Field | null): void => {
    if (field) {
      fields.push(field)
    }
  }
  add(makeField('title', track.title ?? ''))
  // Each artist is a field of its own, so "dido" is the whole of one.
  for (const artist of (track.artists ?? '').split(/\s*[,、/&]\s*/)) {
    add(makeField('artist', artist))
  }
  add(makeField('album', track.album ?? ''))
  add(makeField('filename', track.filename.replace(/\.[^.]+$/, '')))
  add(makeField('source', track.source ?? ''))
  for (const line of lyricLines(track.lyrics ?? '')) {
    add(makeField('lyrics', line, line))
  }
  fieldCache.set(track, fields)
  return fields
}

const LATIN_OR_DIGIT = /^[\p{Script=Latin}\p{N}]+$/u

function crossesWord(wordStarts: Set<number>, index: number, length: number): boolean {
  for (let at = index + 1; at < index + length; at++) {
    if (wordStarts.has(at)) {
      return true
    }
  }
  return false
}

/**
 * How well `word` sits in `field`, from 0 (not there) to 1. A `phrase` is
 * several typed words run together, so it is meant to run across words.
 */
function placeScore(field: Field, word: string, phrase = false): number {
  const { text, wordStarts } = field
  if (text === word) {
    return PLACE_SCORE.whole
  }
  // Spaces are gone from the folded text, so a latin word could be found
  // across two ("lemon" in "le monde"): it has to sit inside one word.
  const latin = LATIN_OR_DIGIT.test(word)
  let best = 0
  for (let index = text.indexOf(word); index !== -1; index = text.indexOf(word, index + 1)) {
    if (latin && !phrase && crossesWord(wordStarts, index, word.length)) {
      continue
    }
    const place = index === 0
      ? PLACE_SCORE.start
      : wordStarts.has(index)
        ? PLACE_SCORE.wordStart
        // A few latin letters inside a word ("on" in "lemon", "one" in
        // "money") find too much to mean anything, and so does a phrase
        // starting mid-word. Longer ones find a word written run together.
        : latin && (phrase || word.length < 4) ? 0 : PLACE_SCORE.inside
    best = Math.max(best, place)
    if (best === PLACE_SCORE.start) {
      break
    }
  }
  if (best === 0) {
    return 0
  }
  // A longer field dilutes the match a little: "lemon" fits "Lemon" better
  // than it fits "Lemon Tree (Live at somewhere)".
  return best + 0.1 * (word.length / text.length)
}

interface WordMatch {
  score: number
  field: Field | null
}

function bestMatch(fields: Field[], word: string, phrase = false): WordMatch {
  let best: WordMatch = { score: 0, field: null }
  for (const field of fields) {
    // One character of lyrics is in nearly every song.
    if (field.kind === 'lyrics' && [...word].length < 2) {
      continue
    }
    const score = placeScore(field, word, phrase) * FIELD_WEIGHT[field.kind]
    if (score > best.score) {
      best = { score, field }
    }
  }
  return best
}

/** The words of a query, folded; empty when there is nothing to look for. */
export function searchWords(query: string): string[] {
  return query.split(/\s+/).map(foldSearchText).filter(Boolean)
}

/** How well a track answers the words, 0 when it does not. */
function scoreTrack(track: Music, words: string[], context: TrackSearchContext): TrackSearchHit | null {
  const fields = trackFields(track)
  const playlistFields = (context.playlistNames?.(track) ?? [])
    .map(name => makeField('playlist', name))
    .filter((field): field is Field => field !== null)
  const all = playlistFields.length > 0 ? [...fields, ...playlistFields] : fields

  let total = 0
  let lyricLine: string | null = null
  for (const word of words) {
    const match = bestMatch(all, word)
    if (match.score === 0) {
      return null
    }
    total += match.score
    if (match.field?.kind === 'lyrics' && lyricLine === null) {
      lyricLine = match.field.line ?? null
    }
  }
  let score = total / words.length

  if (words.length > 1) {
    // The words as one run, as in a title typed with its spaces.
    const phrase = bestMatch(all, words.join(''), true)
    if (phrase.score > 0) {
      score = Math.max(score, phrase.score * 1.05)
      if (phrase.field?.kind === 'lyrics') {
        lyricLine = phrase.field.line ?? lyricLine
      }
    }
    // Every word in one field, as when the query names a single thing.
    else if (all.some(field => words.every(word => placeScore(field, word) > 0))) {
      score += 0.05
    }
  }

  // Between matches about as good, the one listened to more comes first.
  score += 0.02 * Math.log10(1 + (track.playCount ?? 0))
  return { track, score, lyricLine }
}

/**
 * The tracks that answer `query`, best first. A blank query finds nothing:
 * the caller shows the whole list then.
 */
export function searchTracks(tracks: readonly Music[], query: string, context: TrackSearchContext = {}): TrackSearchHit[] {
  const words = searchWords(query)
  if (words.length === 0) {
    return []
  }
  const hits: TrackSearchHit[] = []
  for (const track of tracks) {
    const hit = scoreTrack(track, words, context)
    if (hit) {
      hits.push(hit)
    }
  }
  return hits.sort((a, b) => b.score - a.score
    || (a.track.title ?? a.track.filename).localeCompare(b.track.title ?? b.track.filename))
}
