import { Buffer } from 'node:buffer'
import { runMediaTool } from './ffmpeg.js'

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

/*
 * Which measurement the stored levels come from. A client asks for a waveform
 * under this number (`?v=`), and only an answer to the current one may be
 * cached for good, so raising it is what gets re-measured levels past the
 * caches. Raise it with any change here that gives a track different levels
 * (the web client asks under its own copy, in web/src/utils/waveform.ts), and
 * run `backfill:waveforms --all` right after the deploy: until a track has
 * been measured again, its old levels are served under the new number.
 */
export const WAVEFORM_VERSION = 1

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

// Samples are read through an Int16Array, which has the byte order of the host.
const HOST_IS_LITTLE_ENDIAN = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1

/** Whole 16-bit little-endian samples as numbers, without copying them where that is possible. */
function toSamples(bytes: Uint8Array): Int16Array {
  const count = bytes.byteLength / BYTES_PER_SAMPLE
  if (!HOST_IS_LITTLE_ENDIAN) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    return Int16Array.from({ length: count }, (_, index) => view.getInt16(index * BYTES_PER_SAMPLE, true))
  }
  // A view of samples has to start on a sample boundary of the underlying
  // buffer, which a chunk taken up after an odd byte does not.
  const aligned = bytes.byteOffset % BYTES_PER_SAMPLE === 0 ? bytes : new Uint8Array(bytes)
  return new Int16Array(aligned.buffer, aligned.byteOffset, count)
}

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

  // This loop sees every sample of every track, so it works a window at a
  // time on plain integers. Nothing is lost by that: the squares of a window
  // add up to far less than 2^53, and the scale is a power of two, so the
  // result is exactly the sum of the scaled squares.
  private add(samples: Int16Array): void {
    const count = samples.length
    let index = 0
    while (index < count) {
      if (this.fill === 0) {
        if (this.windows === this.sums.length) {
          const grown = new Float64Array(this.sums.length * 2)
          grown.set(this.sums)
          this.sums = grown
        }
        this.windows += 1
      }
      const end = Math.min(count, index + WINDOW_SAMPLES - this.fill)
      this.fill = (this.fill + end - index) % WINDOW_SAMPLES
      let energy = 0
      for (; index < end; index++) {
        energy += samples[index] * samples[index]
      }
      this.sums[this.windows - 1] += energy / (SAMPLE_SCALE * SAMPLE_SCALE)
    }
    this.total += count
  }

  push(chunk: Uint8Array): void {
    if (chunk.length === 0) {
      return
    }
    let offset = 0
    if (this.pendingByte !== null) {
      // Int16Array wraps the 16 bits into a signed sample.
      this.add(Int16Array.of(this.pendingByte | (chunk[0] << 8)))
      this.pendingByte = null
      offset = 1
    }
    const end = chunk.length - ((chunk.length - offset) % BYTES_PER_SAMPLE)
    this.add(toSamples(chunk.subarray(offset, end)))
    if (end < chunk.length) {
      this.pendingByte = chunk[end]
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
    await runMediaTool('ffmpeg', [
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
    ], chunk => meter.push(chunk))
    return meter.sampleCount > 0 ? encodeWaveform(meter.levels()) : null
  }
  catch (error) {
    console.warn(`Waveform measurement failed: ${error instanceof Error ? error.message : String(error)}`)
    return null
  }
}
