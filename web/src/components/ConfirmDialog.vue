<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useConfirm } from '../composables/useConfirm'
import { useDialogFocus } from '../composables/useDialogFocus'

const { t } = useI18n()
const { active, accept, cancel } = useConfirm()

const panelRef = ref<HTMLElement | null>(null)
const cancelRef = ref<HTMLButtonElement | null>(null)
const confirmRef = ref<HTMLButtonElement | null>(null)
const isOpen = computed(() => active.value !== null)

// Destructive actions start on "Cancel" so a stray Enter can't delete anything.
const { onKeydown } = useDialogFocus(isOpen, panelRef, {
  initialFocus: () => active.value?.danger ? cancelRef.value : confirmRef.value,
})

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    cancel()
    return
  }
  onKeydown(event)
}

function handleBackdropClick(event: MouseEvent): void {
  if (event.target === event.currentTarget) {
    cancel()
  }
}
</script>

<template>
  <Teleport to="body">
    <Transition name="overlay">
      <div
        v-if="active"
        class="overlay-backdrop confirm-backdrop"
        @mousedown="handleBackdropClick"
      >
        <div
          ref="panelRef"
          class="dialog confirm-panel"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="confirm-dialog-title"
          :aria-describedby="active.message ? 'confirm-dialog-message' : undefined"
          @keydown="handleKeydown"
        >
          <h2
            id="confirm-dialog-title"
            class="dialog__title"
          >
            {{ active.title }}
          </h2>
          <p
            v-if="active.message"
            id="confirm-dialog-message"
            class="dialog__text"
          >
            {{ active.message }}
          </p>
          <div class="confirm-actions">
            <button
              ref="cancelRef"
              type="button"
              class="btn btn--ghost"
              @click="cancel"
            >
              {{ active.cancelLabel ?? t('common.actions.cancel') }}
            </button>
            <button
              ref="confirmRef"
              type="button"
              class="btn"
              :class="active.danger ? 'btn--danger' : 'btn--primary'"
              @click="accept"
            >
              {{ active.confirmLabel ?? t('common.actions.save') }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.confirm-backdrop {
  z-index: 145;
}

/* A short question: title, text and actions in one block. */
.confirm-panel {
  gap: 0.375rem;
  width: min(100%, 23rem);
  padding: 1.25rem;
}

.confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5rem;
  margin-top: 1.125rem;
}
</style>
