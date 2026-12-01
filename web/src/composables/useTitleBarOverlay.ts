import { readonly, ref } from 'vue'

// The desktop app has no title bar of its own: the window's controls are drawn
// over the top right of the page (Window Controls Overlay). While they are
// shown, the shell reaches the window's top edge and keeps clear of them; the
// strip's height and the room left of the controls come from the
// `titlebar-area-*` CSS environment variables. In a browser, and while the
// desktop window is full screen, there is no overlay.

interface WindowControlsOverlayLike extends EventTarget {
  visible: boolean
}

const overlay = (navigator as Navigator & { windowControlsOverlay?: WindowControlsOverlayLike }).windowControlsOverlay
const visible = ref(overlay?.visible ?? false)

overlay?.addEventListener('geometrychange', (event) => {
  visible.value = (event as Event & { visible: boolean }).visible
})

export function useTitleBarOverlay() {
  return { visible: readonly(visible) }
}
