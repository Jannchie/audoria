<script setup lang="ts">
import { useEventListener } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { onBeforeRouteLeave } from 'vue-router'
import { useConfirm } from '../composables/useConfirm'

// The one line of chrome over an editor: back to the player, where you are (the tool, then the
// song), the state of what is being edited, and Save. It also answers Ctrl+S, and with
// `guardLeave` asks before unsaved changes are left behind, in the app or by closing the page.

const props = withDefaults(defineProps<{
  tool: string
  title: string
  subtitle?: string
  /** Shown in place of the state, as an alert. */
  error?: string
  /** Shown in place of the state while nothing is unsaved. */
  notice?: string
  dirty: boolean
  justSaved: boolean
  saving: boolean
  /** Whether what is there may be saved, besides having changed. */
  canSave?: boolean
  /** Ask before leaving unsaved changes; off where they are kept as a draft. */
  guardLeave?: boolean
}>(), { subtitle: '', error: '', notice: '', canSave: true, guardLeave: true })

const emit = defineEmits<{ save: [] }>()

const { t } = useI18n()
const { confirm } = useConfirm()

function save(): void {
  if (props.dirty && props.canSave && !props.saving) {
    emit('save')
  }
}

useEventListener(globalThis, 'keydown', (event: KeyboardEvent) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    save()
  }
})

useEventListener(globalThis, 'beforeunload', (event: BeforeUnloadEvent) => {
  if (props.guardLeave && props.dirty) {
    event.preventDefault()
  }
})

onBeforeRouteLeave(async () => {
  if (!props.guardLeave || !props.dirty) {
    return true
  }
  return confirm({ title: t('editor.leaveTitle'), confirmLabel: t('editor.leave'), danger: true })
})
</script>

<template>
  <header class="editor-bar">
    <RouterLink
      to="/player"
      class="icon-btn"
      :aria-label="t('editor.back')"
      :title="t('editor.back')"
    >
      <span
        class="i-jannchie-arrow-left"
        aria-hidden="true"
      />
    </RouterLink>
    <div class="editor-bar__title">
      <span class="editor-bar__crumb">{{ tool }}</span>
      <span
        class="editor-bar__crumb editor-bar__crumb--sep"
        aria-hidden="true"
      >/</span>
      <h1 class="page-title">
        {{ title }}
      </h1>
      <span
        v-if="subtitle"
        class="editor-bar__subtitle"
      >{{ subtitle }}</span>
    </div>
    <p
      v-if="error"
      class="editor-bar__state editor-bar__state--error"
      role="alert"
    >
      {{ error }}
    </p>
    <p
      v-else-if="dirty"
      class="editor-bar__state editor-bar__state--unsaved"
    >
      <span
        class="editor-bar__dot"
        aria-hidden="true"
      />
      {{ t('editor.unsaved') }}
    </p>
    <p
      v-else
      class="editor-bar__state"
    >
      {{ notice || (justSaved ? t('editor.saved') : '') }}
    </p>
    <slot name="actions" />
    <button
      type="button"
      class="btn btn--primary btn--sm editor-bar__save"
      :disabled="!dirty || !canSave || saving"
      title="Ctrl+S"
      @click="save"
    >
      {{ saving ? t('editor.saving') : t('editor.save') }}
    </button>
  </header>
</template>

<style scoped>
/* The editors below are full-width tools with 1rem margins; the bar keeps to them. */
.editor-bar {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 3.25rem;
  padding: 0.375rem 1rem 0.375rem calc(1rem - var(--bar-inset));
  border-bottom: 1px solid var(--line);
  box-sizing: border-box;
}

.editor-bar__title {
  display: flex;
  flex: 0 1 auto;
  align-items: baseline;
  gap: 0.5rem;
  min-width: 4rem;
}

.editor-bar__crumb {
  flex-shrink: 0;
  font-size: 0.8125rem;
  color: var(--text-3);
  white-space: nowrap;
}

.editor-bar__crumb--sep {
  color: var(--text-disabled);
}

.editor-bar__subtitle {
  flex: 0 100 auto;
  overflow: hidden;
  min-width: 0;
  font-size: 0.8125rem;
  color: var(--text-3);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.editor-bar__state {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 0.5rem;
  margin: 0 0 0 auto;
  font-size: 0.8125rem;
  color: var(--text-3);
  text-align: right;
}

.editor-bar__state--unsaved {
  color: var(--text-2);
}

.editor-bar__state--error {
  flex-shrink: 1;
  color: var(--danger);
}

.editor-bar__dot {
  flex-shrink: 0;
  width: 0.375rem;
  height: 0.375rem;
  border-radius: 50%;
  background: var(--warning);
}

.editor-bar__save {
  flex-shrink: 0;
}

/* A phone has room for the song and the state, not the rest. */
@media (--compact) {
  .editor-bar__crumb,
  .editor-bar__subtitle {
    display: none;
  }

  .editor-bar__state {
    flex-shrink: 1;
    max-width: 45%;
    font-size: 0.75rem;
    line-height: 1.3;
  }
}
</style>
