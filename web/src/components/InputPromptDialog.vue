<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useDialogFocus } from '../composables/useDialogFocus'
import { useInputPrompt } from '../composables/useInputPrompt'

const { t } = useI18n()
const { active, cancel, confirm } = useInputPrompt()

const value = ref('')
const inputRef = ref<HTMLInputElement | null>(null)
const panelRef = ref<HTMLElement | null>(null)

const isOpen = computed(() => active.value !== null)
const options = computed(() => active.value)
const { onKeydown } = useDialogFocus(isOpen, panelRef, { initialFocus: () => inputRef.value })

watch(isOpen, async (open) => {
  if (!open) {
    value.value = ''
    return
  }
  value.value = active.value?.defaultValue ?? ''
  await nextTick()
  inputRef.value?.focus()
  inputRef.value?.select()
})

function submit(): void {
  const trimmed = value.value.trim()
  if (!trimmed) {
    cancel()
    return
  }
  confirm(trimmed)
}

function handleBackdropClick(event: MouseEvent): void {
  if (event.target === event.currentTarget) {
    cancel()
  }
}

function handleKey(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    cancel()
    return
  }
  onKeydown(event)
}
</script>

<template>
  <Teleport to="body">
    <Transition name="overlay">
      <div
        v-if="isOpen && options"
        class="overlay-backdrop input-prompt-backdrop"
        role="dialog"
        aria-modal="true"
        aria-labelledby="input-prompt-title"
        @mousedown="handleBackdropClick"
        @keydown="handleKey"
      >
        <div
          ref="panelRef"
          class="dialog input-prompt-panel"
          @mousedown.stop
        >
          <h3
            id="input-prompt-title"
            class="dialog__title"
          >
            {{ options.title }}
          </h3>
          <input
            ref="inputRef"
            v-model="value"
            class="input input--lg"
            type="text"
            :maxlength="options.maxLength ?? 120"
            :placeholder="options.placeholder ?? ''"
            :aria-label="options.title"
            @keydown.enter="submit"
          >
          <div class="input-prompt-actions">
            <button
              type="button"
              class="btn btn--ghost"
              @click="cancel"
            >
              {{ options.cancelLabel ?? t('common.actions.cancel') }}
            </button>
            <button
              type="button"
              class="btn btn--primary"
              @click="submit"
            >
              {{ options.confirmLabel ?? t('common.actions.save') }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.input-prompt-backdrop {
  z-index: 140;
}

.input-prompt-panel {
  gap: 0.75rem;
  width: min(100%, 23rem);
  padding: 1.25rem;
}

.input-prompt-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 0.375rem;
}
</style>
