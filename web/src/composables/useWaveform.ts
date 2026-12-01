import type { MaybeRefOrGetter, ShallowRef } from 'vue'
import { onScopeDispose, shallowRef, toValue, watch } from 'vue'
import { computeLevels, decodeLevels, encodeLevels, placeholderLevels, WAVEFORM_BUCKETS } from '../utils/waveform'
import { buildDownloadUrl } from './useMusic'

/*
 * Real waveforms for the progress bar.
 *
 * There is no server-side waveform, so the levels are measured here: the file
 * is fetched once more (the <audio> element streams it in ranges that cannot
 * be read back), decoded at a low sample rate and folded into
 * WAVEFORM_BUCKETS bytes, which are then kept in IndexedDB for good. To keep
 * that second download honest:
 *   - it only starts once a track has stayed current for a few seconds, so
 *     skipping through a list fetches nothing, and it is aborted when the
 *     track changes first;
 *   - it is skipped on a metered or slow connection, for very large files and
 *     for very long tracks;
 *   - until it is done, and whenever it is skipped or fails, the bar shows a
 *     placeholder shape derived from the track id.
 * Decoding itself runs off the main thread (decodeAudioData); folding the
 * decoded samples is a few milliseconds.
 */

const DB_NAME = 'audoria-waveforms'
// Bump when the meaning of the stored levels changes: old entries are dropped.
const DB_VERSION = 1
const STORE = 'levels'

// How long a track has to stay current before its file is fetched.
const SETTLE_MS = 3000
const MAX_FILE_BYTES = 48 * 1024 * 1024
const MAX_TRACK_SECONDS = 20 * 60
// The lowest rate every browser decodes to; loudness needs no more.
const DECODE_SAMPLE_RATE = 8000
const MEMORY_LIMIT = 200

const memory = new Map<string, Float32Array>()
const pending = new Map<string, Promise<Float32Array | null>>()
const jobs = new Map<string, AbortController>()
const interest = new Map<string, number>()

let dbPromise: Promise<IDBDatabase | null> | null = null

function openDb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null)
      return
    }
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION)
      request.addEventListener('upgradeneeded', () => {
        const db = request.result
        if (db.objectStoreNames.contains(STORE)) {
          db.deleteObjectStore(STORE)
        }
        db.createObjectStore(STORE)
      })
      request.addEventListener('success', () => resolve(request.result))
      request.addEventListener('error', () => resolve(null))
      request.addEventListener('blocked', () => resolve(null))
    }
    catch {
      // Private modes may refuse IndexedDB altogether.
      resolve(null)
    }
  })
  return dbPromise
}

async function readStored(id: string): Promise<Float32Array | null> {
  const db = await openDb()
  if (!db) {
    return null
  }
  return await new Promise((resolve) => {
    try {
      const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id)
      request.addEventListener('success', () => {
        const value = request.result as unknown
        resolve(value instanceof Uint8Array && value.length === WAVEFORM_BUCKETS ? decodeLevels(value) : null)
      })
      request.addEventListener('error', () => resolve(null))
    }
    catch {
      resolve(null)
    }
  })
}

async function writeStored(id: string, levels: Float32Array): Promise<void> {
  const db = await openDb()
  if (!db) {
    return
  }
  try {
    db.transaction(STORE, 'readwrite').objectStore(STORE).put(encodeLevels(levels), id)
  }
  catch {
    // A full or unavailable store only costs the cache.
  }
}

function remember(id: string, levels: Float32Array): void {
  memory.delete(id)
  memory.set(id, levels)
  if (memory.size > MEMORY_LIMIT) {
    const oldest = memory.keys().next().value
    if (oldest !== undefined) {
      memory.delete(oldest)
    }
  }
}

interface NetworkInformation {
  saveData?: boolean
  effectiveType?: string
}

function isConnectionConstrained(): boolean {
  const connection = (navigator as Navigator & { connection?: NetworkInformation }).connection
  if (!connection) {
    return false
  }
  return connection.saveData === true || connection.effectiveType === 'slow-2g' || connection.effectiveType === '2g'
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason)
    }, { once: true })
  })
}

async function measure(id: string, signal: AbortSignal): Promise<Float32Array | null> {
  if (typeof OfflineAudioContext === 'undefined' || isConnectionConstrained()) {
    return null
  }
  const response = await fetch(buildDownloadUrl(id), { credentials: 'include', signal })
  if (!response.ok) {
    return null
  }
  if (Number(response.headers.get('content-length') ?? 0) > MAX_FILE_BYTES) {
    await response.body?.cancel()
    return null
  }
  const data = await response.arrayBuffer()
  if (data.byteLength > MAX_FILE_BYTES) {
    return null
  }
  const context = new OfflineAudioContext(1, 1, DECODE_SAMPLE_RATE)
  const buffer = await context.decodeAudioData(data)
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i))
  return computeLevels(channels)
}

// Levels measured on an earlier visit.
async function lookup(id: string): Promise<Float32Array | null> {
  const stored = await readStored(id)
  if (stored) {
    remember(id, stored)
  }
  return stored
}

function load(id: string, duration: () => number | null | undefined): Promise<Float32Array | null> {
  const running = pending.get(id)
  if (running) {
    return running
  }
  const controller = new AbortController()
  jobs.set(id, controller)
  const job = (async () => {
    try {
      await sleep(SETTLE_MS, controller.signal)
      // The stored copy, if there is one, has been read by now.
      const known = memory.get(id)
      if (known) {
        return known
      }
      // Asked this late, the length is the new track's and not the one before it.
      if ((duration() ?? 0) > MAX_TRACK_SECONDS) {
        return null
      }
      const levels = await measure(id, controller.signal)
      if (levels) {
        remember(id, levels)
        void writeStored(id, levels)
      }
      return levels
    }
    catch {
      // Aborted, offline, or a format the browser cannot decode: the placeholder stays.
      return null
    }
    finally {
      pending.delete(id)
      jobs.delete(id)
    }
  })()
  pending.set(id, job)
  return job
}

function retain(id: string): void {
  interest.set(id, (interest.get(id) ?? 0) + 1)
}

function release(id: string): void {
  const count = (interest.get(id) ?? 1) - 1
  if (count > 0) {
    interest.set(id, count)
    return
  }
  interest.delete(id)
  // Nobody shows this track any more: stop waiting for, or downloading, its file.
  jobs.get(id)?.abort()
}

export interface WaveformOptions {
  /** Whether the file may be fetched and measured now. False keeps what is already known. Default true. */
  load?: MaybeRefOrGetter<boolean>
  /** Track length in seconds, when known: very long tracks are not measured. */
  duration?: MaybeRefOrGetter<number | null | undefined>
}

/**
 * The levels to draw for a track: the measured ones when they are known,
 * otherwise a placeholder that is replaced once they arrive.
 */
export function useWaveform(
  trackId: MaybeRefOrGetter<string | null | undefined>,
  options: WaveformOptions = {},
): {
  levels: ShallowRef<Float32Array>
  /** True once `levels` are measured from the audio rather than made up. */
  isReal: ShallowRef<boolean>
} {
  const levels = shallowRef<Float32Array>(placeholderLevels(''))
  const isReal = shallowRef(false)
  let retained: string | null = null

  function drop(): void {
    if (retained !== null) {
      release(retained)
      retained = null
    }
  }

  function apply(id: string, result: Float32Array | null): void {
    if (result && toValue(trackId) === id) {
      levels.value = result
      isReal.value = true
    }
  }

  watch(
    [() => toValue(trackId) ?? null, () => toValue(options.load) ?? true],
    ([id, mayLoad], previous) => {
      if (id !== previous?.[0]) {
        drop()
        const known = id === null ? undefined : memory.get(id)
        levels.value = known ?? placeholderLevels(id ?? '')
        isReal.value = known !== undefined
        if (id !== null && !known) {
          void lookup(id).then(result => apply(id, result))
        }
      }
      if (id === null || isReal.value || !mayLoad || retained === id) {
        return
      }
      retained = id
      retain(id)
      void load(id, () => toValue(options.duration)).then(result => apply(id, result))
    },
    { immediate: true },
  )

  onScopeDispose(drop)

  return { levels, isReal }
}
