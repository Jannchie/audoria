<script setup lang="ts">
import type { Music } from '../api/types.gen'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import LazyCoverImage from '../components/LazyCoverImage.vue'
import ListeningHistoryChart from '../components/ListeningHistoryChart.vue'
import SoundWave from '../components/SoundWave.vue'
import { useAuth } from '../composables/useAuth'
import { useListeningStatsQuery } from '../composables/useListeningStats'
import { resolveApiUrl, useMusicQuery } from '../composables/useMusic'
import { usePlayerState } from '../composables/usePlayerState'
import { formatListenedTime, formatRelativeTime } from '../utils/listeningFormat'
import { thumbhashLightColor } from '../utils/thumbhash'

interface FigurePart {
  text: string
  unit: boolean
}

const rangeStorageKey = 'audoria.stats-range'
const ranges = [7, 30, 90, 365] as const

function readStoredRange(): number {
  try {
    const value = Number(globalThis.localStorage.getItem(rangeStorageKey))
    return (ranges as readonly number[]).includes(value) ? value : 30
  }
  catch {
    return 30
  }
}

const { t, locale } = useI18n()
const { isGuest } = useAuth()
const days = ref(readStoredRange())
watch(days, (value) => {
  try {
    globalThis.localStorage.setItem(rangeStorageKey, String(value))
  }
  catch {
    // storage unavailable
  }
})

const { data: stats, isPending, isError } = useListeningStatsQuery(days)
const { data: tracks } = useMusicQuery()
const { currentTrackId, isPlaying, selectTrack, setPlaying } = usePlayerState()

const numberFormat = computed(() => new Intl.NumberFormat(locale.value))
const hasData = computed(() => Boolean(stats.value && (stats.value.totals.playCount > 0 || stats.value.totals.listenedSeconds > 0)))

// "3 h 25 min" becomes figures and units, so the readout can set the figures
// large and the units small without a second set of translations.
function toFigureParts(value: string): FigurePart[] {
  return value
    .split(/(\d[\d.,]*)/)
    .map(text => text.trim())
    .filter(Boolean)
    .map(text => ({ text, unit: !/^\d/.test(text) }))
}

const figures = computed(() => {
  const totals = stats.value?.totals
  if (!totals) {
    return []
  }
  const { format } = numberFormat.value
  return [
    { key: 'listened', label: t('stats.totals.listened'), parts: toFigureParts(formatListenedTime(totals.listenedSeconds)) },
    { key: 'plays', label: t('stats.totals.plays'), parts: [{ text: format(totals.playCount), unit: false }] },
    {
      key: 'tracks',
      label: t('stats.totals.tracks'),
      parts: [
        { text: format(totals.playedTrackCount), unit: false },
        { text: `/ ${format(totals.trackCount)}`, unit: true },
      ],
    },
    { key: 'skips', label: t('stats.totals.skips'), parts: [{ text: format(totals.skipCount), unit: false }] },
  ]
})

const periodSummary = computed(() => stats.value
  ? t('stats.periodSummary', {
      days: days.value,
      plays: numberFormat.value.format(stats.value.period.playCount),
      time: formatListenedTime(stats.value.period.listenedSeconds),
    })
  : '')

function coverUrl(track: Music): string {
  const url = track.coverThumbUrl ?? track.coverUrl
  return url ? resolveApiUrl(url) : ''
}

function play(track: Music): void {
  if (currentTrackId.value === track.id) {
    setPlaying(!isPlaying.value)
    return
  }
  selectTrack(track.id, { contextTracks: tracks.value ?? [] })
  setPlaying(true)
}

// The playing row takes the exact cover colour (`.c-track`); every other row
// gets the approximation its thumbhash gives.
function rowLight(track: Music): Record<`--${string}`, string | undefined> | undefined {
  return currentTrackId.value === track.id ? undefined : { '--c': thumbhashLightColor(track.coverThumbhash) }
}
</script>

<template>
  <div class="page">
    <header class="page-header">
      <div class="page-header__title">
        <h1 class="page-title">
          {{ t('stats.title') }}
        </h1>
      </div>
      <div class="page-header__actions">
        <div
          class="segmented"
          role="radiogroup"
          :aria-label="t('stats.range.label')"
        >
          <button
            v-for="range in ranges"
            :key="range"
            type="button"
            role="radio"
            class="segmented__option stats-range__option"
            :class="{ 'is-active': days === range }"
            :aria-checked="days === range"
            @click="days = range"
          >
            {{ t('stats.range.days', { n: range }) }}
          </button>
        </div>
      </div>
    </header>

    <div class="page-body stats-body">
      <p
        v-if="isGuest"
        class="stats-note"
      >
        <span
          class="i-jannchie-info"
          aria-hidden="true"
        />
        {{ t('stats.guestNote') }}
      </p>

      <div
        v-if="isPending"
        class="empty-state"
      >
        <span
          class="i-jannchie-loading-spinner"
          aria-hidden="true"
        />
      </div>

      <div
        v-else-if="isError || !stats"
        class="empty-state"
      >
        <span class="empty-icon">
          <span
            class="i-jannchie-alert-circle"
            aria-hidden="true"
          />
        </span>
        <p class="empty-title">
          {{ t('stats.loadFailed') }}
        </p>
      </div>

      <template v-else>
        <dl class="stats-figures">
          <div
            v-for="figure in figures"
            :key="figure.key"
            class="panel stats-figure"
          >
            <dt class="stats-figure__label">
              {{ figure.label }}
            </dt>
            <dd class="stats-figure__value">
              <span
                v-for="(part, index) in figure.parts"
                :key="index"
                :class="{ 'stats-figure__unit': part.unit }"
              >{{ part.text }}</span>
            </dd>
          </div>
        </dl>

        <div
          v-if="!hasData"
          class="empty-state"
        >
          <span class="empty-icon">
            <span
              class="i-jannchie-chart-column"
              aria-hidden="true"
            />
          </span>
          <p class="empty-text stats-empty-text">
            {{ t('stats.empty') }}
          </p>
        </div>

        <template v-else>
          <section class="panel stats-chart">
            <div class="stats-chart__head">
              <h2 class="section-title">
                {{ t('stats.history.title') }}
              </h2>
              <p class="stats-chart__period">
                {{ periodSummary }}
              </p>
            </div>
            <ListeningHistoryChart :daily="stats.daily" />
          </section>

          <div class="stats-columns">
            <section class="stats-column">
              <div class="section-head">
                <h2 class="section-title">
                  {{ t('stats.top.title') }}
                </h2>
              </div>
              <p
                v-if="stats.topTracks.length === 0"
                class="stats-column-empty"
              >
                {{ t('stats.top.empty') }}
              </p>
              <ol
                v-else
                class="list"
              >
                <li
                  v-for="(item, index) in stats.topTracks"
                  :key="item.track.id"
                >
                  <button
                    type="button"
                    class="list-row stats-row"
                    :class="{ 'is-current c-track': currentTrackId === item.track.id }"
                    :style="rowLight(item.track)"
                    @click="play(item.track)"
                  >
                    <span class="list-row__index">
                      <SoundWave
                        v-if="currentTrackId === item.track.id"
                        :playing="isPlaying"
                      />
                      <template v-else>{{ index + 1 }}</template>
                    </span>
                    <span class="list-row__cover">
                      <LazyCoverImage
                        v-if="item.track.coverUrl"
                        :src="coverUrl(item.track)"
                        :alt="item.track.title || item.track.filename"
                        :thumbhash="item.track.coverThumbhash"
                        width="40"
                        height="40"
                      />
                      <span
                        v-else
                        class="i-jannchie-music"
                        aria-hidden="true"
                      />
                    </span>
                    <span class="list-row__main">
                      <span class="list-row__title">{{ item.track.title || item.track.filename }}</span>
                      <span class="list-row__sub">{{ item.track.artists || t('common.unknown') }}</span>
                    </span>
                    <span class="stats-row__meta">
                      <span class="stats-row__figure">{{ t('stats.track.plays', { n: item.playCount }, item.playCount) }}</span>
                      <span>{{ formatListenedTime(item.listenedSeconds) }}</span>
                    </span>
                  </button>
                </li>
              </ol>
            </section>

            <section class="stats-column">
              <div class="section-head">
                <h2 class="section-title">
                  {{ t('stats.recent.title') }}
                </h2>
              </div>
              <p
                v-if="stats.recentPlays.length === 0"
                class="stats-column-empty"
              >
                {{ t('stats.top.empty') }}
              </p>
              <ol
                v-else
                class="list"
              >
                <li
                  v-for="item in stats.recentPlays"
                  :key="`${item.track.id}-${item.playedAt}`"
                >
                  <button
                    type="button"
                    class="list-row stats-row"
                    :class="{ 'is-current c-track': currentTrackId === item.track.id }"
                    :style="rowLight(item.track)"
                    @click="play(item.track)"
                  >
                    <span class="list-row__cover">
                      <LazyCoverImage
                        v-if="item.track.coverUrl"
                        :src="coverUrl(item.track)"
                        :alt="item.track.title || item.track.filename"
                        :thumbhash="item.track.coverThumbhash"
                        width="40"
                        height="40"
                      />
                      <span
                        v-else
                        class="i-jannchie-music"
                        aria-hidden="true"
                      />
                    </span>
                    <span class="list-row__main">
                      <span class="list-row__title">{{ item.track.title || item.track.filename }}</span>
                      <span class="list-row__sub">{{ item.track.artists || t('common.unknown') }}</span>
                    </span>
                    <SoundWave
                      v-if="currentTrackId === item.track.id"
                      :playing="isPlaying"
                    />
                    <span class="stats-row__meta">
                      <span class="stats-row__figure">{{ formatRelativeTime(item.playedAt, locale) }}</span>
                      <span>{{ formatListenedTime(item.listenedSeconds) }}</span>
                    </span>
                  </button>
                </li>
              </ol>
            </section>
          </div>
        </template>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* Blocks of the page lay themselves out by the width of the panel, which the
   sidebar takes a share of. */
.stats-body {
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
  container-type: inline-size;
}

.stats-body > .empty-state {
  flex: 1;
}

.stats-range__option {
  font-variant-numeric: tabular-nums;
}

.stats-note {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  margin: 0;
  padding: 0.5rem 0.75rem;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  font-size: 0.8125rem;
  color: var(--text-2);
}

.stats-note > [class^='i-'] {
  flex-shrink: 0;
  width: 1rem;
  height: 1rem;
  margin-top: 0.125rem;
  color: var(--text-3);
}

/* The totals: a small label over a figure, one card each. */
.stats-figures {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.5rem;
  margin: 0;
}

@container (min-width: 40rem) {
  .stats-figures {
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 0.75rem;
  }
}

.stats-figure {
  display: grid;
  align-content: start;
  gap: 0.375rem;
  min-width: 0;
  padding: 0.75rem 0.875rem 0.875rem;
}

.stats-figure__label {
  overflow: hidden;
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1.4;
  color: var(--text-3);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stats-figure__value {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0 0.3125rem;
  margin: 0;
  font-size: 1.375rem;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 1.25;
  letter-spacing: -0.015em;
  color: var(--text);
}

.stats-figure__unit {
  font-size: 0.8125rem;
  font-weight: 400;
  letter-spacing: 0;
  color: var(--text-3);
}

.stats-chart {
  display: grid;
  gap: 0.75rem;
  min-width: 0;
  padding: 0.875rem 1rem 1rem;
}

.stats-chart__head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.125rem 1rem;
}

/* What the chosen range adds up to. */
.stats-chart__period {
  margin: 0;
  font-size: 0.8125rem;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}

.stats-empty-text {
  max-width: 28rem;
}

.stats-columns {
  display: grid;
  gap: 1.5rem 2rem;
}

@container (min-width: 52rem) {
  .stats-columns {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.stats-column {
  min-width: 0;
}

.stats-column-empty {
  margin: 0;
  font-size: 0.8125rem;
  color: var(--text-3);
}

/* The whole row is the play button. */
.stats-row {
  width: 100%;
  text-align: left;
  cursor: pointer;
}

.stats-row .list-row__title,
.stats-row .list-row__sub {
  display: block;
}

.stats-row__meta {
  display: grid;
  flex-shrink: 0;
  justify-items: end;
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  line-height: 1.4;
  color: var(--text-3);
  white-space: nowrap;
}

.stats-row__figure {
  font-size: 0.8125rem;
  color: var(--text-2);
}
</style>
