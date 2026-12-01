/**
 * A track's loudness along its length, as `WAVEFORM_BUCKETS` values in 0–1.
 * The progress bar draws it as a row of bars; see composables/useWaveform.ts
 * for where the real values come from and when.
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

function hashSeed(seed: string): number {
  let hash = 2_166_136_261
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.codePointAt(i) ?? 0
    hash = Math.imul(hash, 16_777_619)
  }
  return hash >>> 0
}

// mulberry32: small, fast, and the same sequence for the same seed everywhere.
function createRandom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6D_2B_79_F5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t)
}

// Smooth noise through `points` random values, sampled at `count` positions.
function valueNoise(random: () => number, points: number, count: number): Float32Array {
  const knots = Float32Array.from({ length: points + 1 }, () => random())
  const out = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const position = (i / count) * points
    const index = Math.floor(position)
    const blend = smoothstep(position - index)
    out[i] = knots[index] * (1 - blend) + knots[index + 1] * blend
  }
  return out
}

/**
 * A plausible waveform made from nothing but `seed` (the track id): the same
 * track always gets the same shape. Shown until the real levels are known, and
 * instead of them when they cannot be computed.
 */
export function placeholderLevels(seed: string, count = WAVEFORM_BUCKETS): Float32Array {
  const random = createRandom(hashSeed(seed))
  // Sections of a song, phrases within them, and a little grain on top.
  const sections = valueNoise(random, 6, count)
  const phrases = valueNoise(random, 28, count)
  const grain = valueNoise(random, 140, count)
  const out = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const position = i / (count - 1)
    // Songs tend to start and end quieter than they run.
    const edge = Math.min(1, position / 0.06, (1 - position) / 0.08)
    const envelope = 0.55 + 0.45 * smoothstep(Math.max(0, edge))
    const level = 0.28 + 0.4 * sections[i] + 0.22 * phrases[i] + 0.14 * grain[i]
    out[i] = Math.max(0.06, Math.min(1, level * envelope))
  }
  return out
}

/**
 * Folds decoded audio into `count` loudness values. Each is the RMS of its
 * slice over all channels, relative to the track's own loud passages: RMS
 * rather than peak, because the peaks of a mastered track touch the ceiling
 * almost everywhere and would say nothing about where it gets loud.
 */
export function computeLevels(channels: readonly Float32Array[], count = WAVEFORM_BUCKETS): Float32Array {
  const length = channels[0]?.length ?? 0
  const out = new Float32Array(count)
  if (length === 0) {
    return out
  }
  const perBucket = length / count
  for (let bucket = 0; bucket < count; bucket++) {
    const start = Math.floor(bucket * perBucket)
    const end = Math.max(start + 1, Math.min(length, Math.floor((bucket + 1) * perBucket)))
    let sum = 0
    let samples = 0
    for (const channel of channels) {
      for (let i = start; i < end && i < channel.length; i++) {
        sum += channel[i] * channel[i]
        samples += 1
      }
    }
    out[bucket] = samples > 0 ? Math.sqrt(sum / samples) : 0
  }

  const sorted = Float32Array.from(out).sort()
  const reference = sorted[Math.min(count - 1, Math.floor(count * REFERENCE_PERCENTILE))]
  if (reference <= 0) {
    return out.fill(0)
  }
  for (let bucket = 0; bucket < count; bucket++) {
    out[bucket] = Math.min(1, out[bucket] / reference) ** CONTRAST
  }
  return out
}

/** Fits levels to `count` bars: the mean of the levels each bar covers. */
export function resampleLevels(levels: ArrayLike<number>, count: number): number[] {
  const size = levels.length
  if (count <= 0 || size === 0) {
    return []
  }
  const out: number[] = []
  const step = size / count
  for (let bar = 0; bar < count; bar++) {
    const start = Math.min(size - 1, Math.floor(bar * step))
    const end = Math.max(start + 1, Math.min(size, Math.floor((bar + 1) * step)))
    let sum = 0
    for (let i = start; i < end; i++) {
      sum += levels[i]
    }
    out.push(sum / (end - start))
  }
  return out
}

/** One byte per level, for storage. */
export function encodeLevels(levels: ArrayLike<number>): Uint8Array {
  return Uint8Array.from(levels, level => Math.round(Math.max(0, Math.min(1, level)) * BYTE_MAX))
}

export function decodeLevels(bytes: ArrayLike<number>): Float32Array {
  return Float32Array.from(bytes, byte => byte / BYTE_MAX)
}
