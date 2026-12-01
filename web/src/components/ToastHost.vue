<script setup lang="ts">
import { useToast } from '../composables/useToast'

const { toasts, dismiss } = useToast()
</script>

<template>
  <Teleport to="body">
    <div
      class="toast-host"
      role="status"
      aria-live="polite"
      aria-atomic="false"
    >
      <TransitionGroup name="toast">
        <div
          v-for="toast in toasts"
          :key="toast.id"
          class="toast"
          :class="`toast--${toast.tone}`"
          @click="dismiss(toast.id)"
        >
          <span
            v-if="toast.icon"
            class="toast-icon"
            :class="toast.icon"
            aria-hidden="true"
          />
          <span class="toast-message">{{ toast.message }}</span>
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<style scoped>
.toast-host {
  position: fixed;
  top: calc(env(safe-area-inset-top, 0px) + 0.75rem);
  left: 1rem;
  right: 1rem;
  z-index: 160;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.5rem;
  pointer-events: none;
}

/* Clear of the panel's header row. */
@media (min-width: 768px) {
  .toast-host {
    top: calc(env(safe-area-inset-top, 0px) + 1.25rem);
  }
}

.toast {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  max-width: 100%;
  min-height: 2.25rem;
  padding: 0.375rem 0.875rem;
  border: 1px solid var(--line-2);
  border-radius: var(--radius-full);
  background: var(--pop);
  box-shadow: var(--shadow-pop);
  color: var(--text);
  font-size: 0.8125rem;
  font-weight: 500;
  line-height: 1.3;
  pointer-events: auto;
  cursor: default;
}

.toast-icon {
  flex-shrink: 0;
  font-size: 1rem;
  color: var(--text-2);
}

.toast--success .toast-icon {
  color: var(--success);
}

.toast--danger .toast-icon {
  color: var(--danger);
}

.toast-message {
  min-width: 0;
  max-width: 28rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.toast-enter-active,
.toast-leave-active {
  transition: opacity var(--duration-base) var(--ease), transform var(--duration-base) var(--ease);
}

.toast-leave-active {
  position: absolute;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

.toast-move {
  transition: transform var(--duration-base) var(--ease);
}
</style>
