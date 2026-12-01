import type { LyricLine } from './useLyrics'
import { computed, ref } from 'vue'
import { findLyricLineAtTime } from './useLyrics'
import { usePlayerState } from './usePlayerState'

/**
 * What a seek row shows around its WaveformProgress: the time beside the bar,
 * which follows the pointer during a drag, and the lyric under the pointer.
 * One per row, because a drag belongs to the bar it happens on.
 */
export function usePlayerSeek(lines: () => LyricLine[] | null | undefined) {
  const { currentTime } = usePlayerState()

  // The position under the pointer while the bar is dragged; WaveformProgress
  // reports it through its `scrub` event.
  const scrubTime = ref<number | null>(null)

  const displayedCurrentTime = computed(() => scrubTime.value ?? currentTime.value)

  function lyricAt(seconds: number): string | null {
    return findLyricLineAtTime(lines(), seconds)?.text || null
  }

  return {
    displayedCurrentTime,
    lyricAt,
    scrubTime,
  }
}
