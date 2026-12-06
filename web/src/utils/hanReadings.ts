import { shallowRef } from 'vue'

// Finding Chinese characters by how they are read: 许嵩 by "xusong" or "xs",
// 届かない by "とどかない" or "todokanai". The readings come from a table of
// each character's pinyin and Japanese kana readings, built by
// scripts/generate-readings.mjs and loaded the first time a search asks for
// it. The table sits in a ref, so a search worked out in a computed is worked
// out again once it is in.
//
// Matching walks the text a character at a time, letting each kanji or hanzi
// take any one of its readings from the query, while kana and latin letters
// in the text have to be typed as they are. Readings of single characters
// cannot know that 米津 is よねづ rather than よねつ, so a kana reading may
// also take the voiced first sound (つ → づ) or the small っ that ends one
// before a hard sound (がく → がっ); づ and ぢ are folded into ず and じ, which
// is how romaji types them.

interface Choice {
  reading: string
  /** A pinyin initial standing for the whole syllable. */
  short: boolean
}

interface HanReadings {
  pinyin: Map<string, Choice[]>
  kana: Map<string, Choice[]>
  /** The kana readings and every start of them, for a kanji before okurigana. */
  kanaStarts: Map<string, Choice[]>
  toHiragana: (romaji: string) => string
}

const readings = shallowRef<HanReadings | null>(null)
let loading: Promise<void> | null = null

const VOICED: Record<string, string> = {
  か: 'が',
  き: 'ぎ',
  く: 'ぐ',
  け: 'げ',
  こ: 'ご',
  さ: 'ざ',
  し: 'じ',
  す: 'ず',
  せ: 'ぜ',
  そ: 'ぞ',
  た: 'だ',
  ち: 'じ',
  つ: 'ず',
  て: 'で',
  と: 'ど',
  は: 'ば',
  ひ: 'び',
  ふ: 'ぶ',
  へ: 'べ',
  ほ: 'ぼ',
}
const HALF_VOICED: Record<string, string> = { は: 'ぱ', ひ: 'ぴ', ふ: 'ぷ', へ: 'ぺ', ほ: 'ぽ' }
const CLIPPED = new Set(['つ', 'く', 'ち', 'き'])

/** Kana as romaji types it: づ and ぢ are written zu and ji. */
export function foldKana(value: string): string {
  return value.replaceAll('づ', 'ず').replaceAll('ぢ', 'じ')
}

function kanaForms(reading: string): string[] {
  const forms = new Set([reading])
  const first = reading[0]!
  const rest = reading.slice(1)
  for (const changed of [VOICED[first], HALF_VOICED[first]]) {
    if (changed) {
      forms.add(changed + rest)
    }
  }
  if (reading.length > 1 && CLIPPED.has(reading.at(-1)!)) {
    for (const form of forms) {
      forms.add(`${form.slice(0, -1)}っ`)
    }
  }
  return [...forms]
}

function pinyinChoices(syllables: string[]): Choice[] {
  const choices = new Map<string, boolean>()
  for (const syllable of syllables) {
    choices.set(syllable, false)
    for (const initial of /^[zcs]h/.test(syllable) ? [syllable[0]!, syllable.slice(0, 2)] : [syllable[0]!]) {
      if (!choices.has(initial)) {
        choices.set(initial, true)
      }
    }
  }
  return [...choices].map(([reading, short]) => ({ reading, short }))
}

const whole = (reading: string): Choice => ({ reading, short: false })

/**
 * Load the reading table; resolves at once when it is already there. A search
 * starts this by itself, so only code that has to wait for it calls this.
 */
export function loadHanReadings(): Promise<void> {
  loading ??= Promise.all([import('../data/han-readings.json'), import('wanakana')])
    .then(([table, wanakana]) => {
      const pinyin = new Map<string, Choice[]>()
      const kana = new Map<string, Choice[]>()
      const kanaStarts = new Map<string, Choice[]>()
      for (const line of table.default.readings.split('\n')) {
        const [char, syllables, kanaReadings] = line.split('\t') as [string, string, string]
        if (syllables) {
          pinyin.set(char, pinyinChoices(syllables.split(',')))
        }
        if (kanaReadings) {
          const forms = [...new Set(kanaReadings.split(',').map(foldKana).flatMap(kanaForms))]
          const starts = new Set(forms.flatMap(form => [...form].map((_, index) => form.slice(0, index + 1))))
          kana.set(char, forms.map(whole))
          kanaStarts.set(char, [...starts].map(whole))
        }
      }
      readings.value = { pinyin, kana, kanaStarts, toHiragana: value => wanakana.toHiragana(value) }
    })
    .catch((error: unknown) => {
      loading = null
      throw error
    })
  return loading
}

const LETTERS = /^[a-z]+$/
const KANA = /^[\p{Script=Hiragana}ー]+$/u
const HAN = /\p{Script=Han}/u
const HIRAGANA = /\p{Script=Hiragana}/u

/** What a typed word could be the reading of. */
export interface ReadingQuery {
  /** The word as pinyin, when it is all letters. */
  pinyin: string | null
  /** The word as kana: typed so, or converted from romaji. */
  kana: string | null
}

/**
 * The readings a folded query word could stand for, or null for none, as
 * when the table has not come in yet: asking starts loading it.
 */
export function readingQuery(word: string): ReadingQuery | null {
  const table = readings.value
  if (!table) {
    loadHanReadings().catch((error: unknown) => {
      console.warn('Could not load the reading table for search', error)
    })
    return null
  }
  if (word.length < 2) {
    return null
  }
  if (KANA.test(word)) {
    return { pinyin: null, kana: word }
  }
  if (!LETTERS.test(word)) {
    return null
  }
  // Two kana of romaji ("ai", "one") read as some kanji in nearly any name;
  // typed as kana, two are meant.
  const kana = foldKana(table.toHiragana(word))
  return { pinyin: word, kana: KANA.test(kana) && kana.length >= 3 ? kana : null }
}

interface Run {
  end: number
  /** Kanji or hanzi read in it. */
  han: number
  /** Of those, how many were cut short: a pinyin initial, or a syllable still being typed. */
  short: number
}

/** A stretch of text read as the query. */
export interface ReadingRun extends Run {
  start: number
}

type ChoicesAt = (text: string, index: number) => Choice[] | undefined

const pinyinAt: ChoicesAt = (text, index) => readings.value?.pinyin.get(text[index]!)

const kanaAt: ChoicesAt = (text, index) => {
  const table = readings.value
  // Before okurigana the kanji reads only part of a reading, as 届 reads
  // とど in 届かない: let it take any start of one.
  return HIRAGANA.test(text[index + 1] ?? '')
    ? table?.kanaStarts.get(text[index]!)
    : table?.kana.get(text[index]!)
}

function better<T extends Run>(a: T | null, b: T | null): T | null {
  if (!a || !b) {
    return a ?? b
  }
  if (a.short !== b.short) {
    return a.short < b.short ? a : b
  }
  return a.end >= b.end ? a : b
}

/**
 * A reader of `query` in `text`: given where to start, the best run from
 * there. What follows a position does not depend on where the run began, so
 * every start shares one memo.
 */
function reader(text: string, query: string, choicesAt: ChoicesAt): (start: number) => Run | null {
  const memo = new Map<number, Run | null>()
  const walk = (index: number, at: number): Run | null => {
    if (at === query.length) {
      return { end: index, han: 0, short: 0 }
    }
    if (index >= text.length) {
      return null
    }
    const key = index * 256 + at
    if (memo.has(key)) {
      return memo.get(key)!
    }
    let best = text[index] === query[at] ? walk(index + 1, at + 1) : null
    for (const { reading, short } of choicesAt(text, index) ?? []) {
      let run: Run | null = null
      if (query.startsWith(reading, at)) {
        const rest = walk(index + 1, at + reading.length)
        run = rest && { end: rest.end, han: rest.han + 1, short: rest.short + (short ? 1 : 0) }
      }
      // The last syllable may still be being typed: "xuso" for 许嵩.
      else if (query.length - at < reading.length && reading.startsWith(query.slice(at))) {
        run = { end: index + 1, han: 1, short: 1 }
      }
      best = better(best, run)
    }
    memo.set(key, best)
    return best
  }
  return start => walk(start, 0)
}

interface Attempt {
  read: (start: number) => Run | null
  first: string
  choicesAt: ChoicesAt
  /** Whether a run has to read a kanji to count. */
  needsHan: boolean
}

/**
 * Each place `text` (folded) can be read as the query, at most one per start,
 * each reading at least one kanji or hanzi. Starting inside a word, a run has
 * to read two of them, or one syllable would turn up in every title.
 */
export function* readingRuns(text: string, wordStarts: Set<number>, query: ReadingQuery): Generator<ReadingRun> {
  const hasHan = HAN.test(text)
  const attempts: Attempt[] = []
  if (query.pinyin && hasHan) {
    attempts.push({ read: reader(text, query.pinyin, pinyinAt), first: query.pinyin[0]!, choicesAt: pinyinAt, needsHan: true })
  }
  if (query.kana) {
    // Kana typed as kana already match kana directly, so those runs have to
    // read a kanji; kana converted from romaji count even without one.
    attempts.push({ read: reader(text, query.kana, kanaAt), first: query.kana[0]!, choicesAt: kanaAt, needsHan: query.pinyin === null })
  }
  if (attempts.length === 0) {
    return
  }
  for (let start = 0; start < text.length; start++) {
    const atWord = start === 0 || wordStarts.has(start)
    let found: Run | null = null
    for (const { read, first, choicesAt, needsHan } of attempts) {
      const opens = text[start] === first
        || choicesAt(text, start)?.some(choice => choice.reading[0] === first)
      const run = opens ? read(start) : null
      if (run && (run.han > 0 || !needsHan) && (atWord || run.han >= 2)) {
        found = better(found, run)
      }
    }
    if (found) {
      yield { start, ...found }
    }
  }
}
