<script setup lang="ts" generic="K extends string">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useContextMenu } from '../composables/useContextMenu'

// The toolbar of a list page: a search field with its shortcut hint and clear
// button, and the sort menu button at the far end.

const props = defineProps<{
  /** Also names the search field for screen readers. */
  placeholder: string
  /** Names the sort button: its text is only the order in use. */
  sortLabel: string
  sortOptions: ReadonlyArray<{ value: K, label: string }>
}>()

const search = defineModel<string>({ required: true })
const sort = defineModel<K>('sort', { required: true })

const { t } = useI18n()
const { openFromAnchor } = useContextMenu()
const searchInput = ref<HTMLInputElement | null>(null)

const sortText = computed(() => props.sortOptions.find(option => option.value === sort.value)?.label ?? '')

// Clearing is a step in typing something else, so the field keeps the focus.
function clearSearch(): void {
  search.value = ''
  searchInput.value?.focus()
}

function openSortMenu(event: MouseEvent): void {
  const anchor = event.currentTarget as HTMLElement | null
  if (!anchor) {
    return
  }
  openFromAnchor(anchor, props.sortOptions.map(option => ({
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
  <div class="page-toolbar list-toolbar">
    <label class="search-field list-search">
      <span
        class="i-jannchie-search"
        aria-hidden="true"
      />
      <input
        ref="searchInput"
        v-model="search"
        class="search-field__input"
        :placeholder="placeholder"
        :aria-label="placeholder"
        type="search"
        data-shortcut-search
        aria-keyshortcuts="/ Control+K Meta+K"
      >
      <button
        v-if="search"
        type="button"
        class="list-search__clear"
        :aria-label="t('common.actions.clear')"
        @click="clearSearch"
      >
        <span
          class="i-jannchie-x"
          aria-hidden="true"
        />
      </button>
      <kbd
        v-else
        class="kbd list-search__kbd"
        aria-hidden="true"
      >/</kbd>
    </label>
    <button
      type="button"
      class="btn btn--ghost list-sort"
      :aria-label="sortLabel"
      :title="sortLabel"
      @click.stop="openSortMenu"
    >
      <span
        class="i-jannchie-arrows-up-down"
        aria-hidden="true"
      />
      <span class="list-sort__text">{{ sortText }}</span>
    </button>
  </div>
</template>

<style scoped>
/* Builds on the shared .page-toolbar, .search-field and .btn. */

/* ---- Search on the left, sort at the far end ---- */
.list-toolbar {
  flex-wrap: nowrap;
}

.list-search {
  flex: 1 1 auto;
  width: auto;
  max-width: 20rem;
  padding-right: 0.3125rem;
}

/* Sits on the field's own fill, so it takes the step above a key cap's. */
.list-search__kbd {
  flex-shrink: 0;
  background: var(--fill-active);
}

/* Only hint at the shortcut where a physical keyboard is likely. */
@media (hover: none), (pointer: coarse) {
  .list-search {
    max-width: none;
  }

  .list-search__kbd {
    display: none;
  }
}

.list-search__clear {
  display: grid;
  flex-shrink: 0;
  place-items: center;
  width: 1.375rem;
  height: 1.375rem;
  padding: 0;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  font-size: 0.875rem;
  color: var(--text-3);
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease),
    color var(--duration-fast) var(--ease);
}

.list-search__clear:hover {
  background: var(--fill-active);
  color: var(--text);
}

@media (pointer: coarse) {
  .list-search__clear {
    width: 2rem;
    height: 2rem;
    font-size: 1rem;
  }
}

.list-sort {
  flex-shrink: 0;
  margin-left: auto;
}

/* On a phone the sort is just its icon. */
@media (max-width: 479px) {
  .list-sort__text {
    display: none;
  }
}
</style>
