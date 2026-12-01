import { describe, expect, it } from 'vitest'
import { decodeLevels, placeholderLevels, resampleLevels, WAVEFORM_BUCKETS } from '../utils/waveform'

describe('placeholderlevels', () => {
  it('gives a track the same shape every time', () => {
    expect([...placeholderLevels('track-a')]).toEqual([...placeholderLevels('track-a')])
  })

  it('gives different tracks different shapes', () => {
    expect([...placeholderLevels('track-a')]).not.toEqual([...placeholderLevels('track-b')])
  })

  it('stays between a visible floor and full height', () => {
    const levels = placeholderLevels('track-a')
    expect(levels).toHaveLength(WAVEFORM_BUCKETS)
    expect(Math.min(...levels)).toBeGreaterThan(0)
    expect(Math.max(...levels)).toBeLessThanOrEqual(1)
  })
})

describe('resamplelevels', () => {
  it('averages the levels each bar covers', () => {
    expect(resampleLevels([0, 1, 0.5, 0.5], 2)).toEqual([0.5, 0.5])
    expect(resampleLevels([0.2, 0.4, 0.6, 0.8], 4)).toEqual([0.2, 0.4, 0.6, 0.8])
  })

  it('repeats levels when there are more bars than levels', () => {
    expect(resampleLevels([0.2, 0.8], 4)).toEqual([0.2, 0.2, 0.8, 0.8])
  })

  it('draws nothing without bars or levels', () => {
    expect(resampleLevels([0.5], 0)).toEqual([])
    expect(resampleLevels([], 4)).toEqual([])
  })
})

describe('decodelevels', () => {
  it('reads each byte as a level from silent to full height', () => {
    expect([...decodeLevels(Uint8Array.of(0, 51, 255))]).toEqual([0, Math.fround(0.2), 1])
  })
})
