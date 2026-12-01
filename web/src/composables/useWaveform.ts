import type { MaybeRefOrGetter, ShallowRef } from 'vue'
import { shallowRef, toValue, watch } from 'vue'
import { getMusicByIdWaveform } from '../api/sdk.gen'
import { decodeLevels, placeholderLevels, WAVEFORM_BUCKETS } from '../utils/waveform'

/*
 * Real waveforms for the progress bar.
 *
 * The API measures a track's levels once, when it stores the file, and serves
 * them as WAVEFORM_BUCKETS bytes that never change. The response is cached by
 * the browser for good, so all that is kept here is what this page has
 * already asked for. Until the levels arrive, and for a track that has none,
 * the bar shows a placeholder shape derived from the track id.
 */

const MEMORY_LIMIT = 200

// null: the API has no waveform for this track.
const memory = new Map<string, Float32Array | null>()
const pending = new Map<string, Promise<Float32Array | null>>()

function remember(id: string, levels: Float32Array | null): void {
  memory.delete(id)
  memory.set(id, levels)
  if (memory.size > MEMORY_LIMIT) {
    const oldest = memory.keys().next().value
    if (oldest !== undefined) {
      memory.delete(oldest)
    }
  }
}

async function request(id: string): Promise<Float32Array | null> {
  const { data, response } = await getMusicByIdWaveform({ path: { id }, parseAs: 'arrayBuffer' })
  if (response.status === 404) {
    remember(id, null)
    return null
  }
  // parseAs makes the body an ArrayBuffer; the generated type only knows it is binary.
  const bytes = response.ok ? new Uint8Array(data as unknown as ArrayBuffer) : null
  if (bytes?.length !== WAVEFORM_BUCKETS) {
    // A server error or an unexpected body: not remembered, so it is asked for again.
    return null
  }
  const levels = decodeLevels(bytes)
  remember(id, levels)
  return levels
}

function load(id: string): Promise<Float32Array | null> {
  let job = pending.get(id)
  if (!job) {
    // Offline or interrupted: the placeholder stays.
    job = request(id).catch(() => null).finally(() => pending.delete(id))
    pending.set(id, job)
  }
  return job
}

/**
 * The levels to draw for a track: the measured ones when they are known,
 * otherwise a placeholder that is replaced once they arrive.
 */
export function useWaveform(trackId: MaybeRefOrGetter<string | null | undefined>): {
  levels: ShallowRef<Float32Array>
} {
  const levels = shallowRef<Float32Array>(placeholderLevels(''))

  watch(
    () => toValue(trackId) ?? null,
    (id) => {
      const known = id === null ? null : memory.get(id)
      levels.value = known ?? placeholderLevels(id ?? '')
      if (id === null || known !== undefined) {
        return
      }
      void load(id).then((result) => {
        // The track may have changed while its levels were on the way.
        if (result && toValue(trackId) === id) {
          levels.value = result
        }
      })
    },
    { immediate: true },
  )

  return { levels }
}
