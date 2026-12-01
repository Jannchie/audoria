<script setup lang="ts">
import type { Music } from '../api/types.gen'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { resolveApiUrl } from '../composables/useMusic'
import { formatTrackDuration } from '../utils/audio'
import { getSourceDisplay } from '../utils/source'
import LazyCoverImage from './LazyCoverImage.vue'
import SoundWave from './SoundWave.vue'
import TrackPlayMeta from './TrackPlayMeta.vue'

// One track of a <TrackList>:
//
//   [index] [cover] [title / artist] [album] [playlists / plays] [time] [more]
//
// Columns come and go with the width of the list:
//   < 560px   cover, title, time, more     (a numbered list keeps the index)
//   >= 560px  + index, + album
//   >= 860px  + playlists / plays
//
// The row is the root element, so `draggable` and the native listeners a page
// puts on it (click, contextmenu, the drag events) land on the row itself.

const props = defineProps<{
  /** Leave it out for the placeholder of a row that is still loading. */
  track?: Music
  /** Position in the list, from 1. */
  index: number
  /** The track the player holds. */
  current?: boolean
  /** With `current`: the bars of the playing mark move. */
  playing?: boolean
  selected?: boolean
  /** The row being dragged to a new place. */
  dragging?: boolean
  /** The edge of this row the dragged one will land on. */
  dropPosition?: 'before' | 'after' | null
  /** Something is being done to the track: the "more" dots spin. */
  busy?: boolean
  /** Mark where the track came from beside its artist. */
  showSource?: boolean
  /** Names of the playlists the track is in, for the list that shows them. */
  playlistNames?: string[]
}>()

const emit = defineEmits<{
  /** Enter or Space on the row. A click is the native event and falls through. */
  activate: []
  /** The button to hang the track's menu on. */
  more: [anchor: HTMLElement]
}>()

// The placeholder's lines differ in length from row to row, like real titles.
const skeletonTitleWidths = [72, 56, 80, 48, 68, 60, 76, 52]
const skeletonMetaWidths = [38, 30, 44, 26, 40, 34, 48, 32]

const { t } = useI18n()

const title = computed(() => props.track?.title || props.track?.filename || '')

const coverUrl = computed(() => {
  const url = props.track?.coverThumbUrl ?? props.track?.coverUrl
  return url ? resolveApiUrl(url) : ''
})

const source = computed(() => props.showSource && props.track?.source ? getSourceDisplay(props.track.source) : null)

// Two names fit the column; the rest become a count.
const playlistSummary = computed(() => {
  const names = props.playlistNames ?? []
  const head = names.slice(0, 2).join(' · ')
  return names.length > 2 ? `${head} · +${names.length - 2}` : head
})

function openMore(event: MouseEvent): void {
  emit('more', event.currentTarget as HTMLElement)
}
</script>

<template>
  <div
    v-if="!track"
    class="track-row track-row--skeleton list-row"
  >
    <span class="track-row__index list-row__index" />
    <div class="track-row__skel-cover skeleton" />
    <div class="list-row__main">
      <div
        class="track-row__skel-line skeleton"
        :style="{ width: `${skeletonTitleWidths[index % skeletonTitleWidths.length]}%` }"
      />
      <div
        class="track-row__skel-line track-row__skel-line--sub skeleton"
        :style="{ width: `${skeletonMetaWidths[index % skeletonMetaWidths.length]}%` }"
      />
    </div>
  </div>

  <div
    v-else
    class="track-row list-row"
    :class="{
      'is-current': current,
      'is-selected': selected,
      'is-dragging': dragging,
      'is-drop-before': dropPosition === 'before',
      'is-drop-after': dropPosition === 'after',
    }"
    role="button"
    tabindex="0"
    :aria-label="current && playing ? t('library.pauseTrack', { title }) : t('library.playTrack', { title })"
    :aria-current="current ? 'true' : undefined"
    @keydown.enter.self.prevent="emit('activate')"
    @keydown.space.self.prevent="emit('activate')"
  >
    <span
      class="track-row__index list-row__index"
      aria-hidden="true"
    >
      <span
        v-if="selected"
        class="i-jannchie-check"
      />
      <SoundWave
        v-else-if="current"
        :playing="playing"
      />
      <template v-else>{{ index }}</template>
    </span>

    <div class="track-row__cover list-row__cover">
      <LazyCoverImage
        v-if="track.coverUrl"
        :src="coverUrl"
        :alt="title"
        :thumbhash="track.coverThumbhash"
        width="40"
        height="40"
      />
      <span
        v-else
        class="i-jannchie-music"
        aria-hidden="true"
      />
      <span
        v-if="current"
        class="track-row__cover-mark"
        aria-hidden="true"
      >
        <SoundWave :playing="playing" />
      </span>
    </div>

    <div class="list-row__main">
      <p class="list-row__title">
        {{ title }}
      </p>
      <p class="track-row__artist list-row__sub">
        <span
          v-if="source"
          :class="source.icon"
          :title="source.label"
          aria-hidden="true"
        />
        <span class="track-row__artist-name">{{ track.artists || track.filename }}</span>
      </p>
    </div>

    <span class="track-row__album">{{ track.album }}</span>

    <div class="track-row__info">
      <span
        v-if="playlistNames?.length"
        class="track-row__in"
        :title="t('library.inPlaylists', { names: playlistNames.join(', ') })"
      >
        <span
          class="i-jannchie-list-music"
          aria-hidden="true"
        />
        <span class="track-row__in-names">{{ playlistSummary }}</span>
      </span>
      <TrackPlayMeta :track="track" />
    </div>

    <span class="track-row__duration list-row__meta">{{ formatTrackDuration(track.durationSeconds) }}</span>

    <span class="list-row__actions">
      <button
        type="button"
        class="icon-btn icon-btn--sm"
        :aria-label="t('common.actions.moreOptions')"
        @click.stop="openMore"
      >
        <span
          :class="busy ? 'i-jannchie-loading-spinner' : 'i-jannchie-dots'"
          aria-hidden="true"
        />
      </button>
    </span>
  </div>
</template>

<style scoped>
/* Builds on the shared .list-row. The `tracks` container, the width of the
   index column (--index-ch) and .track-list--numbered come from <TrackList>. */

/* The row is a button, and a shift-click that extends the selection must not
   select text. */
.track-row {
  position: relative;
  cursor: pointer;
  user-select: none;
}

.track-row:focus-visible {
  outline-offset: -2px;
}

/* The playing row keeps a quiet fill so it can be found while scrolling. */
.track-row.is-current {
  background: var(--fill);
}

.track-row.is-current:hover {
  background: var(--fill-hover);
}

.track-row.is-selected,
.track-row.is-selected:hover {
  background: var(--fill-active);
}

.track-row.is-dragging {
  opacity: 0.4;
}

/* Where the dragged row will land: a light line in the gap on that side. */
.track-row.is-drop-before::after,
.track-row.is-drop-after::after {
  content: '';
  position: absolute;
  right: 0.5rem;
  left: 0.5rem;
  height: 2px;
  border-radius: 1px;
  background: var(--accent);
  pointer-events: none;
}

.track-row.is-drop-before::after {
  top: -1.5px;
}

.track-row.is-drop-after::after {
  bottom: -1.5px;
}

/* Wide enough for the longest number of this list. */
.track-row__index {
  display: none;
  flex-basis: max(1.5rem, calc(var(--index-ch, 2) * 1ch + 0.25rem));
}

.track-list--numbered .track-row__index {
  display: flex;
}

.track-row.is-selected .track-row__index {
  color: var(--text);
}

.track-row__index > [class*='i-'] {
  font-size: 0.875rem;
}

.track-row__cover {
  position: relative;
}

/* Without the index column the playing mark goes on the cover, in the text
   colour: the cover's own colour would vanish against the cover. */
.track-row__cover-mark {
  --c: var(--text);
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--surface) 62%, transparent);
  color: var(--text);
}

.track-list--numbered .track-row__cover-mark {
  display: none;
}

.track-row__artist {
  display: flex;
  align-items: center;
  gap: 0.375rem;
}

.track-row__artist > [class*='i-'] {
  flex-shrink: 0;
}

.track-row__artist-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.track-row__album,
.track-row__info {
  display: none;
}

.track-row__duration {
  min-width: 2.5rem;
  text-align: right;
}

/* The row under the button is already filled. */
.track-row .icon-btn:hover {
  background: var(--fill-active);
}

.track-row.is-selected .icon-btn:hover {
  background: var(--line-2);
}

/* A finger gets its 44px target without the row growing or the title narrowing. */
@media (pointer: coarse) {
  .track-row .list-row__actions {
    margin: -0.375rem -0.5rem -0.375rem -0.625rem;
  }
}

@container tracks (min-width: 560px) {
  .track-row__index {
    display: flex;
  }

  .track-row__cover-mark {
    display: none;
  }

  .track-row .list-row__main {
    flex: 1.4 1 0;
  }

  .track-row__album {
    display: block;
    flex: 1 1 0;
    min-width: 0;
    overflow: hidden;
    font-size: 0.8125rem;
    color: var(--text-2);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

@container tracks (min-width: 860px) {
  .track-row__info {
    display: flex;
    flex: 0.9 1 0;
    flex-direction: column;
    justify-content: center;
    gap: 1px;
    min-width: 0;
    font-size: 0.75rem;
    line-height: 1.4;
    color: var(--text-3);
  }

  .track-row__in {
    display: flex;
    align-items: center;
    gap: 0.3em;
    min-width: 0;
  }

  .track-row__in > [class*='i-'] {
    flex-shrink: 0;
    font-size: 0.875em;
  }

  .track-row__in-names {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

/* ---- Loading ---- */
.track-row--skeleton {
  cursor: default;
  pointer-events: none;
}

.track-row__skel-cover {
  flex: 0 0 2.5rem;
  height: 2.5rem;
}

.track-row__skel-line {
  height: 0.625rem;
  border-radius: 3px;
}

.track-row__skel-line--sub {
  margin-top: 0.5rem;
}
</style>
