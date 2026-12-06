<script setup lang="ts">
import type { ScoreFormat, ScoreSyncPoint, ScoreView as ScoreViewKind } from '../../api/types.gen'
import type { ScorePartInfo } from './scoreParts'
import * as alphaTab from '@coderline/alphatab'
import bravuraUrl from '@coderline/alphatab/font/Bravura.woff2?url'
import { useRafFn } from '@vueuse/core'
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { usePlaybackClock } from '../../composables/usePlaybackClock'
import { usePlaybackControls } from '../../composables/usePlaybackControls'
import { usePlayerState } from '../../composables/usePlayerState'
import { describeParts, loadScore, staffViews } from './scoreParts'

// Draws one part of a score with alphaTab, which is split into its own chunk (vite.config.ts),
// so the library and its font load only when a score is first shown. With `follow`, the cursor
// runs with the track's audio: alphaTab is told the time and asks the player to seek, play
// and pause, which keeps one clock for lyrics and score alike.

const props = defineProps<{
  format: ScoreFormat
  source: string
  partIndex: number
  /** Views to draw the part in; null leaves the source's own. */
  views: ScoreViewKind[] | null
  sync?: ScoreSyncPoint[]
  /** Run the cursor with the track's audio. */
  follow?: boolean
  /** Clicking a bar marks where it starts (`mark`) instead of seeking there. */
  marking?: boolean
}>()

const emit = defineEmits<{
  parts: [parts: ScorePartInfo[]]
  error: [message: string]
  mark: [point: Omit<ScoreSyncPoint, 'ms'>]
}>()

alphaTab.Logger.logLevel = alphaTab.LogLevel.None

const scrollElement = ref<HTMLDivElement | null>(null)
const surface = ref<HTMLDivElement | null>(null)
let api: alphaTab.AlphaTabApi | null = null
let score: alphaTab.model.Score | null = null
const isRendering = ref(false)

const { isPlaying, currentTime, duration } = usePlayerState()
const { seekTo } = usePlaybackControls()
const readTime = usePlaybackClock()

// Light marks over the player's dark backdrop.
const ink = '#f4f4f5'
const faint = 'rgba(244, 244, 245, 0.45)'

function externalOutput(): alphaTab.synth.IExternalMediaSynthOutput | null {
  const output = api?.player?.output as alphaTab.synth.IExternalMediaSynthOutput | undefined
  return output && 'updatePosition' in output ? output : null
}

function applySync(target: alphaTab.model.Score): void {
  target.applyFlatSyncPoints((props.sync ?? []).map(point => ({
    barIndex: point.bar,
    barPosition: point.position,
    barOccurence: point.occurrence,
    millisecondOffset: point.ms,
  })))
}

// What was last drawn, so the same part in the same views isn't drawn twice.
let drawn: { score: alphaTab.model.Score, track: number, views: string } | null = null

function render(): void {
  const instance = api
  const current = score
  const track = current?.tracks[props.partIndex] ?? current?.tracks[0]
  if (!instance || !current || !track) {
    return
  }
  const views = props.views?.join(',') ?? ''
  if (drawn?.score === current && drawn.track === track.index && drawn.views === views) {
    return
  }
  drawn = { score: current, track: track.index, views }
  if (props.views) {
    for (const staff of track.staves) {
      const views = staffViews(staff, props.views)
      staff.showStandardNotation = views.includes('score')
      staff.showTablature = views.includes('tabs')
      staff.showNumbered = views.includes('numbered')
      staff.showSlash = views.includes('slash')
    }
  }
  isRendering.value = true
  instance.renderScore(current, [track.index])
}

async function load(): Promise<void> {
  let loaded: alphaTab.model.Score
  try {
    loaded = loadScore(props.format, props.source, api!.settings)
  }
  catch (error) {
    score = null
    emit('error', error instanceof Error ? error.message : String(error))
    return
  }
  // The source's own display, kept before any view chosen here overwrites it.
  emit('parts', describeParts(loaded))
  applySync(loaded)
  score = loaded
  // Drawn once the parts are known, so the part the panel picks from them is the first drawn.
  await nextTick()
  render()
}

let isSeekingFromClick = false

function pushPosition(): void {
  externalOutput()?.updatePosition(readTime() * 1000)
}

const ticker = useRafFn(pushPosition, { immediate: false })

onMounted(() => {
  const instance = new alphaTab.AlphaTabApi(surface.value!, {
    core: {
      useWorkers: false,
      enableLazyLoading: true,
      smuflFontSources: new Map([[alphaTab.FontFileFormat.Woff2, bravuraUrl]]),
    },
    display: {
      layoutMode: alphaTab.LayoutMode.Page,
      scale: 0.9,
      resources: {
        staffLineColor: faint,
        barSeparatorColor: faint,
        barNumberColor: faint,
        mainGlyphColor: ink,
        secondaryGlyphColor: faint,
        scoreInfoColor: ink,
      },
    },
    player: {
      enablePlayer: Boolean(props.follow),
      playerMode: alphaTab.PlayerMode.EnabledExternalMedia,
      enableCursor: Boolean(props.follow),
      enableAnimatedBeatCursor: true,
      enableUserInteraction: true,
      // Clicks are handled below: changing this setting later would rebuild the player,
      // which stops and rewinds the track.
      enableSeekToClick: false,
      scrollElement: scrollElement.value!,
      scrollOffsetY: -40,
    },
  })
  api = instance

  instance.renderFinished.on(() => {
    isRendering.value = false
    pushPosition()
  })
  instance.error.on((error) => {
    emit('error', error.message)
  })
  instance.playerReady.on(() => {
    const output = externalOutput()
    if (!output) {
      return
    }
    // The track is driven from the player, never from here: alphaTab stops and rewinds its
    // own player whenever it draws anew, which must not reach the track. Only a click on a
    // beat seeks it.
    output.handler = {
      get backingTrackDuration() {
        return duration.value * 1000
      },
      playbackRate: 1,
      masterVolume: 1,
      seekTo: (time: number) => {
        if (isSeekingFromClick) {
          seekTo(time / 1000)
        }
      },
      play: () => {},
      pause: () => {},
    }
    pushPosition()
  })
  instance.beatMouseDown.on((beat) => {
    if (props.marking) {
      emit('mark', { bar: beat.voice.bar.index, position: 0, occurrence: 0 })
    }
    else if (props.follow) {
      // Through alphaTab, so the sync points place the beat in the audio; it seeks the track.
      isSeekingFromClick = true
      try {
        instance.tickPosition = beat.absolutePlaybackStart
      }
      finally {
        isSeekingFromClick = false
      }
    }
  })
  void load()
})

watch([() => props.format, () => props.source], load)
watch([() => props.partIndex, () => props.views?.join(',')], render)
watch(() => JSON.stringify(props.sync), () => {
  if (score) {
    applySync(score)
    api?.updateSyncPoints()
    pushPosition()
  }
})
watch(isPlaying, (playing) => {
  if (playing) {
    ticker.resume()
  }
  else {
    ticker.pause()
    // A paused cursor still moves with seeks.
    pushPosition()
  }
}, { immediate: true })
watch(currentTime, () => {
  if (!isPlaying.value) {
    pushPosition()
  }
})

onBeforeUnmount(() => {
  api?.destroy()
  api = null
})
</script>

<template>
  <div
    ref="scrollElement"
    class="score-view"
    :class="{ 'score-view--marking': marking }"
    :aria-busy="isRendering"
  >
    <div
      ref="surface"
      class="score-view__surface"
    />
  </div>
</template>

<style scoped>
.score-view {
  position: relative;
  height: 100%;
  overflow: auto;
  overscroll-behavior: contain;
}

.score-view__surface {
  min-height: 100%;
  padding-block: 0.75rem;
  box-sizing: border-box;
}

.score-view--marking :deep(.at-surface) {
  cursor: crosshair;
}

/* alphaTab's cursors and highlights, in the player's light-on-dark */
.score-view :deep(.at-cursor-bar) {
  background: rgba(255, 255, 255, 0.08);
}

.score-view :deep(.at-cursor-beat) {
  background: rgba(255, 255, 255, 0.85);
  width: 2px;
}

.score-view :deep(.at-highlight *) {
  fill: #fff;
  stroke: #fff;
}

.score-view :deep(.at-selection div) {
  background: rgba(255, 255, 255, 0.12);
}
</style>
