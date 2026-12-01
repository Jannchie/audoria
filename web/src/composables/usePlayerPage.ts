import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'

/**
 * Getting to the player page and back, for everything that does it: the player
 * bar's expand key, the page's own close key, the L and Escape shortcuts.
 * Call it from a component's setup.
 */
export function usePlayerPage() {
  const route = useRoute()
  const router = useRouter()

  const isOpen = computed(() => route.meta.expandedPlayer === true)

  function open(): void {
    void router.push('/player')
  }

  function leave(): void {
    // The router records where it came from in the history state. Opened
    // straight from a link there is no such entry: going back would leave the
    // app or do nothing, so the library stands in for "where you were".
    const back = (globalThis.history?.state as { back?: string | null } | null)?.back
    if (back) {
      router.back()
    }
    else {
      void router.push('/library')
    }
  }

  function toggle(): void {
    if (isOpen.value) {
      leave()
    }
    else {
      open()
    }
  }

  return {
    isOpen,
    leave,
    open,
    toggle,
  }
}
