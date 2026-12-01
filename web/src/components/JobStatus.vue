<script setup lang="ts">
import ProgressBar from './ProgressBar.vue'

// One line on how an upload, a search or a download is going. Where it sits and
// how wide it is belong to the page.

export type JobStatusTone = 'info' | 'success' | 'error'

defineProps<{
  /** `info` is work under way, so it spins. */
  tone: JobStatusTone
  text: string
  /** A trailing fact, such as how much has arrived so far. */
  meta?: string
  /** Shows the bar under the text; `percent` is `null` while the total is not known. */
  progress?: { percent: number | null } | null
  /** Interrupts a screen reader instead of waiting for it to finish. */
  assertive?: boolean
}>()

const icons: Record<JobStatusTone, string> = {
  info: 'i-jannchie-loading-spinner',
  success: 'i-jannchie-check',
  error: 'i-jannchie-alert-circle',
}
</script>

<template>
  <div
    class="job-status"
    :class="`job-status--${tone}`"
    :role="assertive ? 'alert' : 'status'"
    :aria-live="assertive ? 'assertive' : 'polite'"
  >
    <span
      class="job-status__icon"
      :class="icons[tone]"
      aria-hidden="true"
    />
    <span class="job-status__text">{{ text }}</span>
    <span
      v-if="meta"
      class="job-status__meta"
    >{{ meta }}</span>
    <ProgressBar
      v-if="progress"
      class="job-status__bar"
      :percent="progress.percent"
    />
  </div>
</template>

<style scoped>
/* The text often carries a percentage or a byte count that ticks, hence the
   tabular figures. */
.job-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem 0.625rem;
  min-width: 0;
  padding: 0.5rem 0.75rem;
  border-radius: var(--radius-md);
  background: var(--fill);
  font-size: 0.8125rem;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
  color: var(--text-2);
}

.job-status__icon {
  flex-shrink: 0;
  align-self: flex-start;
  margin-top: 0.125rem;
  font-size: 1rem;
  color: var(--text-3);
}

.job-status--error {
  background: var(--danger-soft);
  color: var(--danger);
}

.job-status--error .job-status__icon {
  color: inherit;
}

.job-status--success .job-status__icon {
  color: var(--success);
}

.job-status__text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.job-status__meta {
  flex-shrink: 0;
  font-size: 0.75rem;
  color: var(--text-3);
}

/* The bar takes a row of its own under the text. */
.job-status__bar {
  flex: 0 0 100%;
}
</style>
