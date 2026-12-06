import type { Music } from '../api/types.gen'
import { describe, expect, it } from 'vitest'
import { foldSearchText, searchTracks } from '../utils/trackSearch'

let nextId = 0

function track(fields: Partial<Music>): Music {
  nextId += 1
  return {
    id: `t${nextId}`,
    filename: `${fields.title ?? 'track'}.mp3`,
    size: 0,
    contentType: null,
    coverUrl: null,
    coverThumbUrl: null,
    coverThumbhash: null,
    lyrics: null,
    hasLyricsDoc: false,
    hasVocals: true,
    availableOffline: true,
    title: null,
    artists: null,
    album: null,
    source: null,
    sourceIdentifier: null,
    durationText: null,
    durationSeconds: null,
    playlistIds: [],
    playCount: 0,
    skipCount: 0,
    listenedSeconds: 0,
    lastPlayedAt: null,
    createdAt: '2026-01-01T00:00:00Z',
    ...fields,
  }
}

const titles = (hits: { track: Music }[]): (string | null)[] => hits.map(hit => hit.track.title)

describe('folding text for search', () => {
  it('ignores width, case, katakana and punctuation', () => {
    expect(foldSearchText('ＬＯＶＥ Me!')).toBe('loveme')
    expect(foldSearchText('ヒグチアイ')).toBe(foldSearchText('ひぐちあい'))
    expect(foldSearchText('God knows...')).toBe('godknows')
  })
})

describe('searching tracks', () => {
  const lemon = track({ title: 'Lemon', artists: '米津玄師', album: 'Lemon' })
  const lemonLyrics = track({
    title: 'Sour',
    artists: 'Someone',
    lyrics: '[00:01.00]squeeze a lemon on it\n[00:05.00]another line',
  })
  const lemonTree = track({ title: 'Lemon Tree (Live)', artists: 'Fools Garden' })
  const thankYou = track({ title: 'Thank You', artists: 'Dido' })
  const stan = track({ title: 'Stan', artists: 'Eminem, Dido' })
  const candido = track({ title: 'Candido', artists: 'Band' })
  const library = [lemonLyrics, lemonTree, lemon, thankYou, stan, candido]

  it('puts a whole-title match before a longer title and before lyrics', () => {
    expect(titles(searchTracks(library, 'lemon'))).toEqual(['Lemon', 'Lemon Tree (Live)', 'Sour'])
  })

  it('needs every word, each in the field it fits', () => {
    expect(titles(searchTracks(library, '米津 lemon'))).toEqual(['Lemon'])
    expect(searchTracks(library, '米津 tree')).toEqual([])
  })

  it('treats each artist as a whole name', () => {
    const hits = searchTracks(library, 'dido')
    expect(titles(hits).slice(0, 2).sort()).toEqual(['Stan', 'Thank You'])
    expect(titles(hits)[2]).toBe('Candido')
  })

  it('shows the lyric line that matched', () => {
    const [hit] = searchTracks([lemonLyrics], 'squeeze')
    expect(hit?.lyricLine).toBe('squeeze a lemon on it')
    expect(searchTracks([lemon], 'lemon')[0]?.lyricLine).toBeNull()
  })

  it('finds a phrase across the spaces typed in it', () => {
    const song = track({ title: 'One more time, One more chance' })
    expect(titles(searchTracks([song, lemon], 'one more chance'))).toEqual(['One more time, One more chance'])
  })

  it('does not find two latin letters inside a word', () => {
    expect(searchTracks([lemon], 'mo')).toEqual([])
    expect(titles(searchTracks([lemon], 'le'))).toEqual(['Lemon'])
  })

  it('does not find a latin word across two', () => {
    const french = track({ title: 'Chanson', lyrics: '[00:01.00]Le monde va changer' })
    expect(searchTracks([french], 'lemon')).toEqual([])
    expect(titles(searchTracks([french], 'le monde'))).toEqual(['Chanson'])
  })

  it('finds kana written either way', () => {
    const song = track({ title: 'ワールドイズマイン' })
    expect(titles(searchTracks([song], 'わーるど'))).toEqual(['ワールドイズマイン'])
  })

  it('searches playlist names when given them', () => {
    const hits = searchTracks([lemon, stan], '日语', { playlistNames: t => (t === lemon ? ['日语'] : []) })
    expect(titles(hits)).toEqual(['Lemon'])
  })

  it('lets plays break near ties', () => {
    const quiet = track({ title: 'Rain', artists: 'A' })
    const loved = track({ title: 'Rain', artists: 'B', playCount: 50 })
    expect(searchTracks([quiet, loved], 'rain')[0]?.track).toBe(loved)
  })

  it('finds nothing for a blank query', () => {
    expect(searchTracks(library, '  ')).toEqual([])
  })
})
