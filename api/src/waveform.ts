import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'

/*
 * A track's loudness along its length, as WAVEFORM_BUCKETS values in 0–1: the
 * shape the progress bar draws. It is measured once, when a track is stored,
 * so that no client has to download and decode the audio a second time.
 *
 * Each value is the RMS of its slice over all channels, relative to the
 * track's own loud passages: RMS rather than peak, because the peaks of a
 * mastered track touch the ceiling almost everywhere and would say nothing
 * about where it gets loud.
 */
export const WAVEFORM_BUCKETS = 512

// Levels are stored as one byte each.
const BYTE_MAX = 255
// The loudest stretch a track is scaled against: high enough to ignore a
// single spike, low enough that a loud master still reaches the top.
const REFERENCE_PERCENTILE = 0.95
// Above 1, quiet passages drop further below loud ones. Modern masters sit
// within a few dB of their ceiling; without this they draw as a flat block.
const CONTRAST = 1.25

// Loudness needs no more bandwidth than this, and it keeps the decode cheap.
const DECODE_SAMPLE_RATE = 8000
// Stereo rather than mono: a mono downmix cancels whatever differs between the
// channels, so a wide passage would read quieter than it sounds.
const DECODE_CHANNELS = 2
const BYTES_PER_SAMPLE = 2
const SAMPLE_SCALE = 32_768
// The track's length is unknown until the decoder is done, so the PCM is
// reduced to the energy of short windows as it arrives (8 ms each) and those
// are folded into buckets at the end. An hour of audio is then a few megabytes
// of sums instead of all of its samples.
const WINDOW_SAMPLES = 64 * DECODE_CHANNELS

/**
 * Folds 16-bit little-endian PCM, fed in chunks of any size, into loudness
 * levels. Channels are read interleaved and all count towards a level.
 */
export class LoudnessMeter {
  private sums = new Float64Array(4096)
  // Windows in `sums`, the last of which may still be filling.
  private windows = 0
  private fill = 0
  private total = 0
  // A sample cut in half by a chunk boundary.
  private pendingByte: number | null = null

  private add(sample: number): void {
    if (this.fill === 0) {
      if (this.windows === this.sums.length) {
        const grown = new Float64Array(this.sums.length * 2)
        grown.set(this.sums)
        this.sums = grown
      }
      this.windows += 1
    }
    const value = sample / SAMPLE_SCALE
    this.sums[this.windows - 1] += value * value
    this.fill = (this.fill + 1) % WINDOW_SAMPLES
    this.total += 1
  }

  push(chunk: Uint8Array): void {
    const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    let offset = 0
    if (this.pendingByte !== null && bytes.length > 0) {
      this.add(Buffer.from([this.pendingByte, bytes[0]]).readInt16LE(0))
      this.pendingByte = null
      offset = 1
    }
    for (; offset + BYTES_PER_SAMPLE <= bytes.length; offset += BYTES_PER_SAMPLE) {
      this.add(bytes.readInt16LE(offset))
    }
    if (offset < bytes.length) {
      this.pendingByte = bytes[offset]
    }
  }

  /** How many samples were read, over all channels. */
  get sampleCount(): number {
    return this.total
  }

  levels(count = WAVEFORM_BUCKETS): Float32Array {
    const out = new Float32Array(count)
    const windows = this.windows
    if (windows === 0) {
      return out
    }
    // Every window is full except possibly the last.
    const lastWindowSamples = this.total - (windows - 1) * WINDOW_SAMPLES
    const perBucket = windows / count
    for (let bucket = 0; bucket < count; bucket++) {
      const start = Math.min(windows - 1, Math.floor(bucket * perBucket))
      const end = Math.max(start + 1, Math.min(windows, Math.floor((bucket + 1) * perBucket)))
      let sum = 0
      let samples = 0
      for (let i = start; i < end; i++) {
        sum += this.sums[i]
        samples += i === windows - 1 ? lastWindowSamples : WINDOW_SAMPLES
      }
      out[bucket] = Math.sqrt(sum / samples)
    }
    return normalizeLevels(out)
  }
}

/** Scales RMS values, in place, against the track's own loud passages. */
export function normalizeLevels(levels: Float32Array): Float32Array {
  const count = levels.length
  if (count === 0) {
    return levels
  }
  const sorted = Float32Array.from(levels).sort()
  const reference = sorted[Math.min(count - 1, Math.floor(count * REFERENCE_PERCENTILE))]
  if (reference <= 0) {
    return levels.fill(0)
  }
  for (let i = 0; i < count; i++) {
    levels[i] = Math.min(1, levels[i] / reference) ** CONTRAST
  }
  return levels
}

/**
 * Levels as they are kept in the `tracks.waveform` column: one byte each, in
 * base64. Text rather than a blob because the D1 runtime sends its parameters
 * as JSON, which cannot carry bytes.
 */
export function encodeWaveform(levels: ArrayLike<number>): string {
  const bytes = Uint8Array.from(levels, level => Math.round(Math.max(0, Math.min(1, level)) * BYTE_MAX))
  return Buffer.from(bytes).toString('base64')
}

/** The stored levels as bytes, 0–255 each; null when the value is not a waveform. */
export function decodeWaveform(stored: string | null): Uint8Array<ArrayBuffer> | null {
  if (!stored) {
    return null
  }
  const bytes = Buffer.from(stored, 'base64')
  return bytes.length === WAVEFORM_BUCKETS ? new Uint8Array(bytes) : null
}

/**
 * Decodes an audio file with ffmpeg and measures its waveform, ready to store.
 * Null when ffmpeg is missing, fails, or finds no audio: the track is then
 * kept without one, and clients draw a placeholder.
 */
export async function measureWaveform(filePath: string): Promise<string | null> {
  try {
    const meter = new LoudnessMeter()
    await new Promise<void>((resolve, reject) => {
      const proc = spawn('ffmpeg', [
        '-v',
        'error',
        '-nostdin',
        '-i',
        filePath,
        '-map',
        '0:a:0',
        '-ac',
        `${DECODE_CHANNELS}`,
        '-ar',
        `${DECODE_SAMPLE_RATE}`,
        '-f',
        's16le',
        '-',
      ], { stdio: ['ignore', 'pipe', 'pipe'] })
      let stderr = ''
      proc.stdout.on('data', (chunk: Buffer) => {
        meter.push(chunk)
      })
      proc.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString()
      })
      proc.on('error', reject)
      proc.on('close', (code) => {
        if (code === 0) {
          resolve()
        }
        else {
          reject(new Error(stderr.trim() || `ffmpeg exited with code ${code}`))
        }
      })
    })
    return meter.sampleCount > 0 ? encodeWaveform(meter.levels()) : null
  }
  catch (error) {
    console.warn(`Waveform measurement failed: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}
