<script setup lang="ts">
import { computed } from 'vue'

// The frame <TrackRow>s go in, and <TrackRowSkeleton>s while they load. The
// rows size their columns against it (a container query), not the window: the
// sidebar takes a different share of the window at each breakpoint.

const props = defineProps<{
  /** Keep the position column at every width: the order of a playlist is part of it. */
  numbered?: boolean
  /** How many rows there are, which sets how wide the position column must be. */
  count?: number
}>()

// The index column is as wide as the longest row number.
const indexDigits = computed(() => Math.max(2, String(props.count ?? 0).length))
</script>

<template>
  <div
    class="track-list"
    :class="{ 'track-list--numbered': numbered }"
  >
    <div
      class="list"
      :style="{ '--index-ch': indexDigits }"
    >
      <slot />
    </div>
  </div>
</template>

<style scoped>
/* The container is this wrapper and not the .list inside it: the .list pulls
   out past the text column, so it is wider than the room the rows are laid
   out for. */
.track-list {
  container: tracks / inline-size;
}

/* The position column: whether the rows show it and how wide it is are the
   list's to say, so a row and its placeholder cannot disagree. It is there
   once the list has room, and always in a numbered one; it is as wide as the
   longest number of this list. */
.list {
  --track-index: none;
  --track-index-basis: max(1.5rem, calc(var(--index-ch, 2) * 1ch + 0.25rem));
}

.track-list--numbered .list {
  --track-index: flex;
}

@container tracks (min-width: 560px) {
  .list {
    --track-index: flex;
  }
}
</style>
