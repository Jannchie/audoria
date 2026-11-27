import type { LyricsDoc, LyricsRuby, LyricsTrack, LyricsWord } from '@audoria/lyrics-core'
import { splitMorae } from '@audoria/lyrics-core'

// Edits to what a line says rather than when: its translations and the readings over its kanji.

/** The document's translation tracks, each with its place among all the tracks. */
export function translationTracks(doc: LyricsDoc): Array<{ index: number, track: LyricsTrack }> {
  return doc.tracks.flatMap((track, index) => track.kind === 'translation' ? [{ index, track }] : [])
}

export function addTranslation(doc: LyricsDoc, lang: string): LyricsDoc {
  return { ...doc, tracks: [...doc.tracks, { lang, kind: 'translation', lines: {} }] }
}

/** Says what language a track is in, for one guessed wrong. */
export function setTrackLang(doc: LyricsDoc, index: number, lang: string): LyricsDoc {
  return { ...doc, tracks: doc.tracks.map((track, i) => i === index ? { ...track, lang } : track) }
}

export function removeTrack(doc: LyricsDoc, index: number): LyricsDoc {
  return { ...doc, tracks: doc.tracks.filter((_, i) => i !== index) }
}

function updateLines(doc: LyricsDoc, index: number, update: (lines: Record<string, string>) => Record<string, string>): LyricsDoc {
  return { ...doc, tracks: doc.tracks.map((track, i) => i === index ? { ...track, lines: update(track.lines) } : track) }
}

/** Sets one line of a track; blank text removes it. */
export function setTrackLine(doc: LyricsDoc, index: number, cueId: string, text: string): LyricsDoc {
  return updateLines(doc, index, (lines) => {
    const { [cueId]: _old, ...rest } = lines
    return text.trim() ? { ...rest, [cueId]: text.trim() } : rest
  })
}

/**
 * Fills a track from pasted text, one line of text per cue, in order; blank lines leave their
 * cue empty. Lines beyond the cues are dropped.
 */
export function fillTrack(doc: LyricsDoc, index: number, cueIds: string[], text: string): LyricsDoc {
  const lines = text.replaceAll('\r\n', '\n').split('\n')
  return updateLines(doc, index, (current) => {
    const next = { ...current }
    for (const [i, cueId] of cueIds.entries()) {
      const line = lines[i]?.trim()
      if (line) {
        next[cueId] = line
      }
      else if (i < lines.length) {
        delete next[cueId]
      }
    }
    return next
  })
}

/** A word's beats for a reading: kept when the reading's beats are the same, else untimed anew. */
function beatsFor(word: LyricsWord, reading: string | undefined): LyricsWord {
  const morae = reading ? splitMorae(reading) : []
  const { syllables, ...rest } = word
  if (morae.length < 2) {
    return rest
  }
  if (syllables?.map(syllable => syllable.text).join('|') === morae.join('|')) {
    return word
  }
  return { ...rest, syllables: morae.map(text => ({ text })) }
}

/**
 * Sets the hand-set reading over cue text [start, end), replacing any it overlaps; undefined
 * removes it, leaving the text to an analyzer's reading. A word whose text is exactly the range
 * gets the beats of `sungAs`, the reading it is now read with (the analyzer's, once a hand-set
 * one is removed).
 */
export function setReading(doc: LyricsDoc, cueIndex: number, range: { start: number, end: number }, reading: string | undefined, sungAs = reading): LyricsDoc {
  return {
    ...doc,
    cues: doc.cues.map((cue, i) => {
      if (i !== cueIndex) {
        return cue
      }
      const kept = (cue.ruby ?? []).filter(item => item.end <= range.start || item.start >= range.end)
      const ruby: LyricsRuby[] = reading?.trim() ? [...kept, { start: range.start, end: range.end, reading: reading.trim() }] : kept
      ruby.sort((a, b) => a.start - b.start)
      let offset = 0
      const words = cue.words.map((word) => {
        const start = offset
        offset += word.text.length
        return start === range.start && offset === range.end ? beatsFor(word, sungAs?.trim()) : word
      })
      const { ruby: _ruby, ...rest } = cue
      return { ...rest, words, ...(ruby.length > 0 ? { ruby } : {}) }
    }),
  }
}
