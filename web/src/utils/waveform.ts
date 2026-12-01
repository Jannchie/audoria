/*
 * A track's loudness along its length, as values in 0–1 evenly spaced in time.
 * The progress bar draws it as a row of bars. The real values are measured by
 * the API (api/src/waveform.ts) and fetched in composables/useWaveform.ts; how
 * many there are is the API's to decide, and whatever it sends is fitted to
 * the bars by `resampleLevels`.
 */

/**
 * The measurement the levels are asked for under: the API's WAVEFORM_VERSION,
 * to be raised along with it. Should the two ever differ, the API still
 * answers, only without letting the browser cache the response for good.
 */
export const WAVEFORM_VERSION = 1

/** More bytes than this are not a waveform, whatever the API measures in future. */
export const MAX_WAVEFORM_LEVELS = 8192

// As many as a bar some two thousand pixels wide has room to show.
const PLACEHOLDER_LEVELS = 512

// The API sends levels as one byte each.
const BYTE_MAX = 255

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
 * instead of them for a track that has none.
 */
export function placeholderLevels(seed: string, count = PLACEHOLDER_LEVELS): Float32Array {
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

/** Levels from the bytes the API sends. */
export function decodeLevels(bytes: ArrayLike<number>): Float32Array {
  return Float32Array.from(bytes, byte => byte / BYTE_MAX)
}
