<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import AddPageHeader from '../components/AddPageHeader.vue'
import JobStatus from '../components/JobStatus.vue'
import ProgressBar from '../components/ProgressBar.vue'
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
  <div class="page upload-page">
    <AddPageHeader :title="t('nav.upload')" />

    <div class="page-body upload-body">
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

        <ProgressBar
          v-if="uploadProgress"
          class="drop-zone__progress"
          :percent="uploadProgress.phase === 'processing' ? null : uploadProgress.percent"
        />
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
      <JobStatus
        v-if="formError || uploadErrorMessage"
        class="upload-status"
        tone="error"
        :text="formError || uploadErrorMessage"
        assertive
      />
      <JobStatus
        v-else-if="uploadSuccess"
        class="upload-status"
        tone="success"
        :text="t('upload.success')"
      />
    </div>
  </div>
</template>

<style scoped>
/* ---- Drop zone ---- */
/* The page is the drop zone: it fills the panel under the header, so a file
   can be dropped anywhere and what the zone holds sits in the panel's middle
   rather than in a column off to one side. */
.upload-body {
  display: flex;
  flex-direction: column;
}

/* A filled area, not an outlined one: it lights up when a file is over it.
   One large control, so it walks the same ladder as a button. */
.drop-zone {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.875rem;
  min-height: clamp(13rem, 40vh, 20rem);
  padding: 2rem 1.5rem;
  border-radius: var(--radius-lg);
  background: var(--fill);
  text-align: center;
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease),
    box-shadow var(--duration-fast) var(--ease);
}

.drop-zone:hover {
  background: var(--fill-hover);
}

/* Lit up, the zone is the very grey a groove is drawn in, so the groove of
   what lies on it (the progress bar) steps up too. */
.drop-zone.is-over {
  --groove: var(--line-3);
  background: var(--fill-active);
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
  background: var(--fill-active);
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

.drop-zone__progress {
  width: min(100%, 16rem);
}

/* ---- Status ---- */
.upload-status {
  margin-top: 0.75rem;
}

/* A fixed sentence, not a counter: its figures stay proportional. The page
   class in front outranks the component's own rule whatever order the two
   stylesheets load in. */
.upload-page .upload-status {
  font-variant-numeric: normal;
}
</style>
