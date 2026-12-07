<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { getSourceDisplay } from '../utils/source'

// A track's source as its mark. With `linked`, a source that is a link opens its page, and
// with `named` the link also shows its site's name.

const props = defineProps<{
  source: string
  linked?: boolean
  named?: boolean
}>()

const { t } = useI18n()
const display = computed(() => getSourceDisplay(props.source))
</script>

<template>
  <a
    v-if="linked && display.href"
    class="track-source-link"
    :href="display.href"
    target="_blank"
    rel="noopener noreferrer"
    :title="display.href"
    :aria-label="t('player.openSource', { site: display.label })"
  >
    <span
      class="track-source-link__icon"
      :class="display.icon"
      aria-hidden="true"
    />
    <template v-if="named">{{ display.label }}</template>
  </a>
  <span
    v-else
    :class="display.icon"
    :title="display.label"
    aria-hidden="true"
  />
</template>

<style scoped>
.track-source-link {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.25rem;
  color: inherit;
  text-decoration: none;
}

.track-source-link:hover,
.track-source-link:focus-visible {
  color: var(--text);
  text-decoration: underline;
}

.track-source-link__icon {
  flex-shrink: 0;
}
</style>
