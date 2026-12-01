import { shallowRef } from 'vue'

// The page does not scroll with the document: it scrolls inside the shell's
// panel (see App.vue). The shell registers that element here, so the router
// can restore positions and a page can scroll itself.
const scroller = shallowRef<HTMLElement | null>(null)

export function useAppScroll() {
  function scrollToTop(behavior: ScrollBehavior = 'auto'): void {
    scroller.value?.scrollTo({ top: 0, behavior })
  }

  return {
    /** The element pages scroll in; null until the shell is mounted. */
    scroller,
    scrollToTop,
  }
}
