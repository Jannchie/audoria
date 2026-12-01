<script setup lang="ts">
import { computed } from 'vue'
import { skeletonLineWidths } from '../utils/skeleton'

// The placeholder of a <TrackRow> that is still loading. It goes in the same
// <TrackList> and keeps the row's height and its first columns, so the list
// does not shift when the tracks arrive.

const props = defineProps<{
  /** Position in the list, from 1: rows differ in how long their bars are. */
  index: number
}>()

const widths = computed(() => skeletonLineWidths(props.index))
</script>

<template>
  <div class="track-row-skeleton list-row">
    <span class="track-row-skeleton__index list-row__index" />
    <div class="list-row__cover skeleton" />
    <div class="list-row__main">
      <div
        class="track-row-skeleton__line skeleton"
        :style="{ width: widths.title }"
      />
      <div
        class="track-row-skeleton__line track-row-skeleton__line--sub skeleton"
        :style="{ width: widths.sub }"
      />
    </div>
  </div>
</template>

<style scoped>
/* Builds on the shared .list-row and .skeleton. */

/* Nothing to point at yet: no hover fill. */
.track-row-skeleton {
  pointer-events: none;
}

/* The empty position column, there when the rows of this list have one (see
   <TrackList>), so the cover lines up with theirs. */
.track-row-skeleton__index {
  display: var(--track-index, none);
  flex-basis: var(--track-index-basis);
}

.track-row-skeleton__line {
  height: 0.625rem;
  border-radius: 3px;
}

.track-row-skeleton__line--sub {
  margin-top: 0.5rem;
}
</style>
