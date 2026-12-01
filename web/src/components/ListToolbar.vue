<script setup lang="ts" generic="K extends string">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import SortMenuButton from './SortMenuButton.vue'

// The toolbar of a list page: a search field with its shortcut hint and clear
// button, and the sort menu button at the far end.

defineProps<{
  /** Also names the search field for screen readers. */
  placeholder: string
  /** Names the sort button: its text is only the order in use. */
  sortLabel: string
  sortOptions: ReadonlyArray<{ value: K, label: string }>
}>()

const search = defineModel<string>({ required: true })
const sort = defineModel<K>('sort', { required: true })

const { t } = useI18n()
const searchInput = ref<HTMLInputElement | null>(null)

// Clearing is a step in typing something else, so the field keeps the focus.
function clearSearch(): void {
  search.value = ''
  searchInput.value?.focus()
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
        class="icon-btn icon-btn--sm list-search__clear"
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
    <SortMenuButton
      v-model="sort"
      class="list-sort"
      :label="sortLabel"
      :options="sortOptions"
    />
  </div>
</template>

<style scoped>
/* Builds on the shared .page-toolbar, .search-field and .icon-btn. */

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

/* The shared icon button, at a size that fits inside the field. */
.list-search__clear {
  width: 1.375rem;
  height: 1.375rem;
  font-size: 0.875rem;
}

/* Under the pointer the field has itself taken the hover fill, so the button
   goes one step further. */
.list-search__clear:hover {
  background: var(--fill-active);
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

/* On a narrow phone the sort is just its icon. */
@media (--narrow) {
  .list-sort {
    --sort-menu-text: none;
  }
}
</style>
