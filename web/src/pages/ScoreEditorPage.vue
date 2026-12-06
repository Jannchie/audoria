<script setup lang="ts">
import type { ScoreFormat, ScorePart, ScoreView } from '../api/types.gen'
import type { ScorePartInfo } from '../components/score/scoreParts'
import { useEventListener, watchDebounced } from '@vueuse/core'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { readScoreFile, SCORE_FILE_ACCEPT, starterAlphaTex } from '../components/score/scoreFiles'
import { useConfirm } from '../composables/useConfirm'
import { useMusicQuery } from '../composables/useMusic'
import { useScore, useScoreMutations } from '../composables/useScores'

// Writing a score: its source as text (or a file kept whole), the name the player shows for
// it, and per part a name, the views it opens in, or that it is left out. The preview draws
// with the same component as the player, so what saves is what shows.

const ScorePreview = defineAsyncComponent(() => import('../components/score/ScoreView.vue'))

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const { confirm } = useConfirm()
const trackId = computed(() => String(route.params.id))
const scoreId = computed(() => route.params.scoreId === 'new' ? null : String(route.params.scoreId))

const { data: tracks, isPending: isLoadingTracks } = useMusicQuery()
const track = computed(() => tracks.value?.find(item => item.id === trackId.value))
const stored = useScore(() => trackId.value, () => scoreId.value)
const { create, update, remove } = useScoreMutations()

const name = ref('')
const format = ref<ScoreFormat>('alphatex')
const source = ref('')
const parts = ref<ScorePart[]>([])
const baseline = ref('')
const message = ref('')
const justSaved = ref(false)

const snapshot = computed(() => JSON.stringify([name.value, format.value, source.value, parts.value]))
const isDirty = computed(() => snapshot.value !== baseline.value)
const isSaving = computed(() => create.isPending.value || update.isPending.value)

// The preview follows the text after a pause in typing.
const previewSource = ref('')
const previewFormat = ref<ScoreFormat>('alphatex')
watchDebounced([source, format], () => {
  previewSource.value = source.value
  previewFormat.value = format.value
}, { debounce: 400, immediate: true })

const partInfos = ref<ScorePartInfo[]>([])
const previewError = ref('')
const previewPart = ref(0)

function reset(): void {
  const score = stored.data.value
  name.value = score?.name ?? ''
  format.value = score?.format ?? 'alphatex'
  source.value = score?.source ?? starterAlphaTex(track.value?.title || track.value?.filename || '')
  parts.value = score?.parts.map(part => ({ ...part })) ?? []
  baseline.value = scoreId.value ? snapshot.value : ''
  previewSource.value = source.value
  previewFormat.value = format.value
}

// Load once the score (or, for a new one, the track it is for) is known.
const isReady = ref(false)
watch([() => stored.data.value, track, scoreId], () => {
  if (isReady.value || (scoreId.value ? !stored.data.value : !track.value)) {
    return
  }
  reset()
  isReady.value = true
}, { immediate: true })

function partSetting(index: number): ScorePart {
  return parts.value.find(part => part.index === index) ?? { index }
}

function setPart(index: number, change: Partial<ScorePart>): void {
  const next = { ...partSetting(index), ...change }
  for (const key of Object.keys(next) as Array<keyof ScorePart>) {
    if (next[key] === undefined || next[key] === '' || next[key] === false) {
      delete next[key]
    }
  }
  parts.value = [...parts.value.filter(part => part.index !== index), next].sort((a, b) => a.index - b.index)
}

const viewOrder: ScoreView[] = ['numbered', 'score', 'tabs']

function toggleView(part: ScorePartInfo, view: ScoreView): void {
  const current = partSetting(part.index).views ?? part.sourceViews
  const next = viewOrder.filter(item => item === view ? !current.includes(item) : current.includes(item))
  if (next.length > 0) {
    setPart(part.index, { views: next })
  }
}

const previewViews = computed(() => partSetting(previewPart.value).views ?? null)

const fileInput = ref<HTMLInputElement | null>(null)
async function importFile(event: Event): Promise<void> {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) {
    return
  }
  const read = await readScoreFile(file)
  if (!name.value.trim()) {
    name.value = read.name
  }
  format.value = read.format
  source.value = read.source
  parts.value = []
  previewPart.value = 0
  ;(event.target as HTMLInputElement).value = ''
}

async function convertToAlphaTex(): Promise<void> {
  const { toAlphaTex } = await import('../components/score/scoreParts')
  try {
    source.value = toAlphaTex(format.value, source.value)
    format.value = 'alphatex'
  }
  catch (error) {
    message.value = error instanceof Error ? error.message : String(error)
  }
}

async function save(): Promise<void> {
  if (!isDirty.value || isSaving.value || !name.value.trim()) {
    return
  }
  message.value = ''
  const body = { name: name.value.trim(), format: format.value, source: source.value, parts: parts.value }
  try {
    if (scoreId.value) {
      await update.mutateAsync({ trackId: trackId.value, scoreId: scoreId.value, body })
    }
    else {
      const created = await create.mutateAsync({ trackId: trackId.value, body })
      baseline.value = snapshot.value
      await router.replace(`/score-editor/${trackId.value}/${created.id}`)
    }
    baseline.value = snapshot.value
    justSaved.value = true
  }
  catch (error) {
    message.value = error instanceof Error ? error.message : String(error)
  }
}

async function deleteScore(): Promise<void> {
  if (!scoreId.value) {
    return
  }
  const accepted = await confirm({ title: t('scoreEditor.deleteTitle', { name: name.value }), confirmLabel: t('scoreEditor.delete'), danger: true })
  if (!accepted) {
    return
  }
  try {
    await remove.mutateAsync({ trackId: trackId.value, scoreId: scoreId.value })
    baseline.value = snapshot.value
    await router.push('/player')
  }
  catch (error) {
    message.value = error instanceof Error ? error.message : String(error)
  }
}

watch(snapshot, () => {
  justSaved.value = false
})

useEventListener(globalThis, 'keydown', (event: KeyboardEvent) => {
  if ((event.ctrlKey || event.metaKey) && event.key === 's') {
    event.preventDefault()
    void save()
  }
})
useEventListener(globalThis, 'beforeunload', (event: BeforeUnloadEvent) => {
  if (isDirty.value) {
    event.preventDefault()
  }
})
</script>

<template>
  <div class="score-editor-page">
    <header class="editor-bar">
      <RouterLink
        to="/player"
        class="icon-btn"
        :aria-label="t('scoreEditor.back')"
        :title="t('scoreEditor.back')"
      >
        <span
          class="i-jannchie-arrow-left"
          aria-hidden="true"
        />
      </RouterLink>
      <div class="editor-title">
        <span class="editor-crumb">{{ t('scoreEditor.title') }}</span>
        <span
          class="editor-crumb"
          aria-hidden="true"
        >/</span>
        <h1 class="page-title">
          {{ track?.title || track?.filename || '' }}
        </h1>
      </div>
      <p
        class="editor-message"
        :class="{ 'editor-message--error': message }"
        :role="message ? 'alert' : undefined"
      >
        {{ message || (isDirty ? t('scoreEditor.unsaved') : justSaved ? t('scoreEditor.saved') : '') }}
      </p>
      <button
        v-if="scoreId"
        type="button"
        class="btn btn--sm"
        @click="deleteScore"
      >
        {{ t('scoreEditor.delete') }}
      </button>
      <button
        type="button"
        class="btn btn--primary btn--sm"
        :disabled="!isDirty || isSaving || !name.trim()"
        title="Ctrl+S"
        @click="save"
      >
        {{ isSaving ? t('scoreEditor.saving') : t('scoreEditor.save') }}
      </button>
    </header>

    <div
      v-if="isReady"
      class="score-editor"
    >
      <section class="score-editor__source">
        <div class="score-editor__row">
          <label class="field score-editor__name">
            <span class="field__label">{{ t('scoreEditor.name') }}</span>
            <input
              v-model="name"
              class="input"
              maxlength="200"
              :placeholder="t('scoreEditor.namePlaceholder')"
            >
          </label>
          <div
            class="segmented segmented--sm"
            role="group"
            :aria-label="t('scoreEditor.format')"
          >
            <button
              v-for="option in (['alphatex', 'musicxml'] as const)"
              :key="option"
              type="button"
              class="segmented__option"
              :aria-pressed="format === option"
              :disabled="format === 'file'"
              @click="format = option"
            >
              {{ t(`scoreEditor.formats.${option}`) }}
            </button>
          </div>
          <button
            type="button"
            class="btn btn--sm"
            @click="fileInput?.click()"
          >
            <span
              class="i-jannchie-file-arrow-up"
              aria-hidden="true"
            />
            {{ t('scoreEditor.import') }}
          </button>
          <input
            ref="fileInput"
            type="file"
            hidden
            :accept="SCORE_FILE_ACCEPT"
            @change="importFile"
          >
        </div>

        <div
          v-if="format === 'file'"
          class="score-editor__binary"
        >
          <p>{{ t('scoreEditor.binary') }}</p>
          <button
            type="button"
            class="btn btn--sm"
            @click="convertToAlphaTex"
          >
            {{ t('scoreEditor.toAlphaTex') }}
          </button>
        </div>
        <textarea
          v-else
          v-model="source"
          class="score-editor__text"
          spellcheck="false"
          autocapitalize="off"
          autocomplete="off"
          :aria-label="t('scoreEditor.source')"
          :aria-invalid="Boolean(previewError)"
        />
        <p
          v-if="previewError"
          class="score-editor__error"
          role="alert"
        >
          {{ previewError }}
        </p>

        <ul
          v-if="partInfos.length > 0"
          class="score-editor__parts"
          :aria-label="t('scoreEditor.parts')"
        >
          <li
            v-for="part in partInfos"
            :key="part.index"
            class="score-part"
            :class="{ 'score-part--current': part.index === previewPart }"
          >
            <button
              type="button"
              class="score-part__pick"
              :aria-pressed="part.index === previewPart"
              :title="t('scoreEditor.previewPart')"
              @click="previewPart = part.index"
            >
              {{ part.name }}
            </button>
            <input
              class="input score-part__label"
              :value="partSetting(part.index).label ?? ''"
              :placeholder="part.name"
              :aria-label="t('scoreEditor.partLabel')"
              maxlength="100"
              @input="setPart(part.index, { label: ($event.target as HTMLInputElement).value })"
            >
            <div
              class="segmented segmented--sm"
              role="group"
              :aria-label="t('scoreEditor.views')"
            >
              <button
                v-for="view in viewOrder.filter(item => item !== 'tabs' || part.stringed)"
                :key="view"
                type="button"
                class="segmented__option"
                :aria-pressed="(partSetting(part.index).views ?? part.sourceViews).includes(view)"
                @click="toggleView(part, view)"
              >
                {{ t(`player.score.view.${view}`) }}
              </button>
            </div>
            <label class="score-part__hidden">
              <input
                type="checkbox"
                :checked="Boolean(partSetting(part.index).hidden)"
                @change="setPart(part.index, { hidden: ($event.target as HTMLInputElement).checked })"
              >
              {{ t('scoreEditor.hidden') }}
            </label>
          </li>
        </ul>
      </section>

      <section
        class="score-editor__preview"
        :aria-label="t('scoreEditor.preview')"
      >
        <ScorePreview
          v-if="previewSource"
          :format="previewFormat"
          :source="previewSource"
          :part-index="previewPart"
          :views="previewViews"
          :sync="[]"
          @parts="partInfos = $event; previewError = ''"
          @error="previewError = $event"
        />
      </section>
    </div>
    <div
      v-else-if="!isLoadingTracks && !track"
      class="empty-state"
    >
      <p class="empty-title">
        {{ t('scoreEditor.notFound') }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.score-editor-page {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  height: 100%;
  padding-top: env(safe-area-inset-top, 0px);
  box-sizing: border-box;
}

@media (--wide) {
  .score-editor-page {
    padding-top: 0;
  }
}

.editor-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 3.25rem;
  padding: 0.375rem 1rem 0.375rem 0.5rem;
  border-bottom: 1px solid var(--line);
  box-sizing: border-box;
}

.editor-title {
  display: flex;
  flex: 0 1 auto;
  align-items: baseline;
  gap: 0.5rem;
  min-width: 4rem;
  overflow: hidden;
  white-space: nowrap;
}

.editor-crumb {
  font-size: 0.8125rem;
  color: var(--text-3);
}

.editor-title .page-title {
  overflow: hidden;
  font-size: 0.9375rem;
  text-overflow: ellipsis;
}

.editor-message {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 0.8125rem;
  color: var(--text-3);
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.editor-message--error {
  color: var(--danger);
}

.score-editor {
  display: grid;
  grid-template-rows: auto minmax(20rem, 1fr);
  gap: 1rem;
  min-height: 0;
  padding: 1rem;
  overflow: auto;
}

@media (--wide) {
  .score-editor {
    grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
    grid-template-rows: minmax(0, 1fr);
    overflow: hidden;
  }
}

.score-editor__source {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  min-height: 0;
}

.score-editor__row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 0.5rem;
}

.score-editor__name {
  flex: 1 1 12rem;
}

.score-editor__text {
  flex: 1;
  min-height: 16rem;
  padding: 0.75rem;
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--fill);
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  line-height: 1.6;
  color: var(--text);
  resize: none;
  tab-size: 2;
}

.score-editor__text:focus {
  outline: none;
  box-shadow: var(--focus-ring);
}

.score-editor__text[aria-invalid='true'] {
  border-color: var(--danger);
}

.score-editor__binary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
  padding: 0.75rem;
  border-radius: var(--radius-md);
  background: var(--fill);
  font-size: 0.8125rem;
  color: var(--text-2);
}

.score-editor__error {
  font-family: var(--font-mono);
  font-size: 0.75rem;
  color: var(--danger);
  white-space: pre-wrap;
}

.score-editor__parts {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.score-part {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
  padding: 0.375rem 0.5rem;
  border-radius: var(--radius-md);
}

.score-part--current {
  background: var(--fill);
}

.score-part__pick {
  min-width: 5rem;
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  font-size: 0.8125rem;
  color: var(--text);
  text-align: left;
  cursor: pointer;
}

.score-part__label {
  flex: 1 1 8rem;
  max-width: 12rem;
}

.score-part__hidden {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  font-size: 0.8125rem;
  color: var(--text-2);
}

.score-editor__preview {
  min-height: 0;
  border-radius: var(--radius-md);
  background: #18181b;
}
</style>
