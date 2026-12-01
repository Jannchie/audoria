<script setup lang="ts">
import type { LyricsCue } from '@audoria/lyrics-core'
import { isWordTimedCue, layoutLine, rubyRuns } from '@audoria/lyrics-core'
import { computed } from 'vue'
import { mergeReadings } from '../core/split.js'
import { useSession } from '../session.js'

const props = defineProps<{
  cue: LyricsCue
  state: 'past' | 'active' | 'future'
  translation?: string
}>()

const { now, readingsOf } = useSession()
// The line's own readings, and those found for it, as the player would show them.
const chunks = computed(() => {
  const ruby = mergeReadings(props.cue.ruby ?? [], readingsOf(props.cue))
  return layoutLine(props.cue.words, rubyRuns({ words: props.cue.words, ruby }).map(run => ({ text: run.text, ruby: run.reading })))
})
const wordTimed = computed(() => isWordTimedCue(props.cue))

function progress(begin?: number, end?: number): number {
  if (props.state === 'past' || (props.state === 'active' && !wordTimed.value)) {
    return 1
  }
  if (props.state === 'future' || begin === undefined || end === undefined) {
    return 0
  }
  // Only the active line reads the clock, so only it re-renders as playback moves.
  return Math.min(1, Math.max(0, (now.value - begin) / Math.max(1, end - begin)))
}
</script>

<template>
  <div
    class="pl"
    :class="`pl--${state}`"
  >
    <p class="pl-text">
      <template
        v-for="chunk in chunks"
        :key="chunk.index"
      >
        <ruby v-if="'ruby' in chunk.segment && chunk.segment.ruby"><span
          v-for="(piece, k) in chunk.pieces"
          :key="k"
          class="pl-piece"
          :style="{ '--p': progress(piece.begin, piece.end) }"
        >{{ piece.text }}</span><rt v-if="chunk.rubyPieces"><span
          v-for="(beat, k) in chunk.rubyPieces"
          :key="k"
          class="pl-piece"
          :style="{ '--p': progress(beat.begin, beat.end) }"
        >{{ beat.text }}</span></rt><rt
          v-else
          class="pl-piece"
          :style="{ '--p': progress(chunk.begin, chunk.end) }"
        >{{ chunk.segment.ruby }}</rt></ruby>
        <template v-else>
          <span
            v-for="(piece, k) in chunk.pieces"
            :key="k"
            class="pl-piece"
            :style="{ '--p': progress(piece.begin, piece.end) }"
          >{{ piece.text }}</span>
        </template>
      </template>
    </p>
    <p
      v-if="cue.background?.length"
      class="pl-background"
    >
      <span
        v-for="(word, k) in cue.background"
        :key="k"
        class="pl-piece"
        :style="{ '--p': progress(word.begin, word.end) }"
      >{{ word.text }}</span>
    </p>
    <p
      v-if="translation"
      class="pl-translation"
    >
      {{ translation }}
    </p>
  </div>
</template>

<style scoped>
/* The line being sung stands out by brightness alone: nothing moves or grows. */
.pl {
  padding: 0.375rem 0.75rem;
  border-radius: var(--lte-radius);
  cursor: pointer;
  transition:
    opacity var(--lte-base) var(--lte-ease),
    background-color var(--lte-fast) var(--lte-ease);
}
.pl:hover {
  background: var(--lte-hover);
}
.pl--past,
.pl--future {
  opacity: 0.45;
}
.pl-text {
  margin: 0;
  font-size: 1.375rem;
  font-weight: 500;
  letter-spacing: -0.012em;
  line-height: 1.6;
}
/* The wipe that follows the singing: sung text ahead of a soft half-em edge. */
.pl-piece {
  background-image: linear-gradient(
    90deg,
    var(--lte-text) calc(var(--p, 0) * (100% + 0.5em) - 0.5em),
    color-mix(in srgb, var(--lte-text) 36%, transparent) calc(var(--p, 0) * (100% + 0.5em))
  );
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
}
rt {
  font-size: 0.45em;
  font-weight: 500;
  letter-spacing: 0;
}
.pl-background {
  margin: 0;
  font-size: 0.9375rem;
  opacity: 0.8;
}
.pl-translation {
  margin: 0.1rem 0 0;
  color: var(--lte-muted);
  font-size: 0.875rem;
}
</style>
