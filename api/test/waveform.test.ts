import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
// The api package has no vitest dependency; it runs on the built-in runner.
// eslint-disable-next-line test/no-import-node-test
import { before, describe, it } from 'node:test'
import { getTrackById, getTrackWaveform, listTracks } from '../src/db/index.js'
import { initSqlite } from '../src/db/sqlite.js'
import { api, config } from '../src/routes.js'
import { measureStoredTrackWaveform, storeTrackFile } from '../src/storage.js'
import { decodeWaveform, encodeWaveform, LoudnessMeter, measureWaveform, normalizeLevels, WAVEFORM_BUCKETS, WAVEFORM_VERSION } from '../src/waveform.js'

const CHANNELS = 2

/** Interleaved stereo frames of a tone whose amplitude (0–1) is given per frame and channel. */
function tone(frames: number, amplitude: (frame: number, channel: number) => number): Float32Array {
  const samples = new Float32Array(frames * CHANNELS)
  for (let frame = 0; frame < frames; frame++) {
    for (let channel = 0; channel < CHANNELS; channel++) {
      samples[frame * CHANNELS + channel] = Math.sin(frame * 0.3) * amplitude(frame, channel)
    }
  }
  return samples
}

function toPcm(samples: Float32Array): Buffer {
  const pcm = Buffer.alloc(samples.length * 2)
  for (const [index, sample] of samples.entries()) {
    pcm.writeInt16LE(Math.round(sample * 32_767), index * 2)
  }
  return pcm
}

function measure(samples: Float32Array, count?: number): Float32Array {
  const meter = new LoudnessMeter()
  meter.push(toPcm(samples))
  return meter.levels(count)
}

/** The definition, computed the plain way: RMS of each slice over all channels, then normalized. */
function reference(samples: Float32Array, count: number): Float32Array {
  const out = new Float32Array(count)
  const perBucket = samples.length / count
  for (let bucket = 0; bucket < count; bucket++) {
    let sum = 0
    for (let i = bucket * perBucket; i < (bucket + 1) * perBucket; i++) {
      sum += samples[i] * samples[i]
    }
    out[bucket] = Math.sqrt(sum / perBucket)
  }
  return normalizeLevels(out)
}

/** A 16-bit PCM WAV file around the given interleaved stereo samples. */
function toWav(samples: Float32Array, sampleRate: number): Buffer {
  const pcm = toPcm(samples)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(CHANNELS, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * CHANNELS * 2, 28)
  header.writeUInt16LE(CHANNELS * 2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

/**
 * What the meter has to give, bit for bit, read the slow way: one sample at a
 * time, each scaled and squared into the energy of its window.
 */
function sampleBySample(pcm: Buffer, count: number): Float32Array {
  const windowSamples = 64 * CHANNELS
  const samples = Math.floor(pcm.length / 2)
  const sums = new Float64Array(Math.ceil(samples / windowSamples))
  for (let index = 0; index < samples; index++) {
    const value = pcm.readInt16LE(index * 2) / 32_768
    sums[Math.floor(index / windowSamples)] += value * value
  }
  const out = new Float32Array(count)
  const windows = sums.length
  const lastWindowSamples = samples - (windows - 1) * windowSamples
  for (let bucket = 0; bucket < count; bucket++) {
    const start = Math.min(windows - 1, Math.floor(bucket * windows / count))
    const end = Math.max(start + 1, Math.min(windows, Math.floor((bucket + 1) * windows / count)))
    let sum = 0
    let covered = 0
    for (let i = start; i < end; i++) {
      sum += sums[i]
      covered += i === windows - 1 ? lastWindowSamples : windowSamples
    }
    out[bucket] = Math.sqrt(sum / covered)
  }
  return normalizeLevels(out)
}

/** Samples over the whole 16-bit range in a fixed shuffle, both signs and the extremes among them. */
function noisePcm(samples: number): Buffer {
  const pcm = Buffer.alloc(samples * 2)
  let state = 1
  for (let index = 0; index < samples; index++) {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    pcm.writeUInt16LE(state >>> 16, index * 2)
  }
  pcm.writeInt16LE(-32_768, 0)
  pcm.writeInt16LE(32_767, 2)
  return pcm
}

describe('LoudnessMeter', () => {
  it('measures the RMS of each slice over all channels, relative to the loud passages', () => {
    // 64 frames per window, so every bucket here covers whole windows.
    const samples = tone(64 * 8 * 16, (frame, channel) => (frame < 64 * 8 * 8 ? 0.1 : 0.8) * (channel === 0 ? 1 : 0.5))
    const levels = measure(samples, 16)
    const expected = reference(samples, 16)

    for (const [index, level] of levels.entries()) {
      assert.ok(Math.abs(level - expected[index]) < 1e-3, `bucket ${index}: ${level} vs ${expected[index]}`)
    }
    assert.ok(levels[0] < levels[15] / 4)
    assert.ok(Math.abs(levels[15] - 1) < 0.05)
  })

  it('gives the same levels however the PCM is chunked', () => {
    const pcm = toPcm(tone(5000, frame => 0.2 + 0.6 * (frame / 5000)))
    const whole = new LoudnessMeter()
    whole.push(pcm)

    // Odd sizes cut samples in half at the chunk boundaries.
    const pieces = new LoudnessMeter()
    const sizes = [1, 3, 7, 1024, 333]
    for (let offset = 0, turn = 0; offset < pcm.length; turn++) {
      const size = sizes[turn % sizes.length]
      pieces.push(pcm.subarray(offset, offset + size))
      offset += size
    }

    assert.equal(pieces.sampleCount, whole.sampleCount)
    assert.deepEqual([...pieces.levels()], [...whole.levels()])
  })

  it('reads samples exactly as one at a time would, wherever the chunks fall in memory', () => {
    const pcm = noisePcm(64 * CHANNELS * 300 + 17)
    // One byte into its buffer, where samples cannot be read in place.
    const shifted = Buffer.concat([Buffer.alloc(1), pcm]).subarray(1)
    const expected = [...sampleBySample(pcm, 64)]

    for (const source of [pcm, shifted]) {
      for (const sizes of [[source.length], [4096], [1, 2, 3, 0, 4095, 127]]) {
        const meter = new LoudnessMeter()
        for (let offset = 0, turn = 0; offset < source.length; turn++) {
          const size = sizes[turn % sizes.length]
          meter.push(source.subarray(offset, offset + size))
          offset += size
        }
        assert.equal(meter.sampleCount, pcm.length / 2)
        assert.deepEqual([...meter.levels(64)], expected)
      }
    }
  })

  it('scales a quiet recording up to full height', () => {
    const levels = measure(tone(8000, () => 0.02), 8)

    assert.ok(Math.abs(Math.max(...levels) - 1) < 0.05)
  })

  it('counts a channel that plays alone', () => {
    const levels = measure(tone(8000, (_, channel) => channel === 0 ? 0 : 0.5), 8)

    assert.ok(Math.min(...levels) > 0.5)
  })

  it('covers every bucket of a track shorter than its buckets', () => {
    const levels = measure(tone(200, () => 0.5))

    assert.equal(levels.length, WAVEFORM_BUCKETS)
    assert.ok(Math.min(...levels) > 0)
  })

  it('returns silence for silence, and for nothing at all', () => {
    assert.deepEqual([...measure(new Float32Array(1600), 4)], [0, 0, 0, 0])
    assert.deepEqual([...new LoudnessMeter().levels(4)], [0, 0, 0, 0])
  })
})

describe('stored waveform', () => {
  it('survives a round trip within a step', () => {
    const levels = Float32Array.from({ length: WAVEFORM_BUCKETS }, (_, index) => index / (WAVEFORM_BUCKETS - 1))
    const bytes = decodeWaveform(encodeWaveform(levels))

    assert.equal(bytes?.length, WAVEFORM_BUCKETS)
    for (const [index, level] of levels.entries()) {
      assert.ok(Math.abs(bytes![index] / 255 - level) <= 0.5 / 255 + 1e-6)
    }
  })

  it('clamps out-of-range levels', () => {
    assert.deepEqual([...Buffer.from(encodeWaveform([-1, 2]), 'base64')], [0, 255])
  })

  it('is not read back from a value of the wrong shape', () => {
    assert.equal(decodeWaveform(null), null)
    assert.equal(decodeWaveform(''), null)
    assert.equal(decodeWaveform(encodeWaveform([0, 1])), null)
  })
})

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0
const needsFfmpeg = { skip: !hasFfmpeg && 'ffmpeg is not installed' }

function tempFile(name: string, content: Buffer | string): string {
  const filePath = path.join(mkdtempSync(path.join(tmpdir(), 'audoria-waveform-')), name)
  writeFileSync(filePath, content)
  return filePath
}

/** Four seconds of a 440 Hz tone, quiet for the first half and loud for the second. */
function quietThenLoudWav(): string {
  const sampleRate = 16_000
  const frames = sampleRate * 4
  const samples = new Float32Array(frames * CHANNELS)
  for (let frame = 0; frame < frames; frame++) {
    const value = Math.sin(2 * Math.PI * 440 * frame / sampleRate) * (frame < frames / 2 ? 0.05 : 0.6)
    samples[frame * CHANNELS] = value
    samples[frame * CHANNELS + 1] = value
  }
  return tempFile('tone.wav', toWav(samples, sampleRate))
}

function assertQuietThenLoud(bytes: Uint8Array | null): void {
  assert.equal(bytes?.length, WAVEFORM_BUCKETS)
  assert.ok(bytes![100] < 30, `quiet half reads ${bytes![100]}`)
  assert.ok(bytes![400] > 240, `loud half reads ${bytes![400]}`)
}

describe('measureWaveform', () => {
  it('measures an audio file through ffmpeg', needsFfmpeg, async () => {
    assertQuietThenLoud(decodeWaveform(await measureWaveform(quietThenLoudWav())))
  })

  it('gives up on a file that is not audio', needsFfmpeg, async () => {
    assert.equal(await measureWaveform(tempFile('noise.bin', 'not audio')), null)
  })
})

describe('track waveform', () => {
  before(() => {
    initSqlite(path.join(mkdtempSync(path.join(tmpdir(), 'audoria-waveform-test-')), 'test.sqlite'))
    // A developer's .env may enable login; these requests carry no session.
    config.secretKey = null
  })

  it('is measured when a track is stored, and served to be cached for good', needsFfmpeg, async () => {
    const track = await storeTrackFile({ filePath: quietThenLoudWav(), filename: 'tone.wav', contentType: 'audio/wav' })
    assertQuietThenLoud(decodeWaveform(track.waveform))
    assert.equal(await getTrackWaveform(track.id), track.waveform)

    const response = await api.request(`/music/${track.id}/waveform?v=${WAVEFORM_VERSION}`)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'application/octet-stream')
    assert.match(response.headers.get('cache-control') ?? '', /immutable/)
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), decodeWaveform(track.waveform))
  })

  it('is not to be kept by a cache when asked for under another version, or none', needsFfmpeg, async () => {
    const track = await storeTrackFile({ filePath: quietThenLoudWav(), filename: 'tone.wav', contentType: 'audio/wav' })

    for (const query of ['', `?v=${WAVEFORM_VERSION + 1}`, `?v=${WAVEFORM_VERSION - 1}`]) {
      const response = await api.request(`/music/${track.id}/waveform${query}`)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('cache-control'), 'no-cache')
      assert.deepEqual(new Uint8Array(await response.arrayBuffer()), decodeWaveform(track.waveform))
    }
  })

  it('stays out of the tracks that are read for lists and lookups', needsFfmpeg, async () => {
    const track = await storeTrackFile({ filePath: quietThenLoudWav(), filename: 'tone.wav', contentType: 'audio/wav' })
    const { waveform, ...columns } = track
    assert.ok(waveform)

    assert.deepEqual(await getTrackById(track.id), columns)
    const listed = await listTracks()
    assert.deepEqual(listed.find(row => row.id === track.id), columns)
  })

  it('can be measured again from the stored file', needsFfmpeg, async () => {
    const track = await storeTrackFile({ filePath: quietThenLoudWav(), filename: 'tone.wav', contentType: 'audio/wav' })

    assert.equal(await measureStoredTrackWaveform(track), track.waveform)
  })

  it('is 404, and not to be cached, for a track without one', async () => {
    const track = await storeTrackFile({ filePath: tempFile('noise.bin', 'not audio'), filename: 'noise.bin', contentType: null })
    assert.equal(track.waveform, null)

    assert.equal(await getTrackWaveform(track.id), null)
    assert.equal(await getTrackWaveform('missing'), undefined)

    for (const id of [track.id, 'missing']) {
      const response = await api.request(`/music/${id}/waveform?v=${WAVEFORM_VERSION}`)
      assert.equal(response.status, 404)
      assert.equal(response.headers.get('cache-control'), 'no-store')
    }
  })
})
