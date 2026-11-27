import type { LyricsDoc } from '@audoria/lyrics-core'
import { describe, expect, it } from 'vitest'
import { addTranslation, fillTrack, removeTrack, setReading, setTrackLang, setTrackLine, translationTracks } from '../src/core/text'

function lines(): LyricsDoc {
  return {
    version: 1,
    timing: 'word',
    tracks: [{ lang: 'ja-Latn', kind: 'transliteration', lines: {} }],
    cues: [
      { id: 'a', words: [{ text: '心', begin: 0, end: 900, syllables: [{ text: 'こ', begin: 0 }, { text: 'こ', begin: 300 }, { text: 'ろ', begin: 600 }] }, { text: 'の', begin: 900, end: 1000 }] },
      { id: 'b', words: [{ text: '運命', begin: 1000, end: 2000 }] },
    ],
  }
}

describe('translations', () => {
  it('adds a track, sets and clears lines, and removes it', () => {
    let doc = addTranslation(lines(), 'zh')
    expect(translationTracks(doc)).toEqual([{ index: 1, track: { lang: 'zh', kind: 'translation', lines: {} } }])
    doc = setTrackLine(doc, 1, 'a', ' 心的 ')
    expect(doc.tracks[1].lines).toEqual({ a: '心的' })
    expect(setTrackLine(doc, 1, 'a', '  ').tracks[1].lines).toEqual({})
    expect(setTrackLang(doc, 1, 'en').tracks[1].lang).toBe('en')
    expect(removeTrack(doc, 1).tracks).toHaveLength(1)
  })

  it('fills a track from pasted lines, in order', () => {
    const doc = fillTrack(addTranslation(lines(), 'zh'), 1, ['a', 'b'], '心的\r\n命运\nextra')
    expect(doc.tracks[1].lines).toEqual({ a: '心的', b: '命运' })
    const cleared = fillTrack(doc, 1, ['a', 'b'], '\n命')
    expect(cleared.tracks[1].lines).toEqual({ b: '命' })
  })
})

describe('setreading', () => {
  it('sets a hand-set reading and gives the word its beats', () => {
    const doc = setReading(lines(), 1, { start: 0, end: 2 }, 'さだめ')
    expect(doc.cues[1].ruby).toEqual([{ start: 0, end: 2, reading: 'さだめ' }])
    expect(doc.cues[1].words[0]).toEqual({ text: '運命', begin: 1000, end: 2000, syllables: [{ text: 'さ' }, { text: 'だ' }, { text: 'め' }] })
  })

  it('keeps beats already timed when the reading sings the same', () => {
    const doc = setReading(lines(), 0, { start: 0, end: 1 }, 'こころ')
    expect(doc.cues[0].words[0].syllables?.[1]).toEqual({ text: 'こ', begin: 300 })
  })

  it('removes a hand-set reading, taking the beats of the reading left', () => {
    let doc = setReading(lines(), 1, { start: 0, end: 2 }, 'さだめ')
    doc = setReading(doc, 1, { start: 0, end: 2 }, undefined, 'うんめい')
    expect(doc.cues[1].ruby).toBeUndefined()
    expect(doc.cues[1].words[0].syllables?.map(syllable => syllable.text)).toEqual(['う', 'ん', 'め', 'い'])
  })
})
