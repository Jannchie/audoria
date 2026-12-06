import type { Music } from '../api/types.gen'
import type { ReadingQuery } from './hanReadings'
import { foldKana, readingQuery, readingRuns } from './hanReadings'

// Searching the library: which tracks a query finds, and in what order.
//
// A query is split on spaces and every word has to be found somewhere in the
// track, each in whichever field it fits best, so "米津 lemon" finds the song
// by its artist and title together. A word scores by where it lands (the
// whole field, its start, the start of a word in it, anywhere in it) times
// how much that field says about the track: the title most, the lyrics least.
// Text is compared after folding width, case and katakana into one form and
// dropping punctuation and spaces, so "ＬＯＶＥ", "love" and "Love!" are the
// same word and "ヒグチアイ" finds "ひぐちあい"; づ and ぢ fold into ず and
// じ, as romaji write them. Once the reading table is loaded (see
// hanReadings), a word typed in letters or kana also finds the kanji and
// hanzi it reads as, in the title, artists, album and playlists:
// "xusong" finds 许嵩 and "todokanai" finds 届かない, a little below a match
// of the text as written.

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

/** Fields searched by reading too: names, not running text. */
const READ_FIELDS = new Set<FieldKind>(['title', 'artist', 'album', 'playlist'])

/** A match by reading counts this much of one by the text as written. */
const READING_WEIGHT = 0.9
/** And less the more of it is initials or a syllable cut short. */
const SHORT_READING_PENALTY = 0.2

interface Field {
  kind: FieldKind
  /** Folded text without separators. */
  text: string
  /** Offsets in `text` where a word begins. */
  wordStarts: Set<number>
  /** Text and word starts together, which is all a reading score depends on. */
  key: string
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
  return foldKana(value
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll(KATAKANA, (char) => {
      const code = char.codePointAt(0)!
      // ァ (U+30A1) to ヶ (U+30F6) sit 0x60 above their hiragana; ー and the rest have none.
      return code >= 0x30_A1 && code <= 0x30_F6 ? String.fromCodePoint(code - 0x60) : char
    }))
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
  return text ? { kind, text, wordStarts, key: `${text}|${[...wordStarts].join(',')}`, line } : null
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
 * The score of a match covering `start` to `end` of `field`: by where it
 * starts, and a little more the more of the field it covers, so "lemon" fits
 * "Lemon" better than "Lemon Tree (Live at somewhere)".
 */
function placeAt(field: Field, start: number, end: number): number {
  const { text, wordStarts } = field
  if (start === 0 && end === text.length) {
    return PLACE_SCORE.whole
  }
  const place = start === 0
    ? PLACE_SCORE.start
    : wordStarts.has(start) ? PLACE_SCORE.wordStart : PLACE_SCORE.inside
  return place + 0.1 * ((end - start) / text.length)
}

/**
 * How well `word` sits in `field`, from 0 (not there) to 1. A `phrase` is
 * several typed words run together, so it is meant to run across words.
 */
function placeScore(field: Field, word: string, phrase = false): number {
  const { text, wordStarts } = field
  // Spaces are gone from the folded text, so a latin word could be found
  // across two ("lemon" in "le monde"): it has to sit inside one word.
  const latin = LATIN_OR_DIGIT.test(word)
  let best = 0
  for (let index = text.indexOf(word); index !== -1; index = text.indexOf(word, index + 1)) {
    if (latin && !phrase && crossesWord(wordStarts, index, word.length)) {
      continue
    }
    // A few latin letters inside a word ("on" in "lemon", "one" in "money")
    // find too much to mean anything, and so does a phrase starting
    // mid-word. Longer ones find a word written run together.
    if (latin && (phrase || word.length < 4) && index !== 0 && !wordStarts.has(index)) {
      continue
    }
    best = Math.max(best, placeAt(field, index, index + word.length))
    if (index === 0) {
      break
    }
  }
  return best
}

/** How well `field` reads as `word`, from 0 to 1, as `placeScore`. */
function readingScore(field: Field, word: Term): number {
  if (!word.reading || !READ_FIELDS.has(field.kind)) {
    return 0
  }
  // Artists, albums and playlists repeat across tracks: read each once.
  const cached = word.readingScores.get(field.key)
  if (cached !== undefined) {
    return cached
  }
  let best = 0
  for (const run of readingRuns(field.text, field.wordStarts, word.reading)) {
    const score = placeAt(field, run.start, run.end)
      * (READING_WEIGHT - SHORT_READING_PENALTY * (run.short / Math.max(run.han, 1)))
    best = Math.max(best, score)
    if (run.start === 0) {
      break
    }
  }
  word.readingScores.set(field.key, best)
  return best
}

/** A query word, folded, and what it could be the reading of. */
interface Term {
  text: string
  reading: ReadingQuery | null
  /** Reading scores by field key, kept for one search. */
  readingScores: Map<string, number>
}

function term(text: string): Term {
  return { text, reading: readingQuery(text), readingScores: new Map() }
}

interface WordMatch {
  score: number
  field: Field | null
}

function bestMatch(fields: Field[], word: Term, phrase = false): WordMatch {
  let best: WordMatch = { score: 0, field: null }
  for (const field of fields) {
    // One character of lyrics is in nearly every song.
    if (field.kind === 'lyrics' && [...word.text].length < 2) {
      continue
    }
    let place = placeScore(field, word.text, phrase)
    // A reading never beats the text as written in full.
    if (place < PLACE_SCORE.whole) {
      place = Math.max(place, readingScore(field, word))
    }
    const score = place * FIELD_WEIGHT[field.kind]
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

interface WordsMatch {
  score: number
  lyricLine: string | null
}

/** Every word found on its own, or null when one is not. */
function matchWords(fields: Field[], words: Term[]): WordsMatch | null {
  let total = 0
  let lyricLine: string | null = null
  for (const word of words) {
    const match = bestMatch(fields, word)
    if (match.score === 0) {
      return null
    }
    total += match.score
    if (match.field?.kind === 'lyrics' && lyricLine === null) {
      lyricLine = match.field.line ?? null
    }
  }
  return { score: total / words.length, lyricLine }
}

/** How well a track answers the words, null when it does not. */
function scoreTrack(track: Music, words: Term[], phrase: Term | null, context: TrackSearchContext): TrackSearchHit | null {
  const fields = trackFields(track)
  const playlistFields = (context.playlistNames?.(track) ?? [])
    .map(name => makeField('playlist', name))
    .filter((field): field is Field => field !== null)
  const all = playlistFields.length > 0 ? [...fields, ...playlistFields] : fields

  const byWords = matchWords(all, words)
  // When a word is missing, only reading the words as one can still find
  // the track: "xu song" for 许嵩, where "song" alone is one syllable inside
  // a name. Without a reading there is nothing left to look for.
  if (!byWords && !phrase?.reading) {
    return null
  }
  let score = byWords?.score ?? 0
  let lyricLine = byWords?.lyricLine ?? null

  if (phrase) {
    // The words as one run, as in a title typed with its spaces.
    const run = bestMatch(byWords ? all : all.filter(field => READ_FIELDS.has(field.kind)), phrase, true)
    if (run.score > 0) {
      score = Math.max(score, run.score * 1.05)
      if (run.field?.kind === 'lyrics') {
        lyricLine = run.field.line ?? lyricLine
      }
    }
    // Every word in one field, as when the query names a single thing.
    else if (byWords && all.some(field => words.every(word => placeScore(field, word.text) > 0))) {
      score += 0.05
    }
  }
  if (score === 0) {
    return null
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
  const texts = searchWords(query)
  if (texts.length === 0) {
    return []
  }
  const words = texts.map(term)
  const phrase = texts.length > 1 ? term(texts.join('')) : null
  const hits: TrackSearchHit[] = []
  for (const track of tracks) {
    const hit = scoreTrack(track, words, phrase, context)
    if (hit) {
      hits.push(hit)
    }
  }
  return hits.sort((a, b) => b.score - a.score
    || (a.track.title ?? a.track.filename).localeCompare(b.track.title ?? b.track.filename))
}
