import type { MaybeRefOrGetter } from 'vue'
import { toValue, watch } from 'vue'
import { extractCoverLights, NEUTRAL_LIGHT } from '../utils/colorPalette'
import { thumbhashLightColor } from '../utils/thumbhash'

// The interface is neutral; its one touch of colour is the current track's
// cover, mirrored to `--track-c` on <html> so plain CSS can use it anywhere,
// sparingly: the "now playing" bars, the played part of the waveform.
let current = ''

function apply(color: string): void {
  // A custom property on the root restyles the whole page; skip no-ops, which
  // are common when consecutive tracks share an album cover.
  if (color === current) {
    return
  }
  current = color
  document.documentElement.style.setProperty('--track-c', color)
}

/**
 * Keeps the shared track light in step with a cover. Called once, by the
 * PlayerBar, which owns the current track.
 */
export function syncTrackLight(
  coverUrl: MaybeRefOrGetter<string>,
  thumbhash: MaybeRefOrGetter<string | null | undefined>,
): void {
  watch(
    [() => toValue(coverUrl), () => toValue(thumbhash)],
    ([url, hash]) => {
      // The thumbhash answers at once; the palette refines it when the image arrives.
      apply(thumbhashLightColor(hash) ?? NEUTRAL_LIGHT)
      if (!url) {
        return
      }
      extractCoverLights(url)
        .then((next) => {
          if (toValue(coverUrl) === url) {
            apply(next[0] ?? NEUTRAL_LIGHT)
          }
        })
        .catch(() => {
          // An unreadable cover keeps the thumbhash colour.
        })
    },
    { immediate: true },
  )
}
