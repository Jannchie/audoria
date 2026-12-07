<script setup lang="ts">
import type { LyricsDoc } from '@audoria/lyrics-core'
import type { RubySegment } from '../composables/useFurigana'
import { shiftLyricsDoc } from '@audoria/lyrics-core'
import { usePreferredReducedMotion, useRafFn, useStorage } from '@vueuse/core'
import { computed, defineAsyncComponent, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import HoloCoverArt from '../components/HoloCoverArt.vue'
import IconButton from '../components/IconButton.vue'
import MetadataEditDialog from '../components/MetadataEditDialog.vue'
import ScorePanel from '../components/ScorePanel.vue'
import SeekRow from '../components/SeekRow.vue'
import { useAuth } from '../composables/useAuth'
import { useCoverPalette } from '../composables/useCoverPalette'
import { useDragScroll } from '../composables/useDragScroll'
import { applyReadingCorrection, useFurigana } from '../composables/useFurigana'
import { layoutLyricLine, useLyrics, useLyricsDoc } from '../composables/useLyrics'
import { resolveApiUrl, useUpdateLyrics } from '../composables/useMusic'
import { usePlaybackClock } from '../composables/usePlaybackClock'
import { usePlaybackControls } from '../composables/usePlaybackControls'
import { usePlayerPage } from '../composables/usePlayerPage'
import { usePlayerState } from '../composables/usePlayerState'
import { useQueuePanel } from '../composables/useQueuePanel'
import { useTrackScores } from '../composables/useScores'
import { useSettings } from '../composables/useSettings'
import { formatPlaybackTime, formatTrackSpecs } from '../utils/audio'
import { getSourceDisplay } from '../utils/source'

// three.js is heavy: the animated background loads only when the player opens.
const ShaderGradient = defineAsyncComponent(() => import('@shader-gradient/vue').then(module => module.ShaderGradient))
const ShaderGradientCanvas = defineAsyncComponent(() => import('@shader-gradient/vue').then(module => module.ShaderGradientCanvas))

const { t } = useI18n()
const { coverEffect, coverEffectEnabled } = useSettings()
const { leave: leavePlayerPage } = usePlayerPage()
const { toggle: toggleQueuePanel, isOpen: isQueueOpen } = useQueuePanel()
const lyricShiftMs = ref(100)
const lyricError = ref('')
const isLyricsToolbarOpen = ref(false)
const updateLyricsMutation = useUpdateLyrics()
const {
  isPlaying,
  currentTime,
  playMode,
  setPlaying,
  cyclePlayMode,
} = usePlayerState()
// The same track and transport as the player bar: one implementation for both.
const {
  currentTrack,
  resolvedCurrentTrackId,
  playModeIcon,
  playModeLabel,
  next,
  previous,
  seekTo,
  togglePlay,
} = usePlaybackControls()

const lyricsContainer = ref<HTMLDivElement | null>(null)
const { isDragging: isLyricsDragging, isDragScrolling: isLyricsDragScrolling } = useDragScroll(lyricsContainer)

const currentTrackCoverUrl = computed(() => {
  if (!currentTrack.value?.coverUrl) {
    return ''
  }
  return resolveApiUrl(currentTrack.value.coverUrl)
})

// ---- Animated gradient background, coloured from the cover ----
const prefersReducedMotion = usePreferredReducedMotion()
// The thumbnail is plenty for a palette, and the player bar reads the same URL
// for its light, so both share one extraction.
const coverThumbUrl = computed(() => {
  const url = currentTrack.value?.coverThumbUrl ?? currentTrack.value?.coverUrl
  return url ? resolveApiUrl(url) : ''
})
const { colors: paletteColors } = useCoverPalette(coverThumbUrl)

const canvasProps = {
  pixelDensity: 1.5,
  fov: 45,
  preserveDrawingBuffer: false,
} as const

const gradientProps = computed(() => ({
  preset: 'deepOcean' as const,
  type: 'sphere' as const,
  // Paused playback dims the background anyway; stop drawing frames then too.
  animate: (prefersReducedMotion.value === 'reduce' || !isPlaying.value ? 'off' : 'on') as 'on' | 'off',
  uTime: 0,
  uSpeed: 0.15,
  uStrength: 1.8,
  uDensity: 0.9,
  uFrequency: 4,
  uAmplitude: 2.5,
  range: false,
  rangeStart: 0,
  rangeEnd: 40,
  loop: false,
  loopDuration: 8,
  positionX: 0,
  positionY: 0,
  positionZ: 0,
  rotationX: 0,
  rotationY: 0,
  rotationZ: 120,
  color1: paletteColors.value[0],
  color2: paletteColors.value[1],
  color3: paletteColors.value[2],
  reflection: 0.4,
  wireframe: false,
  shader: 'aurora',
  cAzimuthAngle: 200,
  cPolarAngle: 110,
  cDistance: 1.8,
  cameraZoom: 13.5,
  lightType: '3d' as const,
  brightness: 1.4,
  envPreset: 'city' as const,
  grain: 'on' as const,
  grainBlending: 0.6,
  toggleAxis: false,
  smoothTime: 0.18,
  enableTransition: true,
  enableCameraControls: true,
  enableCameraUpdate: true,
}))
const currentTrackForegroundMaskUrl = computed(() => {
  if (!currentTrack.value?.coverUrl) {
    return ''
  }
  return resolveApiUrl(`/music/${currentTrack.value.id}/cover/mask`)
})

const title = computed(() => currentTrack.value?.title || currentTrack.value?.filename || t('player.noTrackSelected'))
const artist = computed(() => currentTrack.value?.artists || t('player.unknownArtist'))
const album = computed(() => currentTrack.value?.album || '')
const trackSpecs = computed(() => currentTrack.value ? formatTrackSpecs(currentTrack.value) : '')
const currentLyrics = computed(() => currentTrack.value?.lyrics)
const isSavingLyrics = computed(() => updateLyricsMutation.isPending.value)

const lyricsDoc = useLyricsDoc(() => currentTrack.value)
const ttmlExportUrl = computed(() => currentTrack.value ? resolveApiUrl(`/music/${encodeURIComponent(currentTrack.value.id)}/lyrics/ttml`) : undefined)
const { parsed, isTimeSynced, plainText, currentLineIndex } = useLyrics(() => lyricsDoc.value)

const hasLyrics = computed(() => Boolean(currentLyrics.value?.trim()))

// Sheet music sits beside the lyrics: a tab per score, the lyrics first. What was last shown
// for a track is shown again; a track without lyrics opens on its first score.
const scoresQuery = useTrackScores(() => currentTrack.value?.id)
const scores = computed(() => scoresQuery.data.value ?? [])
const panelChoices = useStorage<Record<string, string>>('audoria:player-panel', {})
const shownScore = computed(() => {
  const trackId = currentTrack.value?.id
  const picked = trackId ? panelChoices.value[trackId] : undefined
  if (picked === 'lyrics') {
    return null
  }
  return scores.value.find(score => score.id === picked) ?? (hasLyrics.value ? null : scores.value[0] ?? null)
})
const trackSource = computed(() => currentTrack.value?.source ? getSourceDisplay(currentTrack.value.source) : null)

// Lyrics and their tools stand aside while a score is shown.
const showsLyricTools = computed(() => hasLyrics.value && !shownScore.value)

function showPanel(panel: string): void {
  const trackId = currentTrack.value?.id
  if (trackId) {
    panelChoices.value = { ...panelChoices.value, [trackId]: panel }
  }
}

const { isGuest } = useAuth()
const {
  enabled: isFuriganaEnabled,
  hasJapanese,
  segmentsByCue: furiganaByCue,
} = useFurigana(() => currentTrack.value?.id, () => currentLyrics.value)
const lineLayouts = computed(() => parsed.value?.map(line => layoutLyricLine(line.words, furiganaByCue.value[line.id])) ?? [])
const isFuriganaEditing = ref(false)
const editingReading = ref<{ cueId: string, index: number } | null>(null)
const editingReadingValue = ref('')
const KANJI_RE = /\p{Script=Han}/u
const KANA_RE = /[\p{Script=Hiragana}\p{Script=Katakana}]/u

function lyricLang(text: string): string | undefined {
  return KANA_RE.test(text) ? 'ja' : undefined
}

function isRubyEditable(segment: RubySegment): boolean {
  return isFuriganaEditing.value && KANJI_RE.test(segment.text)
}

function isEditingReading(cueId: string, index: number): boolean {
  return editingReading.value?.cueId === cueId && editingReading.value.index === index
}

function toggleFurigana(): void {
  isFuriganaEnabled.value = !isFuriganaEnabled.value
  if (!isFuriganaEnabled.value) {
    isFuriganaEditing.value = false
    editingReading.value = null
  }
}

async function handleRubyClick(event: MouseEvent, cueId: string, index: number, segment: RubySegment): Promise<void> {
  if (!isRubyEditable(segment)) {
    return
  }
  // In edit mode a click on a word edits its reading instead of seeking to the line.
  event.stopPropagation()
  editingReading.value = { cueId, index }
  editingReadingValue.value = segment.ruby ?? ''
  await nextTick()
  const input = document.querySelector<HTMLInputElement>('.lyric-ruby-input')
  input?.focus()
  input?.select()
}

function cancelReadingEdit(): void {
  editingReading.value = null
}

function handleReadingEnter(event: KeyboardEvent): void {
  // Enter also confirms an IME candidate while composing kana; only a plain Enter saves.
  if (event.isComposing) {
    return
  }
  event.preventDefault()
  saveReadingEdit().catch(() => {})
}

async function saveReadingEdit(): Promise<void> {
  const target = editingReading.value
  const track = currentTrack.value
  const doc = lyricsDoc.value
  const segments = target ? furiganaByCue.value[target.cueId] : undefined
  editingReading.value = null
  if (!target || !track || !doc || !segments || isSavingLyrics.value) {
    return
  }
  await saveLyricsDoc(track.id, doc, applyReadingCorrection(doc, target.cueId, segments, target.index, editingReadingValue.value))
}

async function saveLyricsDoc(trackId: string, doc: LyricsDoc, nextDoc: LyricsDoc): Promise<void> {
  if (nextDoc === doc) {
    return
  }
  lyricError.value = ''
  try {
    await updateLyricsMutation.mutateAsync({ id: trackId, doc: nextDoc })
  }
  catch (error) {
    lyricError.value = error instanceof Error ? error.message : t('player.lyrics.saveFailed')
  }
}

const isEditOpen = ref(false)
function openEdit(): void {
  if (!currentTrack.value) {
    return
  }
  isEditOpen.value = true
}
function closeEdit(): void {
  isEditOpen.value = false
}

function toggleLyricsToolbar(): void {
  isLyricsToolbarOpen.value = !isLyricsToolbarOpen.value
}

function handleLyricClick(line: { time: number }): void {
  seekTo(line.time)
  if (!isPlaying.value) {
    setPlaying(true)
  }
}

function handleLyricShiftInput(event: Event): void {
  const input = event.target as HTMLInputElement
  const nextShift = Number(input.value)
  if (!Number.isFinite(nextShift)) {
    return
  }
  lyricShiftMs.value = Math.max(1, Math.round(Math.abs(nextShift)))
}

async function shiftCurrentLyrics(direction: -1 | 1): Promise<void> {
  const track = currentTrack.value
  const doc = lyricsDoc.value
  if (!track || !doc || isSavingLyrics.value) {
    return
  }
  await saveLyricsDoc(track.id, doc, shiftLyricsDoc(doc, direction * lyricShiftMs.value))
}

// Word-by-word highlighting: each frame, every timed piece of the active line gets its progress
// as `--p`, written straight to the DOM so Vue doesn't re-render at frame rate.
const readPlaybackTime = usePlaybackClock()
function updateWordProgress(): void {
  const index = currentLineIndex.value
  if (!parsed.value?.[index]?.wordTimed) {
    return
  }
  const line = lyricsContainer.value?.querySelector(`[data-lyric-index="${index}"]`)
  if (!line) {
    return
  }
  const timeMs = readPlaybackTime() * 1000
  for (const element of line.querySelectorAll<HTMLElement>('[data-begin]')) {
    const begin = Number(element.dataset.begin)
    const end = Number(element.dataset.end)
    const progress = end > begin ? Math.min(1, Math.max(0, (timeMs - begin) / (end - begin))) : Number(timeMs >= begin)
    element.style.setProperty('--p', progress.toFixed(3))
  }
}
// Animate only while playing; otherwise progress changes only when the line or lyrics do.
const wordProgressLoop = useRafFn(updateWordProgress, { immediate: false })
watch(isPlaying, playing => playing ? wordProgressLoop.resume() : wordProgressLoop.pause(), { immediate: true })
watch([currentLineIndex, lineLayouts, currentTime], updateWordProgress, { flush: 'post' })

// Centers the active line. The page is mounted afresh each time it is opened and the lyrics
// arrive after it, so besides following line changes this runs, without animation, whenever
// a lyrics container appears or the lines are replaced; otherwise the lyrics would sit at the
// top until the next line starts.
async function scrollToActiveLine(behavior: ScrollBehavior): Promise<void> {
  const idx = currentLineIndex.value
  if (idx < 0) {
    return
  }
  await nextTick()
  // Wait for the browser to finish layout before measuring positions.
  // Mobile browsers may need an extra frame to settle after DOM updates.
  await new Promise(resolve => requestAnimationFrame(resolve))
  const container = lyricsContainer.value
  // Don't yank the lyrics away while the user is dragging through them.
  if (!container || isLyricsDragScrolling.value) {
    return
  }
  const activeLine = container.querySelector(`[data-lyric-index="${idx}"]`) as HTMLElement | null
  if (!activeLine) {
    return
  }
  // Use getBoundingClientRect for both elements to avoid offsetTop
  // discrepancies in flex layouts on mobile browsers.
  const containerRect = container.getBoundingClientRect()
  const activeRect = activeLine.getBoundingClientRect()
  const lineOffset = activeRect.top - containerRect.top + container.scrollTop
  const targetScroll = lineOffset - containerRect.height / 2 + activeRect.height / 2
  container.scrollTo({ top: targetScroll, behavior })
}

watch(currentLineIndex, () => scrollToActiveLine('smooth'))
watch([lyricsContainer, parsed], () => scrollToActiveLine('instant'))

watch([resolvedCurrentTrackId, isTimeSynced], () => {
  lyricError.value = ''
  isLyricsToolbarOpen.value = false
  isFuriganaEditing.value = false
  editingReading.value = null
})
</script>

<template>
  <section
    class="player-page"
    :class="{ 'player-page--lyrics': hasLyrics || shownScore, 'player-page--score': shownScore }"
  >
    <!-- Animated gradient from the cover's colours, under everything -->
    <div
      class="bg-shader"
      :class="{ 'bg-shader--paused': !isPlaying }"
      aria-hidden="true"
    >
      <ShaderGradientCanvas
        v-bind="canvasProps"
        class="shader-canvas"
        pointer-events="none"
      >
        <ShaderGradient v-bind="gradientProps" />
      </ShaderGradientCanvas>
      <div
        v-if="currentTrackCoverUrl"
        class="bg-cover-image"
        :style="{ backgroundImage: `url(${currentTrackCoverUrl})` }"
      />
      <div class="bg-cover-overlay" />
    </div>

    <!-- Chrome: leave on the left, what can be done to this track on the right -->
    <header class="player-top">
      <IconButton
        class="player-top__back"
        icon="i-jannchie-chevron-down"
        :aria-label="t('common.actions.close')"
        :title="t('common.actions.close')"
        @click="leavePlayerPage"
      />
      <!-- Lyric tools open beside their toggle; on their own row where the strip is too narrow -->
      <div
        v-if="currentTrack && showsLyricTools && isLyricsToolbarOpen && !isGuest"
        class="lyrics-toolbar"
      >
        <!-- One control in three cells: step back, the amount, step forward. -->
        <div
          v-if="isTimeSynced"
          class="lyrics-offset"
          role="group"
          :aria-label="t('player.lyrics.offsetLabel')"
        >
          <button
            type="button"
            class="lyrics-offset__step"
            :aria-label="t('player.lyrics.earlier')"
            :title="t('player.lyrics.earlier')"
            :disabled="isSavingLyrics"
            @click="shiftCurrentLyrics(-1)"
          >
            <span
              class="i-jannchie-minus"
              aria-hidden="true"
            />
          </button>
          <label class="lyrics-offset__field">
            <span>{{ t('player.lyrics.shiftAmount') }}</span>
            <input
              :value="lyricShiftMs"
              type="number"
              min="1"
              step="50"
              inputmode="numeric"
              :aria-label="t('player.lyrics.offsetLabel')"
              :disabled="isSavingLyrics"
              @input="handleLyricShiftInput"
            >
            <span class="lyrics-offset__unit">ms</span>
          </label>
          <button
            type="button"
            class="lyrics-offset__step"
            :aria-label="t('player.lyrics.later')"
            :title="t('player.lyrics.later')"
            :disabled="isSavingLyrics"
            @click="shiftCurrentLyrics(1)"
          >
            <span
              :class="isSavingLyrics ? 'i-jannchie-loading-spinner' : 'i-jannchie-plus'"
              aria-hidden="true"
            />
          </button>
        </div>
        <button
          v-if="hasJapanese && isFuriganaEnabled && !isGuest"
          type="button"
          class="btn btn--sm"
          :aria-pressed="isFuriganaEditing"
          :title="t('player.lyrics.editFuriganaHint')"
          @click="isFuriganaEditing = !isFuriganaEditing"
        >
          <span
            class="i-jannchie-pen"
            aria-hidden="true"
          />
          {{ t('player.lyrics.editFurigana') }}
        </button>
        <RouterLink
          v-if="currentTrack"
          class="btn btn--sm"
          :to="`/lyrics-editor/${currentTrack.id}`"
        >
          <span
            class="i-jannchie-clock-edit"
            aria-hidden="true"
          />
          {{ t('player.lyrics.timing') }}
        </RouterLink>
        <a
          class="btn btn--sm"
          :href="ttmlExportUrl"
          download
        >
          <span
            class="i-jannchie-download"
            aria-hidden="true"
          />
          {{ t('player.lyrics.exportTtml') }}
        </a>
      </div>
      <div class="player-top__actions">
        <IconButton
          v-if="currentTrack && isTimeSynced && hasJapanese"
          icon="i-jannchie-language-hiragana"
          :aria-label="t('player.lyrics.furigana')"
          :aria-pressed="isFuriganaEnabled"
          :title="t('player.lyrics.furigana')"
          @click="toggleFurigana"
        />
        <IconButton
          v-if="currentTrack && showsLyricTools && !isGuest"
          icon="i-jannchie-sliders"
          :active="isLyricsToolbarOpen"
          :aria-label="isLyricsToolbarOpen ? t('player.lyrics.hideTools') : t('player.lyrics.showTools')"
          :aria-expanded="isLyricsToolbarOpen"
          :title="isLyricsToolbarOpen ? t('player.lyrics.hideTools') : t('player.lyrics.showTools')"
          @click="toggleLyricsToolbar"
        />
        <RouterLink
          v-if="currentTrack && !isGuest"
          class="icon-btn"
          :to="`/score-editor/${currentTrack.id}/new`"
          :aria-label="t('player.score.add')"
          :title="t('player.score.add')"
        >
          <span
            class="i-jannchie-file-music"
            aria-hidden="true"
          />
        </RouterLink>
        <IconButton
          v-if="!isGuest"
          icon="i-jannchie-edit"
          :aria-label="t('common.actions.editMetadata')"
          :title="t('common.actions.editMetadata')"
          :disabled="!currentTrack"
          @click="openEdit"
        />
      </div>
    </header>

    <div class="player-main">
      <!-- The cover with the track under it; beside the lyrics in the wide shell -->
      <div class="player-now">
        <div class="now">
          <HoloCoverArt
            class="cover-art"
            :alt="title"
            :effect="coverEffect"
            :effect-enabled="coverEffectEnabled"
            :foreground-mask-url="currentTrackForegroundMaskUrl"
            :image-url="currentTrackCoverUrl"
            :playing="isPlaying"
            :thumbhash="currentTrack?.coverThumbhash"
          />
          <div class="track-info">
            <h1 class="track-title">
              {{ title }}
            </h1>
            <p class="track-artist">
              {{ artist }}
              <template v-if="album">
                · {{ album }}
              </template>
            </p>
            <p
              v-if="trackSpecs || currentTrack?.source"
              class="track-specs"
            >
              <a
                v-if="trackSource?.href"
                class="track-source-link"
                :href="trackSource.href"
                target="_blank"
                rel="noopener noreferrer"
                :title="trackSource.href"
                :aria-label="t('player.openSource', { site: trackSource.label })"
              >
                <span
                  class="track-source"
                  :class="trackSource.icon"
                  aria-hidden="true"
                />
                {{ trackSource.label }}
              </a>
              <span
                v-else-if="trackSource"
                class="track-source"
                :class="trackSource.icon"
                :title="trackSource.label"
                aria-hidden="true"
              />
              <span v-if="trackSpecs">{{ trackSpecs }}</span>
            </p>
          </div>
        </div>
      </div>

      <div class="player-lyrics">
        <div
          v-if="scores.length > 0"
          class="player-panels segmented segmented--sm"
          role="tablist"
        >
          <button
            type="button"
            role="tab"
            class="segmented__option"
            :aria-selected="!shownScore"
            @click="showPanel('lyrics')"
          >
            {{ t('player.score.lyrics') }}
          </button>
          <button
            v-for="score in scores"
            :key="score.id"
            type="button"
            role="tab"
            class="segmented__option"
            :aria-selected="shownScore?.id === score.id"
            @click="showPanel(score.id)"
          >
            {{ score.name }}
          </button>
        </div>

        <ScorePanel
          v-if="shownScore && currentTrack"
          :track-id="currentTrack.id"
          :info="shownScore"
          :can-edit="!isGuest"
        />

        <template v-else>
          <p
            v-if="lyricError"
            class="lyrics-error"
            role="alert"
          >
            {{ lyricError }}
          </p>

          <div class="lyrics-wrapper">
            <div
              v-if="isTimeSynced && parsed"
              ref="lyricsContainer"
              class="lyrics-scroll"
              :class="{ 'lyrics-scroll--dragging': isLyricsDragging }"
            >
              <div class="lyrics-pad">
                <div
                  v-for="(line, i) in parsed"
                  :key="i"
                  :role="line.text ? 'button' : undefined"
                  :tabindex="line.text ? 0 : -1"
                  :aria-hidden="line.text ? undefined : 'true'"
                  :data-lyric-index="i"
                  class="lyric-line"
                  :class="{
                    'lyric-line--word-timed': line.wordTimed,
                    'lyric-line--active': i === currentLineIndex,
                    'lyric-line--blank': !line.text,
                  }"
                  :aria-label="t('player.playFromTime', { time: formatPlaybackTime(line.time) })"
                  :aria-current="i === currentLineIndex ? 'true' : undefined"
                  @click="handleLyricClick(line)"
                  @keydown.enter.self.prevent="handleLyricClick(line)"
                  @keydown.space.self.prevent="handleLyricClick(line)"
                >
                  <span
                    class="lyric-text"
                    :lang="lyricLang(line.text)"
                  >
                    <template
                      v-for="chunk in lineLayouts[i]"
                      :key="chunk.index"
                    >
                      <ruby
                        v-if="chunk.segment.ruby || isRubyEditable(chunk.segment)"
                        class="lyric-ruby"
                        :class="{
                          'lyric-ruby--editable': isRubyEditable(chunk.segment),
                          'lyric-ruby--explicit': isFuriganaEditing && chunk.segment.explicit,
                        }"
                        @click="handleRubyClick($event, line.id, chunk.index, chunk.segment)"
                      ><span
                        v-for="(piece, k) in chunk.pieces"
                        :key="k"
                        class="lyric-word"
                        :data-begin="piece.begin"
                        :data-end="piece.end"
                      >{{ piece.text }}</span><rt
                        v-if="chunk.rubyPieces && !isEditingReading(line.id, chunk.index)"
                      ><span
                        v-for="(beat, k) in chunk.rubyPieces"
                        :key="k"
                        class="lyric-word"
                        :data-begin="beat.begin"
                        :data-end="beat.end"
                      >{{ beat.text }}</span></rt><rt
                        v-else
                        class="lyric-word"
                        :data-begin="chunk.begin"
                        :data-end="chunk.end"
                      ><input
                        v-if="isEditingReading(line.id, chunk.index)"
                        v-model="editingReadingValue"
                        class="lyric-ruby-input"
                        :aria-label="t('player.lyrics.readingFor', { text: chunk.segment.text })"
                        @click.stop
                        @keydown.stop
                        @keydown.enter="handleReadingEnter"
                        @keydown.esc.prevent="cancelReadingEdit"
                        @blur="cancelReadingEdit"
                      ><template v-else>{{ chunk.segment.ruby }}</template></rt></ruby>
                      <template v-else><span
                        v-for="(piece, k) in chunk.pieces"
                        :key="k"
                        class="lyric-word"
                        :data-begin="piece.begin"
                        :data-end="piece.end"
                      >{{ piece.text }}</span></template>
                    </template>
                  </span>
                  <span
                    v-if="line.background.length > 0"
                    class="lyric-background"
                    :lang="lyricLang(line.text)"
                  ><span
                    v-for="(word, k) in line.background"
                    :key="k"
                    class="lyric-word"
                    :data-begin="word.begin"
                    :data-end="word.end"
                  >{{ word.text }}</span></span>
                  <span
                    v-for="(translation, j) in line.translations"
                    :key="j"
                    class="lyric-translation"
                  >{{ translation }}</span>
                </div>
              </div>
            </div>

            <div
              v-else-if="hasLyrics"
              ref="lyricsContainer"
              class="lyrics-scroll"
              :class="{ 'lyrics-scroll--dragging': isLyricsDragging }"
            >
              <p class="lyrics-plain">
                {{ plainText }}
              </p>
            </div>

            <div
              v-else
              class="lyrics-empty"
            >
              <span class="empty-icon">
                <span
                  class="i-jannchie-text"
                  aria-hidden="true"
                />
              </span>
              <p class="lyrics-empty__text">
                {{ t('player.noLyricsAvailable') }}
              </p>
            </div>
          </div>
        </template>
      </div>
    </div>

    <!-- The same keys as the player bar, with a taller waveform -->
    <footer class="player-controls">
      <SeekRow
        class="player-seek"
        times="below"
        :lines="parsed"
      />

      <div class="controls-row">
        <div class="transport">
          <IconButton
            :icon="playModeIcon"
            :active="playMode !== 'sequence'"
            :aria-label="playModeLabel"
            :title="playModeLabel"
            @click="cyclePlayMode"
          />
          <IconButton
            class="transport__skip"
            icon="i-jannchie-fill-skip-back"
            :aria-label="t('common.actions.previousTrack')"
            :title="`${t('common.actions.previousTrack')} (P)`"
            @click="previous"
          />
          <IconButton
            class="transport__play"
            :icon="isPlaying ? 'i-jannchie-fill-pause' : 'i-jannchie-fill-play'"
            tone="primary"
            round
            :aria-label="isPlaying ? t('common.actions.pause') : t('common.actions.play')"
            :title="`${isPlaying ? t('common.actions.pause') : t('common.actions.play')} (${t('shortcuts.space')})`"
            @click="togglePlay"
          />
          <IconButton
            class="transport__skip"
            icon="i-jannchie-fill-skip-forward"
            :aria-label="t('common.actions.nextTrack')"
            :title="`${t('common.actions.nextTrack')} (N)`"
            @click="next"
          />
          <IconButton
            icon="i-jannchie-list-music"
            :active="isQueueOpen"
            :aria-label="t('player.toggleQueue')"
            :aria-expanded="isQueueOpen"
            :title="`${t('player.toggleQueue')} (Q)`"
            @click="toggleQueuePanel"
          />
        </div>
      </div>
    </footer>

    <MetadataEditDialog
      :open="isEditOpen"
      :track="currentTrack"
      @close="closeEdit"
    />
  </section>
</template>

<style scoped>
/* The page fills the shell's panel (the whole screen on a phone): a strip of
   chrome, the cover beside the lyrics, and the transport underneath. */
.player-page {
  --player-safe-top: env(safe-area-inset-top, 0px);
  --player-safe-bottom: env(safe-area-inset-bottom, 0px);
  --player-pad: var(--page-pad);
  /* Half of what an icon button is wider than its glyph, so the glyphs of the
     top strip line up with the content edge. */
  --top-inset: 0.5rem;
  /* Room kept under the cover for the title, artist and specs. */
  --info-h: 7rem;
  --lyric-size: 1.1875rem;
  /* Words of the sung line that are still to come. */
  --lyric-rest: var(--text-2);
  /* The fills of controls, as veils over the tinted page instead of fixed
     greys, so they stay the same step above it whatever the cover's colour. */
  --fill: color-mix(in srgb, var(--text) 5%, transparent);
  --fill-hover: color-mix(in srgb, var(--text) 8%, transparent);
  --fill-active: color-mix(in srgb, var(--text) 12%, transparent);
  --groove: var(--fill-active);
  --placeholder: var(--fill);

  display: flex;
  flex-direction: column;
  height: 100%;
  padding-top: var(--player-safe-top);
  overflow: hidden;
  box-sizing: border-box;
  overscroll-behavior: none;
  /* The panel, with a breath of the cover's colour. */
  position: relative;
  isolation: isolate;
  background-color: var(--surface);
}

@media (pointer: coarse) {
  .player-page {
    --top-inset: 0.8125rem;
  }
}

@media (--wide) {
  .player-page {
    --info-h: 8rem;
    --lyric-size: clamp(1.1875rem, 0.95rem + 0.5vw, 1.5rem);

    /* The shell keeps the panel clear of the status bar. */
    padding-top: 0;
  }
}

/* ---- Top strip ---- */
/* ---- Background: the gradient fills the page, the content sits above ---- */
.bg-shader {
  position: absolute;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
  background: var(--surface);
  animation: bg-shader-fade 700ms ease-out;
  transition: filter 1500ms ease;
}

.bg-shader--paused {
  filter: saturate(0.45) brightness(0.72);
}

.shader-canvas {
  position: absolute !important;
  inset: 0;
  width: 100%;
  height: 100%;
  animation: bg-shader-fade 900ms ease-out 120ms both;
}

@keyframes bg-shader-fade {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.bg-cover-image {
  position: absolute;
  inset: -60px;
  background-size: cover;
  background-position: center;
  filter: blur(80px) saturate(1.4) brightness(0.6);
  opacity: 0.18;
  transform: scale(1.3);
  mix-blend-mode: soft-light;
}

/* Darkens toward the bottom so the lyrics and keys stay readable. */
.bg-cover-overlay {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    180deg,
    color-mix(in srgb, var(--surface) 25%, transparent) 0%,
    color-mix(in srgb, var(--surface) 55%, transparent) 55%,
    color-mix(in srgb, var(--surface) 85%, transparent) 100%
  );
}

.player-top,
.player-main,
.player-controls {
  position: relative;
  z-index: 1;
}

.player-top {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: 0 0.75rem;
  min-height: 3rem;
  padding: 0 calc(var(--player-pad) - var(--top-inset));
}

.player-top__back {
  margin-right: auto;
}

.player-top__actions {
  display: flex;
  align-items: center;
  gap: 0.125rem;
}

@media (--wide) {
  .player-top {
    min-height: 3.25rem;
  }
}

/* ---- Cover and track ---- */
.player-main {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  padding: 0.25rem var(--player-pad) 0;
}

/* The cover is a square as large as the space allows on either axis, with the
   track's name under it. */
.player-now {
  container-type: size;
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 0;
}

.now {
  width: max(4rem, min(100cqw, 100cqh - var(--info-h), 34rem));
  min-width: 0;
}

.cover-art {
  --cover-radius: var(--radius-lg);
}

.track-info {
  min-width: 0;
  margin-top: 1rem;
}

.track-title {
  display: -webkit-box;
  overflow: hidden;
  font-size: 1.25rem;
  font-weight: 500;
  line-height: 1.3;
  letter-spacing: -0.01em;
  color: var(--text);
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.track-artist {
  overflow: hidden;
  margin-top: 0.25rem;
  font-size: 0.875rem;
  color: var(--text-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.track-specs {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  overflow: hidden;
  margin-top: 0.375rem;
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
  white-space: nowrap;
}

.track-specs > span:last-child {
  overflow: hidden;
  text-overflow: ellipsis;
}

.track-source {
  flex-shrink: 0;
}

/* A link source names its site and opens it. */
.track-source-link {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.25rem;
  color: inherit;
  text-decoration: none;
}

.track-source-link:hover,
.track-source-link:focus-visible {
  color: var(--text);
  text-decoration: underline;
}

/* A phone showing lyrics gives them the height: the cover shrinks to a
   thumbnail beside the title. Without lyrics the cover keeps the screen. */
@media (--phone) {
  .player-page--lyrics .player-now {
    container-type: normal;
    display: block;
    flex: none;
  }

  .player-page--lyrics .now {
    display: grid;
    grid-template-columns: 4rem minmax(0, 1fr);
    align-items: center;
    gap: 0.75rem;
    width: auto;
  }

  .player-page--lyrics .cover-art {
    --cover-radius: var(--radius-md);
  }

  .player-page--lyrics .track-info {
    margin-top: 0;
  }

  .player-page--lyrics .track-title {
    display: block;
    font-size: 1rem;
    text-overflow: ellipsis;
    white-space: nowrap;
    overflow-wrap: normal;
  }

  .player-page--lyrics .track-artist {
    margin-top: 0.0625rem;
    font-size: 0.8125rem;
  }

  .player-page--lyrics .track-specs {
    margin-top: 0.125rem;
  }

  .player-page--lyrics .player-lyrics {
    flex: 1;
  }
}

@media (--wide) {
  .player-main {
    display: grid;
    grid-template-columns: minmax(0, 5fr) minmax(0, 6fr);
    grid-template-rows: minmax(0, 1fr);
    gap: clamp(2rem, 5vw, 4.5rem);
    width: 100%;
    max-width: 78rem;
    margin-inline: auto;
    padding-top: 0.5rem;
    box-sizing: border-box;
  }

  .track-info {
    margin-top: 1.25rem;
  }

  .track-title {
    font-size: 1.375rem;
  }
}

/* ---- Scores ---- */
.player-panels {
  align-self: flex-start;
  margin-top: 0.5rem;
  overflow-x: auto;
  scrollbar-width: none;
}

/* A score needs width more than the cover does. */
@media (--wide) {
  .player-page--score .player-main {
    grid-template-columns: minmax(0, 2fr) minmax(0, 7fr);
  }

  .player-page--score .player-lyrics {
    max-width: none;
  }
}

/* ---- Lyrics ---- */
.player-lyrics {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}

@media (--wide) {
  .player-lyrics {
    max-width: 40rem;
  }
}

/* ---- Lyric tools ---- */
/* Under the strip, in line with the content. */
.lyrics-toolbar {
  display: flex;
  flex-wrap: wrap;
  order: 1;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  padding: 0.25rem var(--top-inset) 0.5rem;
  box-sizing: border-box;
}

/* In the strip itself, beside the toggle that opens them. */
@media (--full) {
  .lyrics-toolbar {
    flex-wrap: nowrap;
    order: 0;
    width: auto;
    padding: 0;
  }
}

/* One filled control in three cells: step back, the amount, step forward. */
.lyrics-offset {
  display: inline-flex;
  align-items: stretch;
  height: 1.75rem;
  padding: 2px;
  border-radius: var(--radius-md);
  background: var(--fill);
  box-sizing: border-box;
  font-size: 0.8125rem;
  color: var(--text-2);
  transition: box-shadow var(--duration-fast) var(--ease);
}

.lyrics-offset:has(input:focus) {
  box-shadow: var(--focus-ring);
}

.lyrics-offset__step {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.5rem;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: none;
  font-size: 0.875rem;
  color: inherit;
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease),
    color var(--duration-fast) var(--ease);
}

.lyrics-offset__step:hover:not(:disabled) {
  background: var(--fill-active);
  color: var(--text);
}

.lyrics-offset__step:disabled {
  color: var(--text-disabled);
  cursor: not-allowed;
}

.lyrics-offset__field {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0 0.5rem;
}

.lyrics-offset__field input {
  width: 3rem;
  padding: 0;
  border: none;
  background: transparent;
  font: inherit;
  font-variant-numeric: tabular-nums;
  color: var(--text);
  text-align: right;
  outline: none;
  appearance: textfield;
  -moz-appearance: textfield;
}

.lyrics-offset__field input::-webkit-inner-spin-button,
.lyrics-offset__field input::-webkit-outer-spin-button {
  -webkit-appearance: none;
  margin: 0;
}

.lyrics-offset__unit {
  color: var(--text-3);
}

@media (pointer: coarse) {
  .lyrics-offset {
    height: 2.25rem;
  }

  .lyrics-offset__step {
    width: 2.25rem;
  }
}

.lyrics-error {
  margin-top: 0.5rem;
  font-size: 0.8125rem;
  color: var(--danger);
}

.lyrics-wrapper {
  flex: 1;
  min-height: 0;
  margin-top: 0.5rem;
}

.lyrics-scroll {
  height: 100%;
  overflow-y: auto;
  scrollbar-width: none;
  /* Lines leave through a short fade instead of being cut mid-glyph. */
  -webkit-mask-image: linear-gradient(to bottom, transparent, black 1.5rem, black calc(100% - 3rem), transparent);
  mask-image: linear-gradient(to bottom, transparent, black 1.5rem, black calc(100% - 3rem), transparent);
}
/* Doubled class outranks .lyric-line's pointer cursor. */
.lyrics-scroll.lyrics-scroll--dragging,
.lyrics-scroll.lyrics-scroll--dragging * {
  cursor: grabbing;
  user-select: none;
}
.lyrics-scroll::-webkit-scrollbar {
  width: 0;
  height: 0;
  display: none;
}

.lyrics-pad {
  padding: 1.5rem 0 45%;
}

/* The sung line is told apart by colour alone, so nothing re-wraps or moves
   as it changes. */
.lyric-line {
  display: block;
  width: 100%;
  padding: 0.45em 0;
  font-size: var(--lyric-size);
  font-weight: 400;
  line-height: 1.35;
  letter-spacing: -0.01em;
  color: var(--text-3);
  text-align: left;
  cursor: pointer;
  transition: color var(--duration-base) var(--ease);
}
/* Only where hovering exists: on touch the state would stick to the last tapped line. */
@media (hover: hover) {
  .lyric-line:hover {
    color: var(--text-2);
  }
}
.lyric-line--active,
.lyric-line--active:hover {
  color: var(--text);
}
.lyric-line:focus-visible {
  border-radius: var(--radius-sm);
  outline-offset: -2px;
}
/* A blank line in the lyrics (an instrumental break) is just a gap: it keeps
   its slot so the line indices still line up, but shows and does nothing. */
.lyric-line--blank {
  height: 0.75rem;
  padding: 0;
  pointer-events: none;
}
.lyric-text,
.lyric-translation,
.lyric-background {
  display: block;
}
.lyric-background {
  font-size: 0.8em;
  opacity: 0.8;
}
/* The active word-timed line fills in word by word: a tight edge crosses each
   piece as its progress --p goes from 0 to 1. */
.lyric-line--word-timed.lyric-line--active {
  color: var(--lyric-rest);
}
.lyric-line--word-timed.lyric-line--active .lyric-word[data-begin] {
  background-image: linear-gradient(
    90deg,
    var(--text) calc(var(--p, 0) * (100% + 0.15em) - 0.15em),
    var(--lyric-rest) calc(var(--p, 0) * (100% + 0.15em))
  );
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
.lyric-translation {
  margin-top: 0.3em;
  font-size: 0.78em;
  font-weight: 400;
  line-height: 1.45;
  letter-spacing: 0;
  color: var(--text-3);
}
.lyric-line--active .lyric-translation {
  color: var(--text-2);
}
/* Japanese lines get Japanese glyph forms instead of the SC font's Chinese ones. */
.lyric-text:lang(ja) {
  font-family: 'Hiragino Sans', 'Noto Sans JP', 'Yu Gothic UI', 'Meiryo', var(--font-sans);
}
.lyric-ruby rt {
  font-size: 0.48em;
  font-weight: 400;
  letter-spacing: 0;
  opacity: 0.8;
}
.lyric-ruby--editable {
  border-radius: var(--radius-sm);
  cursor: text;
  transition: background-color var(--duration-fast) var(--ease);
}
.lyric-ruby--editable:hover {
  background: var(--fill-hover);
}
/* Readings set by hand stay fully opaque so they read as confirmed. */
.lyric-ruby--explicit rt {
  opacity: 1;
}
.lyric-ruby-input {
  width: 5em;
  padding: 0 0.2em;
  border: none;
  border-radius: var(--radius-sm);
  /* The fill the reading had under the pointer, kept while it is edited. */
  background: var(--fill-hover);
  box-shadow: var(--focus-ring);
  font: inherit;
  color: var(--text);
  text-align: center;
  outline: none;
}

.lyrics-plain {
  padding: 1.5rem 0 3rem;
  font-size: 1rem;
  line-height: 1.8;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
}

/* No lyrics: one quiet line on a phone, an empty state in the column beside
   the cover. */
.lyrics-empty {
  padding: 0.25rem 0 0.75rem;
}

.lyrics-empty .empty-icon {
  display: none;
}

.lyrics-empty__text {
  font-size: 0.8125rem;
  color: var(--text-3);
}

@media (--wide) {
  .lyrics-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 100%;
    padding: 0;
  }

  .lyrics-empty .empty-icon {
    display: flex;
  }

  .lyrics-empty__text {
    font-size: 0.875rem;
    color: var(--text-2);
  }
}

/* ---- Bottom controls ---- */
.player-controls {
  flex-shrink: 0;
  padding: 0.5rem var(--player-pad) calc(0.75rem + var(--player-safe-bottom));
}

/* A taller waveform than the bar's, with the times under its ends. */
.player-seek {
  --wave-h: 2.5rem;
}

.controls-row {
  margin-top: 0.25rem;
}

.transport {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.transport__skip {
  width: 3rem;
  height: 3rem;
  font-size: 1.5rem;
  color: var(--text);
}

.transport__play {
  width: 3.5rem;
  height: 3.5rem;
  font-size: 1.5rem;
}

/* In the wide shell the window-wide player bar stays under this page (see App.vue),
   so the page shows no second set of keys. */
@media (--wide) {
  .player-controls {
    display: none;
  }
}
</style>
