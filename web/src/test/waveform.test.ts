import { describe, expect, it } from 'vitest'
import { computeLevels, decodeLevels, encodeLevels, placeholderLevels, resampleLevels, WAVEFORM_BUCKETS } from '../utils/waveform'

function tone(length: number, amplitude: (index: number) => number): Float32Array {
  return Float32Array.from({ length }, (_, i) => Math.sin(i * 0.3) * amplitude(i))
}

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

describe('computelevels', () => {
  it('follows the loudness of the signal', () => {
    // Quiet first half, loud second half.
    const samples = tone(8000, i => i < 4000 ? 0.1 : 0.8)
    const levels = computeLevels([samples], 8)

    expect(levels[0]).toBeLessThan(levels[7] / 4)
    expect(levels[7]).toBeCloseTo(1, 1)
  })

  it('scales a quiet recording up to full height', () => {
    const levels = computeLevels([tone(8000, () => 0.02)], 8)

    expect(Math.max(...levels)).toBeCloseTo(1, 1)
  })

  it('reads all channels', () => {
    const silent = new Float32Array(8000)
    const levels = computeLevels([silent, tone(8000, () => 0.5)], 8)

    expect(Math.min(...levels)).toBeGreaterThan(0.5)
  })

  it('returns silence for silence, and for nothing at all', () => {
    expect([...computeLevels([new Float32Array(800)], 4)]).toEqual([0, 0, 0, 0])
    expect([...computeLevels([], 4)]).toEqual([0, 0, 0, 0])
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

describe('stored levels', () => {
  it('survive a round trip to bytes within a step', () => {
    const levels = [0, 0.25, 0.5, 1]
    const restored = decodeLevels(encodeLevels(levels))

    for (const [index, level] of levels.entries()) {
      expect(restored[index]).toBeCloseTo(level, 2)
    }
  })

  it('clamp out-of-range values', () => {
    expect([...encodeLevels([-1, 2])]).toEqual([0, 255])
  })
})
