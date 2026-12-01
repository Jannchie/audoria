<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

// In the desktop app's title bar, left of the window controls: shown once an
// update has been downloaded. It installs at the next quit anyway; this is for
// having it now. Nothing restarts the app unasked, so playback is never cut.

const { t } = useI18n()
const desktop = (globalThis as { audoriaDesktop?: AudoriaDesktop }).audoriaDesktop
const update = ref<{ version: string } | null>(null)
const installing = ref(false)
let unsubscribe: (() => void) | undefined

onMounted(async () => {
  if (!desktop) {
    return
  }
  unsubscribe = desktop.onUpdateReady((ready) => {
    update.value = ready
  })
  update.value ??= await desktop.getReadyUpdate()
})

onBeforeUnmount(() => unsubscribe?.())

function install(): void {
  installing.value = true
  void desktop?.installUpdate()
}
</script>

<template>
  <button
    v-if="update"
    type="button"
    class="btn update-button"
    :title="t('desktop.updateReady', { version: update.version })"
    :disabled="installing"
    @click="install"
  >
    <span
      class="i-jannchie-refresh"
      aria-hidden="true"
    />
    {{ t('desktop.restartToUpdate') }}
  </button>
</template>

<style scoped>
/* Level with the window controls, just left of them. */
.update-button {
  position: fixed;
  z-index: 1;
  top: calc((env(titlebar-area-height, 2.5rem) - 1.75rem) / 2);
  left: calc(env(titlebar-area-x, 0px) + env(titlebar-area-width, 100vw) - 0.5rem);
  height: 1.75rem;
  padding: 0 0.625rem;
  font-size: 0.8125rem;
  transform: translateX(-100%);
  -webkit-app-region: no-drag;
  app-region: no-drag;
}
</style>
