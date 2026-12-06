import { beforeAll, describe, expect, it } from 'vitest'
import { loadHanReadings } from '../utils/hanReadings'
import { searchTracks } from '../utils/trackSearch'
import { hitTitles as titles, musicFixture as track } from './musicFixture'

beforeAll(async () => {
  await loadHanReadings()
})

describe('searching by pinyin', () => {
  const xusong = track({ title: '有何不可', artists: '许嵩' })
  const jay = track({ title: '晴天', artists: '周杰伦' })
  const other = track({ title: '小酒窝', artists: '林俊杰' })
  const library = [xusong, jay, other]

  it('finds a name by its full pinyin, spaced or not', () => {
    expect(titles(searchTracks(library, 'xusong'))).toEqual(['有何不可'])
    expect(titles(searchTracks(library, 'xu song'))).toEqual(['有何不可'])
  })

  it('finds a name by its initials, and while the last syllable is typed', () => {
    expect(titles(searchTracks(library, 'zjl'))).toEqual(['晴天'])
    expect(titles(searchTracks(library, 'xuso'))).toEqual(['有何不可'])
  })

  it('finds a title by pinyin starting inside it once it reads two characters', () => {
    expect(titles(searchTracks(library, 'jiuwo'))).toEqual(['小酒窝'])
    // One syllable inside a name is in too many names to mean anything.
    expect(titles(searchTracks(library, 'tian'))).toEqual([])
  })

  it('ranks the text as written above the same word read as pinyin', () => {
    const written = track({ title: 'Qingtian' })
    expect(titles(searchTracks([jay, written], 'qingtian'))).toEqual(['Qingtian', '晴天'])
  })

  it('does not read lyrics by pinyin', () => {
    const sung = track({ title: 'Something', lyrics: '许嵩' })
    expect(searchTracks([sung], 'xusong')).toEqual([])
  })
})

describe('searching kanji by kana and romaji', () => {
  const todokanai = track({ title: '届かない恋', artists: '上原れな' })
  const yonezu = track({ title: 'Lemon', artists: '米津玄師' })
  const kanashii = track({ title: '悲しみの向こうへ' })
  const yorushika = track({ title: 'ただ君に晴れ', artists: 'ヨルシカ' })
  const library = [todokanai, yonezu, kanashii, yorushika]

  it('reads a kanji before its okurigana by part of its reading', () => {
    expect(titles(searchTracks(library, 'とどかない'))).toEqual(['届かない恋'])
    expect(titles(searchTracks(library, 'todokanai'))).toEqual(['届かない恋'])
  })

  it('takes the voiced sound a kanji has after another', () => {
    // 津 alone reads つ; in 米津 it is づ, typed zu.
    expect(titles(searchTracks(library, 'yonezu'))).toEqual(['Lemon'])
    expect(titles(searchTracks(library, 'よねづ'))).toEqual(['Lemon'])
  })

  it('finds kana written in katakana by romaji', () => {
    expect(titles(searchTracks(library, 'yorushika'))).toEqual(['ただ君に晴れ'])
  })

  it('finds a title by kana inside it', () => {
    expect(titles(searchTracks(library, 'kanashimi'))).toEqual(['悲しみの向こうへ'])
  })

  it('keeps english words that are not romaji off kanji', () => {
    expect(titles(searchTracks(library, 'lemon'))).toEqual(['Lemon'])
  })
})
