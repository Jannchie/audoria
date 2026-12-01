<script setup lang="ts">
import { useI18n } from 'vue-i18n'

// The batch bar of a list. Put it after the .page-body, as the last child of the
// .page: it floats over the foot of the list while rows are selected.

defineProps<{
  /** How many rows are selected; the bar shows while it is above zero. */
  count: number
}>()

const emit = defineEmits<{
  /** The button to hang the menu of batch actions on. */
  more: [anchor: HTMLElement]
  clear: []
}>()

const { t } = useI18n()

function openMore(event: MouseEvent): void {
  emit('more', event.currentTarget as HTMLElement)
}
</script>

<template>
  <div
    class="selection-dock"
    :class="{ 'selection-dock--open': count > 0 }"
  >
    <Transition name="selection-bar">
      <div
        v-if="count > 0"
        class="selection-bar popover"
        role="toolbar"
      >
        <p class="selection-bar__count">
          {{ t('library.selectedCount', { n: count }) }}
        </p>
        <button
          type="button"
          class="btn btn--sm"
          @click.stop="openMore"
        >
          <span
            class="i-jannchie-dots"
            aria-hidden="true"
          />
          {{ t('common.actions.moreOptions') }}
        </button>
        <button
          type="button"
          class="btn btn--ghost btn--sm"
          @click="emit('clear')"
        >
          {{ t('common.actions.cancel') }}
        </button>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
/* An anchor stuck to the bottom of the panel; the bar hangs off it. Empty, it
   takes no room. */
.selection-dock {
  position: sticky;
  bottom: 0;
  z-index: 10;
  display: flex;
  flex-shrink: 0;
  justify-content: center;
  height: 0;
  pointer-events: none;
}

/* Scrolled to the end, the bar would cover the last row. The dock's height is
   the room it needs under the list, on top of the 2rem foot of the .page-body. */
.selection-dock--open {
  height: 3rem;
}

.selection-bar {
  position: absolute;
  bottom: 1rem;
  display: flex;
  align-items: center;
  gap: 0.25rem;
  max-width: calc(100% - var(--page-pad) * 2);
  padding: 0.375rem 0.375rem 0.375rem 0.875rem;
  border-radius: var(--radius-lg);
  pointer-events: auto;
}

.selection-bar__count {
  margin: 0 0.5rem 0 0;
  font-size: 0.8125rem;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  color: var(--text);
  white-space: nowrap;
}

.selection-bar-enter-active,
.selection-bar-leave-active {
  transition:
    opacity var(--duration-base) var(--ease),
    transform var(--duration-base) var(--ease);
}

.selection-bar-enter-from,
.selection-bar-leave-to {
  opacity: 0;
  transform: translateY(0.375rem);
}
</style>
