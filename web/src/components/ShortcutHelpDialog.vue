<script setup lang="ts">
import type { ShortcutDefinition, ShortcutGroup } from '../utils/shortcuts'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDialogFocus } from '../composables/useDialogFocus'
import { shortcutRegistry, useShortcutHelp } from '../composables/useKeyboardShortcuts'
import { detectMac, formatCombo } from '../utils/shortcuts'

const { t } = useI18n()
const { isOpen, close } = useShortcutHelp()
const panelRef = ref<HTMLElement | null>(null)
const { onKeydown } = useDialogFocus(isOpen, panelRef, { initialFocus: () => panelRef.value })
const isMac = detectMac()

const groupOrder: ShortcutGroup[] = ['playback', 'navigation', 'general']

interface Row {
  id: string
  label: string
  combos: string[][]
  range: boolean
}

function toRow(definition: ShortcutDefinition): Row {
  const options = { isMac, spaceLabel: t('shortcuts.space') }
  return {
    id: definition.id,
    label: t(definition.labelKey ?? definition.id),
    combos: definition.display ?? definition.combos.map(combo => formatCombo(combo, options)),
    range: Boolean(definition.display),
  }
}

// Recomputed on open so shortcuts registered later (and locale changes) show up.
const groups = computed(() => {
  if (!isOpen.value) {
    return []
  }
  const definitions = shortcutRegistry.list().filter(definition => definition.labelKey && definition.group)
  return groupOrder
    .map(group => ({
      group,
      rows: definitions.filter(definition => definition.group === group).map(toRow),
    }))
    .filter(section => section.rows.length > 0)
})

function handleBackdropClick(event: MouseEvent): void {
  if (event.target === event.currentTarget) {
    close()
  }
}
</script>

<template>
  <Teleport to="body">
    <Transition name="overlay">
      <div
        v-if="isOpen"
        class="overlay-backdrop shortcut-help-backdrop"
        @mousedown="handleBackdropClick"
      >
        <div
          ref="panelRef"
          class="dialog shortcut-help-panel"
          role="dialog"
          aria-modal="true"
          aria-labelledby="shortcut-help-title"
          tabindex="-1"
          @keydown="onKeydown"
        >
          <header class="dialog__header">
            <h2
              id="shortcut-help-title"
              class="dialog__title"
            >
              {{ t('shortcuts.title') }}
            </h2>
            <button
              type="button"
              class="icon-btn icon-btn--sm"
              :aria-label="t('common.actions.close')"
              @click="close"
            >
              <span
                class="i-jannchie-x"
                aria-hidden="true"
              />
            </button>
          </header>

          <div class="dialog__body shortcut-help-body">
            <section
              v-for="section in groups"
              :key="section.group"
              class="shortcut-help-section"
            >
              <h3 class="group-label shortcut-help-section-title">
                {{ t(`shortcuts.groups.${section.group}`) }}
              </h3>
              <dl class="shortcut-help-list">
                <div
                  v-for="row in section.rows"
                  :key="row.id"
                  class="shortcut-help-row"
                >
                  <dt class="shortcut-help-label">
                    {{ row.label }}
                  </dt>
                  <dd class="shortcut-help-keys">
                    <template
                      v-for="(combo, index) in row.combos"
                      :key="index"
                    >
                      <span
                        v-if="index > 0"
                        class="shortcut-help-sep"
                        aria-hidden="true"
                      >{{ row.range ? '–' : '/' }}</span>
                      <span class="shortcut-help-combo">
                        <kbd
                          v-for="cap in combo"
                          :key="cap"
                          class="kbd"
                        >{{ cap }}</kbd>
                      </span>
                    </template>
                  </dd>
                </div>
              </dl>
            </section>
          </div>

          <footer class="shortcut-help-footer">
            <i18n-t
              keypath="shortcuts.hint"
              tag="span"
            >
              <template #key>
                <kbd class="kbd">?</kbd>
              </template>
            </i18n-t>
          </footer>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.shortcut-help-backdrop {
  z-index: 150;
}

.shortcut-help-panel {
  width: min(100%, 40rem);
  max-height: min(40rem, calc(100dvh - 2rem));
}

.shortcut-help-body {
  display: grid;
  gap: 1.25rem;
}

@media (min-width: 640px) {
  .shortcut-help-body {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-template-rows: auto 1fr;
    column-gap: 2rem;
    align-items: start;
  }
  .shortcut-help-section:first-child {
    grid-row: span 2;
  }
}

.shortcut-help-section-title {
  margin-bottom: 0.25rem;
}

.shortcut-help-list {
  display: flex;
  flex-direction: column;
  margin: 0;
}

.shortcut-help-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  min-height: 2rem;
}

.shortcut-help-label {
  font-size: 0.875rem;
  color: var(--text);
}

.shortcut-help-keys {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.25rem;
  margin: 0;
}

.shortcut-help-combo {
  display: inline-flex;
  gap: 0.1875rem;
}

.shortcut-help-sep {
  font-size: 0.6875rem;
  color: var(--text-3);
}

.shortcut-help-footer {
  flex-shrink: 0;
  padding: 0.75rem 1.25rem 1rem;
  font-size: 0.75rem;
  color: var(--text-3);
}
</style>
