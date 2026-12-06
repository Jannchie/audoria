<script setup lang="ts">
import type { ScoreInfo, ScoreSyncPoint, ScoreView } from '../api/types.gen'
import type { ScorePartInfo } from './score/scoreParts'
import { useStorage } from '@vueuse/core'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePlaybackClock } from '../composables/usePlaybackClock'
import { useScore, useScoreMutations } from '../composables/useScores'

// One score in the player: which part, drawn how, following the track. alphaTab comes in with
// the score view the first time a score is opened. Clicking bars while "align" is on pins
// each to the moment it is clicked, which is how a score is put in time with a recording.

const props = defineProps<{
  trackId: string
  info: ScoreInfo
  canEdit: boolean
}>()

const ScoreViewer = defineAsyncComponent(() => import('./score/ScoreView.vue'))

const { t } = useI18n()
const readTime = usePlaybackClock()
const { update } = useScoreMutations()
const score = useScore(() => props.trackId, () => props.info.id)

const viewOrder: ScoreView[] = ['numbered', 'score', 'tabs']

// What was last picked on this device for each score; the score's own settings otherwise.
const choices = useStorage<Record<string, { part?: number, views?: ScoreView[] }>>('audoria:score-choices', {})
const choice = computed(() => choices.value[props.info.id] ?? {})

const sync = computed(() => score.data.value?.sync ?? props.info.sync)

const partInfos = ref<ScorePartInfo[]>([])
const loadError = ref('')
const saveError = ref('')
const isMarking = ref(false)

watch(() => props.info.id, () => {
  partInfos.value = []
  loadError.value = ''
  isMarking.value = false
})

const visibleParts = computed(() => partInfos.value
  .filter(part => !props.info.parts.find(setting => setting.index === part.index)?.hidden)
  .map(part => ({ ...part, label: props.info.parts.find(setting => setting.index === part.index)?.label || part.name })))

const partIndex = computed(() => {
  const picked = choice.value.part
  return visibleParts.value.some(part => part.index === picked) ? picked! : visibleParts.value[0]?.index ?? 0
})

const currentPart = computed(() => partInfos.value.find(part => part.index === partIndex.value))

const views = computed<ScoreView[] | null>(() => choice.value.views
  ?? props.info.parts.find(setting => setting.index === partIndex.value)?.views
  ?? null)

const shownViews = computed(() => views.value ?? currentPart.value?.sourceViews ?? ['score'])

function pick(next: { part?: number, views?: ScoreView[] }): void {
  choices.value = { ...choices.value, [props.info.id]: { ...choice.value, ...next } }
}

function pickPart(index: number): void {
  // Each part keeps the views it is set to; a choice made for another part doesn't carry over.
  pick({ part: index, views: undefined })
}

function toggleView(view: ScoreView): void {
  const current = shownViews.value
  const next = current.includes(view) ? current.filter(item => item !== view) : [...current, view]
  if (next.length > 0) {
    pick({ views: viewOrder.filter(item => next.includes(item)) })
  }
}

async function saveSync(sync: ScoreSyncPoint[]): Promise<void> {
  saveError.value = ''
  try {
    await update.mutateAsync({ trackId: props.trackId, scoreId: props.info.id, body: { sync } })
  }
  catch (error) {
    saveError.value = error instanceof Error ? error.message : t('player.score.saveFailed')
  }
}

function mark(point: Omit<ScoreSyncPoint, 'ms'>): void {
  const ms = Math.max(0, Math.round(readTime() * 1000))
  const others = sync.value.filter(item => !(item.bar === point.bar && item.occurrence === point.occurrence && item.position === point.position))
  void saveSync([...others, { ...point, ms }])
}
</script>

<template>
  <div class="score-panel">
    <div class="score-panel__tools">
      <div
        v-if="visibleParts.length > 1"
        class="segmented segmented--sm"
        role="group"
        :aria-label="t('player.score.part')"
      >
        <button
          v-for="part in visibleParts"
          :key="part.index"
          type="button"
          class="segmented__option"
          :aria-pressed="part.index === partIndex"
          @click="pickPart(part.index)"
        >
          {{ part.label }}
        </button>
      </div>
      <div
        v-if="currentPart"
        class="segmented segmented--sm"
        role="group"
        :aria-label="t('player.score.views')"
      >
        <button
          v-for="view in viewOrder.filter(item => item !== 'tabs' || currentPart?.stringed)"
          :key="view"
          type="button"
          class="segmented__option"
          :aria-pressed="shownViews.includes(view)"
          @click="toggleView(view)"
        >
          {{ t(`player.score.view.${view}`) }}
        </button>
      </div>
      <template v-if="canEdit">
        <button
          type="button"
          class="btn btn--sm"
          :aria-pressed="isMarking"
          :title="t('player.score.alignHint')"
          @click="isMarking = !isMarking"
        >
          <span
            :class="update.isPending.value ? 'i-jannchie-loading-spinner' : 'i-jannchie-clock-edit'"
            aria-hidden="true"
          />
          {{ t('player.score.align') }}
        </button>
        <button
          v-if="isMarking && sync.length > 0"
          type="button"
          class="btn btn--sm"
          @click="saveSync([])"
        >
          {{ t('player.score.clearAlign') }}
        </button>
        <RouterLink
          class="btn btn--sm"
          :to="`/score-editor/${trackId}/${info.id}`"
        >
          <span
            class="i-jannchie-pen"
            aria-hidden="true"
          />
          {{ t('player.score.edit') }}
        </RouterLink>
      </template>
    </div>

    <p
      v-if="loadError || saveError"
      class="score-panel__error"
      role="alert"
    >
      {{ loadError ? t('player.score.loadFailed') : saveError }}
      <span v-if="loadError">{{ loadError }}</span>
    </p>
    <p
      v-else-if="isMarking"
      class="score-panel__hint"
    >
      {{ t('player.score.alignHint') }}
    </p>

    <div class="score-panel__body">
      <ScoreViewer
        v-if="score.data.value"
        :format="score.data.value.format"
        :source="score.data.value.source"
        :part-index="partIndex"
        :views="views"
        :sync="sync"
        follow
        :marking="isMarking"
        @parts="partInfos = $event"
        @error="loadError = $event"
        @mark="mark"
      />
      <p
        v-else-if="score.isError.value"
        class="score-panel__error"
      >
        {{ t('player.score.loadFailed') }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.score-panel {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.score-panel__tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  margin-top: 0.5rem;
}

.score-panel__error,
.score-panel__hint {
  margin-top: 0.5rem;
  font-size: 0.8125rem;
  white-space: pre-line;
}

.score-panel__error {
  color: var(--danger);
}

.score-panel__error span {
  display: block;
  margin-top: 0.25rem;
  font-family: var(--font-mono);
  color: var(--text-3);
}

.score-panel__hint {
  color: var(--text-3);
}

.score-panel__body {
  flex: 1;
  min-height: 0;
  margin-top: 0.5rem;
  border-radius: var(--radius-md);
}
</style>
