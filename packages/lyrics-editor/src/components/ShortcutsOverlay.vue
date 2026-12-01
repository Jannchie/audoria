<script setup lang="ts">
import { computed } from 'vue'
import { useSession } from '../session.js'

const emit = defineEmits<{ close: [] }>()
const { t } = useSession()

const groups = computed(() => [
  {
    title: t.value.keysGlobal,
    keys: [
      [['Space', 'P'], t.value.keyPlay],
      [['1', '2', '3', '4'], t.value.keyStages],
      [['Shift', '←', '→'], t.value.keySeek],
      [['-', '='], t.value.keyRate],
      [['Ctrl', 'Z', 'Y'], t.value.keyUndo],
      [['?'], t.value.keyHelp],
    ],
  },
  {
    title: t.value.keysLine,
    keys: [
      [['['], t.value.keyLineTap],
      [[']'], t.value.keyLineEnd],
      [['⌫'], t.value.keyLineUndo],
      [['↑', '↓'], t.value.keyLineMove],
      [['A', 'D'], t.value.keyLineNudge],
      [['R'], t.value.keyLineReplay],
    ],
  },
  {
    title: t.value.keysWord,
    keys: [
      [['['], t.value.keyWordTap],
      [[']'], t.value.keyWordEnd],
      [['←', '→', '↑', '↓'], t.value.keyWordMove],
      [['A', 'D'], t.value.keyWordNudgeBegin],
      [['Z', 'C'], t.value.keyWordNudgeEnd],
      [['R'], t.value.keyWordReplay],
      [['M'], t.value.keyWordMerge],
      [['⌫'], t.value.keyWordClear],
    ],
  },
] as Array<{ title: string, keys: Array<[string[], string]> }>)
</script>

<template>
  <div
    class="so"
    @click.self="emit('close')"
  >
    <section
      class="so-card lte-float"
      role="dialog"
      :aria-label="t.shortcuts"
    >
      <header class="so-head">
        <h2>{{ t.shortcuts }}</h2>
        <button
          type="button"
          class="lte-icon-btn lte-icon-btn--sm"
          :aria-label="t.close"
          @click="emit('close')"
        >
          <svg
            class="lte-glyph"
            viewBox="0 0 24 24"
            aria-hidden="true"
          ><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </header>
      <div class="so-groups">
        <dl
          v-for="group in groups"
          :key="group.title"
          class="so-group"
        >
          <dt class="so-title">
            {{ group.title }}
          </dt>
          <div
            v-for="[keys, label] in group.keys"
            :key="label"
            class="so-row"
          >
            <dt>
              <kbd
                v-for="key in keys"
                :key="key"
                class="lte-kbd"
              >{{ key }}</kbd>
            </dt>
            <dd>{{ label }}</dd>
          </div>
        </dl>
      </div>
    </section>
  </div>
</template>

<style scoped>
.so {
  position: absolute;
  inset: 0;
  z-index: 10;
  display: grid;
  place-items: center;
  padding: 1rem;
  background: var(--lte-scrim);
  animation: so-in var(--lte-base) var(--lte-ease);
}
@keyframes so-in {
  from {
    opacity: 0;
  }
}
.so-card {
  width: min(62rem, 100%);
  max-height: 100%;
  overflow-y: auto;
}
.so-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.75rem 0.75rem 0.25rem 1.25rem;
}
.so-head h2 {
  margin: 0;
  font-size: 0.9375rem;
  font-weight: 500;
  line-height: 1.4;
}
.so-groups {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr));
  gap: 1.25rem 2rem;
  padding: 0.75rem 1.25rem 1.25rem;
}
.so-group {
  display: grid;
  align-content: start;
  gap: 0.5rem;
  margin: 0;
}
/* A quiet label over its rows. */
.so-title {
  margin-bottom: 0.125rem;
  color: var(--lte-faint);
  font-size: 0.75rem;
  font-weight: 500;
}
.so-row {
  display: grid;
  grid-template-columns: 6.5rem 1fr;
  gap: 0.75rem;
  align-items: baseline;
}
.so-row dt {
  display: flex;
  flex-wrap: wrap;
  gap: 0.2rem;
  margin: 0;
}
/* On the floating panel a key cap steps up, as every fill there does. */
.so-row .lte-kbd {
  background: var(--lte-line-hi);
  color: var(--lte-text);
}
.so-row dd {
  margin: 0;
  color: var(--lte-muted);
  font-size: 0.8125rem;
  line-height: 1.5;
}
</style>
