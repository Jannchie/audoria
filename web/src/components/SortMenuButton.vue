<script setup lang="ts" generic="K extends string">
import { computed } from 'vue'
import { useContextMenu } from '../composables/useContextMenu'

// The sort control of a list: a quiet button whose text is the order in use,
// and which opens the menu of orders to choose from.
//
// Where it sits, and at which widths it is only its icon, is up to the page:
// to drop the text, set `--sort-menu-text: none` on the button.

const props = defineProps<{
  /** Names the button: its text is only the order in use. */
  label: string
  options: ReadonlyArray<{ value: K, label: string }>
}>()

const sort = defineModel<K>({ required: true })

const { openFromAnchor } = useContextMenu()

const text = computed(() => props.options.find(option => option.value === sort.value)?.label ?? '')

function openMenu(event: MouseEvent): void {
  const anchor = event.currentTarget as HTMLElement | null
  if (!anchor) {
    return
  }
  openFromAnchor(anchor, props.options.map(option => ({
    id: `sort:${option.value}`,
    label: option.label,
    icon: sort.value === option.value ? 'i-jannchie-check' : 'i-jannchie-dot',
    onSelect: () => {
      sort.value = option.value
    },
  })))
}
</script>

<template>
  <button
    type="button"
    class="btn btn--ghost"
    :aria-label="label"
    :title="label"
    @click.stop="openMenu"
  >
    <span
      class="i-jannchie-arrows-up-down"
      aria-hidden="true"
    />
    <span class="sort-menu-text">{{ text }}</span>
  </button>
</template>

<style scoped>
.sort-menu-text {
  display: var(--sort-menu-text, inline);
}
</style>
