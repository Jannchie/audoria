<script setup lang="ts">
import { autoUpdate, flip, offset, shift, useFloating } from '@floating-ui/vue'
import { computed, ref, watchEffect } from 'vue'

const props = defineProps<{
  /** The lyric line at that position; the tooltip shows the time alone without one. */
  lyric?: string | null
  ratio: number | null
  timeLabel: string
  trackElement: HTMLElement | null
  visible: boolean
}>()

const floating = ref<HTMLElement | null>(null)
const reference = ref<{
  getBoundingClientRect: () => DOMRect
}>()

const { floatingStyles, update } = useFloating(reference, floating, {
  middleware: [
    offset(10),
    flip(),
    shift({ padding: 8 }),
  ],
  placement: 'top',
  strategy: 'fixed',
  whileElementsMounted: autoUpdate,
})

const clampedRatio = computed(() => {
  if (props.ratio === null) {
    return null
  }
  return Math.min(1, Math.max(0, props.ratio))
})

watchEffect(() => {
  if (!props.trackElement || clampedRatio.value === null) {
    reference.value = undefined
    return
  }

  const element = props.trackElement
  const ratio = clampedRatio.value
  const virtualReference = {
    getBoundingClientRect() {
      const rect = element.getBoundingClientRect()
      const x = rect.left + rect.width * ratio
      // Anchored to the top edge, so the tooltip clears the bar whatever its height.
      return DOMRect.fromRect({
        x,
        y: rect.top,
        width: 0,
        height: 0,
      })
    },
  }

  reference.value = virtualReference
  if (props.visible) {
    update()
  }
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible && ratio !== null"
      ref="floating"
      class="progress-tooltip"
      :style="floatingStyles"
    >
      <div class="progress-tooltip-time">
        {{ timeLabel }}
      </div>
      <div
        v-if="lyric"
        class="progress-tooltip-lyric"
      >
        {{ lyric }}
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.progress-tooltip {
  pointer-events: none;
  z-index: 80;
  max-width: min(20rem, calc(100vw - 1rem));
  padding: 0.375rem 0.625rem;
  border: 1px solid var(--line-2);
  border-radius: var(--radius-md);
  background: var(--pop);
  box-shadow: var(--shadow-pop);
  text-align: center;
}

.progress-tooltip-time {
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

.progress-tooltip-lyric {
  margin-top: 0.125rem;
  overflow: hidden;
  font-size: 0.8125rem;
  line-height: 1.4;
  color: var(--text-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
