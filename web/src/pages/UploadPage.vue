<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useUploadMusic } from '../composables/useMusic'
import { usePlayerState } from '../composables/usePlayerState'
import { formatBytes } from '../utils/audio'

const { t } = useI18n()
const router = useRouter()
const fileInputRef = ref<HTMLInputElement | null>(null)
const selectedFile = ref<File | null>(null)
const formError = ref('')
const isDragOver = ref(false)
const uploadSuccess = ref(false)
const uploadMutation = useUploadMusic()
const { selectTrack, setPlaying } = usePlayerState()

const isUploading = computed<boolean>(() => uploadMutation.isPending.value)
const uploadProgress = computed(() => uploadMutation.progress.value)
const uploadButtonLabel = computed<string>(() => {
  const progress = uploadMutation.progress.value
  if (progress?.phase === 'processing') {
    return t('upload.processing')
  }
  if (progress) {
    return t('upload.progress', { percent: progress.percent })
  }
  return isUploading.value ? t('common.actions.uploading') : t('common.actions.upload')
})

const uploadErrorMessage = computed(() => {
  const err = uploadMutation.error.value
  if (!err) {
    return ''
  }
  return err instanceof Error ? err.message : t('upload.failed')
})

function handleFileChange(event: Event): void {
  const target = event.target as HTMLInputElement | null
  const file = target?.files?.[0] ?? null
  selectedFile.value = file
  formError.value = ''
  uploadSuccess.value = false
  uploadMutation.reset()
}

function handleDrop(event: DragEvent): void {
  isDragOver.value = false
  const file = event.dataTransfer?.files?.[0] ?? null
  if (file) {
    selectedFile.value = file
    formError.value = ''
    uploadSuccess.value = false
    uploadMutation.reset()
  }
}

function handleUpload(): void {
  const file = selectedFile.value ?? fileInputRef.value?.files?.[0] ?? null
  if (!file) {
    formError.value = t('upload.chooseFile')
    return
  }
  formError.value = ''
  uploadMutation.mutate(file, {
    onSuccess: (created) => {
      selectedFile.value = null
      if (fileInputRef.value) {
        fileInputRef.value.value = ''
      }
      selectTrack(created.id)
      setPlaying(true)
      uploadSuccess.value = true
      setTimeout(() => {
        router.push('/library')
      }, 1200)
    },
  })
}
</script>

<template>
  <div class="page page--narrow upload-page">
    <header class="page-header">
      <div class="page-header__title add-title">
        <h1 class="page-title">
          {{ t('nav.upload') }}
        </h1>
      </div>
      <!-- A phone has no sidebar, and its tab bar has no entry for this page. -->
      <nav class="segmented segmented--wide add-nav">
        <RouterLink
          class="segmented__option"
          to="/import"
        >
          {{ t('nav.explore') }}
        </RouterLink>
        <RouterLink
          class="segmented__option"
          to="/parse"
        >
          {{ t('nav.parse') }}
        </RouterLink>
        <RouterLink
          class="segmented__option"
          to="/upload"
        >
          {{ t('nav.upload') }}
        </RouterLink>
      </nav>
    </header>

    <div class="page-body">
      <label
        class="drop-zone"
        :class="{
          'is-over': isDragOver,
          'is-selected': selectedFile && !isDragOver,
        }"
        for="file-input"
        @dragover.prevent="isDragOver = true"
        @dragleave="isDragOver = false"
        @drop.prevent="handleDrop"
      >
        <span class="drop-zone__icon">
          <span
            :class="selectedFile ? 'i-jannchie-music' : isDragOver ? 'i-jannchie-upload' : 'i-jannchie-cloud-upload'"
            aria-hidden="true"
          />
        </span>

        <div
          v-if="selectedFile"
          class="drop-zone__info"
        >
          <p class="drop-zone__title">
            {{ selectedFile.name }}
          </p>
          <p class="drop-zone__meta">
            {{ formatBytes(selectedFile.size) }}
          </p>
        </div>
        <div
          v-else
          class="drop-zone__info"
        >
          <p class="drop-zone__title">
            {{ t('upload.dropHint') }}
          </p>
          <p class="drop-zone__meta">
            {{ t('upload.browseHint') }} · MP3, FLAC, WAV, OGG, AAC
          </p>
        </div>

        <!-- Upload button inside drop zone -->
        <button
          v-if="selectedFile"
          class="btn btn--primary drop-zone__submit"
          :disabled="isUploading"
          type="button"
          @click.prevent="handleUpload"
        >
          <span
            :class="isUploading ? 'i-jannchie-loading-spinner' : 'i-jannchie-upload'"
            aria-hidden="true"
          />
          {{ uploadButtonLabel }}
        </button>

        <span
          v-if="uploadProgress"
          class="progress"
          role="progressbar"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="uploadProgress.phase === 'processing' ? undefined : uploadProgress.percent"
        >
          <span
            class="progress__fill"
            :class="{ 'progress__fill--indeterminate': uploadProgress.phase === 'processing' }"
            :style="{ width: `${uploadProgress.phase === 'processing' ? 35 : uploadProgress.percent}%` }"
          />
        </span>
      </label>

      <input
        id="file-input"
        ref="fileInputRef"
        accept="audio/*"
        class="sr-only"
        type="file"
        @change="handleFileChange"
      >

      <!-- Status -->
      <div
        v-if="formError || uploadErrorMessage"
        class="status status--error"
        role="alert"
        aria-live="assertive"
      >
        <span
          class="status__icon i-jannchie-alert-circle"
          aria-hidden="true"
        />
        <span class="status__text">{{ formError || uploadErrorMessage }}</span>
      </div>
      <div
        v-else-if="uploadSuccess"
        class="status status--success"
        role="status"
        aria-live="polite"
      >
        <span
          class="status__icon i-jannchie-check"
          aria-hidden="true"
        />
        <span class="status__text">{{ t('upload.success') }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* ---- Explore / Parse / Upload switch (phones only) ---- */
.add-nav {
  display: none;
}

@media (max-width: 767px) {
  .add-nav {
    display: flex;
    flex: 1;
  }

  /* The switch already names the page. */
  .add-title {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
}

/* ---- Drop zone ---- */
/* A filled area, not an outlined one: it lights up when a file is over it. */
.drop-zone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.875rem;
  min-height: clamp(13rem, 40vh, 20rem);
  padding: 2rem 1.5rem;
  border-radius: var(--radius-lg);
  background: var(--surface-2);
  text-align: center;
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease),
    box-shadow var(--duration-fast) var(--ease);
}

.drop-zone:hover {
  background: var(--surface-3);
}

.drop-zone.is-over {
  background: var(--surface-4);
  box-shadow: var(--focus-ring);
}

/* Children would otherwise fire dragleave and make the zone blink. */
.drop-zone.is-over > * {
  pointer-events: none;
}

/* The file input is visually hidden; its focus shows on the zone. */
.upload-page:has(#file-input:focus-visible) .drop-zone {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.drop-zone__icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 2.5rem;
  height: 2.5rem;
  border-radius: 10px;
  background: var(--surface-4);
  font-size: 1.125rem;
  color: var(--text-2);
  transition:
    background-color var(--duration-fast) var(--ease),
    color var(--duration-fast) var(--ease);
}

.drop-zone.is-over .drop-zone__icon {
  background: var(--accent);
  color: var(--accent-contrast);
}

.drop-zone.is-selected .drop-zone__icon {
  color: var(--text);
}

.drop-zone__info {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.25rem;
  max-width: 100%;
}

.drop-zone__title {
  margin: 0;
  font-size: 0.875rem;
  font-weight: 500;
  line-height: 1.4;
  color: var(--text);
  overflow-wrap: anywhere;
}

.drop-zone__meta {
  margin: 0;
  font-size: 0.8125rem;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
  color: var(--text-3);
}

/* The label carries the upload percentage. */
.drop-zone__submit {
  margin-top: 0.25rem;
  font-variant-numeric: tabular-nums;
}

.progress {
  display: block;
  width: min(100%, 16rem);
  height: 4px;
  overflow: hidden;
  border-radius: var(--radius-full);
  background: var(--surface-4);
}

.drop-zone.is-over .progress {
  background: var(--line-3);
}

.progress__fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--accent);
  transition: width var(--duration-base) var(--ease);
}

.progress__fill--indeterminate {
  animation: progress-slide 1.4s linear infinite;
}

@keyframes progress-slide {
  from {
    transform: translateX(-100%);
  }

  to {
    transform: translateX(300%);
  }
}

/* ---- Status ---- */
.status {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  min-width: 0;
  margin-top: 0.75rem;
  padding: 0.5rem 0.75rem;
  border-radius: var(--radius-md);
  background: var(--surface-2);
  font-size: 0.8125rem;
  line-height: 1.5;
  color: var(--text-2);
}

.status__icon {
  flex-shrink: 0;
  align-self: flex-start;
  margin-top: 0.125rem;
  font-size: 1rem;
  color: var(--text-3);
}

.status--error {
  background: var(--danger-soft);
  color: var(--danger);
}

.status--error .status__icon {
  color: inherit;
}

.status--success .status__icon {
  color: var(--success);
}

.status__text {
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
