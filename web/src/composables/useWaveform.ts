import type { ComputedRef, MaybeRefOrGetter } from 'vue'
import { useQuery } from '@tanstack/vue-query'
import { computed, toValue } from 'vue'
import { getMusicByIdWaveform } from '../api/sdk.gen'
import { decodeLevels, MAX_WAVEFORM_LEVELS, placeholderLevels, WAVEFORM_VERSION } from '../utils/waveform'

/*
 * Real waveforms for the progress bar.
 *
 * The API measures a track's levels once, when it stores the file, and serves
 * them as bytes that stay the same for as long as WAVEFORM_VERSION does. So a
 * waveform is asked for once and never again; the browser's cache, which may
 * keep the response for good, covers the next visit. Until the levels arrive,
 * and for a track that has none, the bar shows a placeholder shape derived
 * from the track id.
 */

/** A track's measured levels; null when the API has none for it. */
async function fetchLevels(id: string): Promise<Float32Array | null> {
  const { data, response } = await getMusicByIdWaveform({
    path: { id },
    query: { v: WAVEFORM_VERSION },
    parseAs: 'arrayBuffer',
  })
  // No response at all when the request itself failed, as it does offline.
  if (response?.status === 404) {
    return null
  }
  if (!response?.ok) {
    throw new Error(`Waveform request failed${response ? ` with ${response.status}` : ''}`)
  }
  // parseAs makes the body an ArrayBuffer; the generated type only knows it is binary.
  const bytes = new Uint8Array(data as unknown as ArrayBuffer)
  if (bytes.length === 0 || bytes.length > MAX_WAVEFORM_LEVELS) {
    throw new Error(`Unexpected waveform of ${bytes.length} bytes`)
  }
  return decodeLevels(bytes)
}

/**
 * The levels to draw for a track: the measured ones when they are known,
 * otherwise a placeholder that is replaced once they arrive.
 */
export function useWaveform(trackId: MaybeRefOrGetter<string | null | undefined>): {
  levels: ComputedRef<Float32Array>
} {
  const id = computed(() => toValue(trackId) ?? null)

  const { data } = useQuery({
    queryKey: computed(() => ['waveform', id.value, WAVEFORM_VERSION] as const),
    queryFn: ({ queryKey }) => fetchLevels(queryKey[1]!),
    enabled: computed(() => id.value !== null),
    staleTime: Infinity,
    // A couple of kilobytes per track, kept while the page lives: a track that
    // comes round again then shows its levels at once, not its placeholder first.
    gcTime: Infinity,
    // A failed request leaves the placeholder, and is made again the next time
    // the track is shown. The absence of a waveform is an answer, not a failure.
    retry: false,
  })

  // Only worked out when it is needed: not for a track whose levels are already known.
  const placeholder = computed(() => placeholderLevels(id.value ?? ''))
  const levels = computed(() => data.value ?? placeholder.value)

  return { levels }
}
