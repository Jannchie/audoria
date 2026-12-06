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
// While the tracks load, the list holds <TrackRowSkeleton>s instead.

const props = defineProps<{
  track: Music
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
  /** The lyric line a search found the track by: it shows why the track is listed. */
  lyricLine?: string | null
}>()

const emit = defineEmits<{
  /** Enter or Space on the row. A click is the native event and falls through. */
  activate: []
  /** The button to hang the track's menu on. */
  more: [anchor: HTMLElement]
}>()

const { t } = useI18n()

const title = computed(() => props.track.title || props.track.filename || '')

const coverUrl = computed(() => {
  const url = props.track.coverThumbUrl ?? props.track.coverUrl
  return url ? resolveApiUrl(url) : ''
})

const source = computed(() => props.showSource && props.track.source ? getSourceDisplay(props.track.source) : null)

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
        <span
          class="track-row__artist-name"
          :class="{ 'has-lyric': lyricLine }"
        >{{ track.artists || track.filename }}</span>
        <!-- Where there is no album column, the found line takes the artist's place. -->
        <span
          v-if="lyricLine"
          class="track-row__artist-lyric"
        >
          <span
            class="i-jannchie-quote"
            aria-hidden="true"
          />
          {{ lyricLine }}
        </span>
        <!-- On a desktop that syncs: the audio is on the server only, so it plays online. -->
        <span
          v-if="track.availableOffline === false"
          class="track-row__cloud i-jannchie-cloud"
          :title="t('desktop.sync.cloudOnly')"
          aria-hidden="true"
        />
      </p>
    </div>

    <span
      v-if="lyricLine"
      class="track-row__album track-row__album--lyric"
      :title="lyricLine"
    >
      <span
        class="i-jannchie-quote"
        aria-hidden="true"
      />
      {{ lyricLine }}
    </span>
    <span
      v-else
      class="track-row__album"
    >{{ track.album }}</span>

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
/* Builds on the shared .list-row. The `tracks` container, the position column
   (--track-index, --track-index-basis) and .track-list--numbered come from
   <TrackList>. */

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

.track-row__index {
  display: var(--track-index, none);
  flex-basis: var(--track-index-basis);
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

.track-row__artist-name.has-lyric {
  display: none;
}

.track-row__artist-lyric {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.track-row__artist-lyric > [class*='i-'],
.track-row__album--lyric > [class*='i-'] {
  margin-right: 0.25em;
  font-size: 0.875em;
  color: var(--text-3);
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

  .track-row__artist-name.has-lyric {
    display: inline;
  }

  .track-row__artist-lyric {
    display: none;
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

.track-row__cloud {
  flex-shrink: 0;
  font-size: 0.875em;
  color: var(--text-3);
}
</style>
