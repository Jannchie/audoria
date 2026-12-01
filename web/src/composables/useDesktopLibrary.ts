import { computed, onMounted, ref } from 'vue'

// The desktop app's choice of library: the one on this computer, or a
// self-hosted server's, whose own web app the window then shows. Connecting or
// going back relaunches the app, so nothing here changes the page in place.

export type ConnectError = 'invalid-url' | 'unreachable' | 'not-audoria'

export function useDesktopLibrary() {
  const desktop = (globalThis as { audoriaDesktop?: AudoriaDesktop }).audoriaDesktop
  const serverOrigin = ref<string | null>(null)
  const address = ref('')
  const busy = ref(false)
  const error = ref<ConnectError | null>(null)

  onMounted(async () => {
    const info = await desktop?.getInfo()
    serverOrigin.value = info?.serverOrigin ?? null
  })

  async function connect(): Promise<void> {
    if (!desktop || busy.value) {
      return
    }
    busy.value = true
    error.value = null
    const result = await desktop.connectServer(address.value)
    // On success the app relaunches on the server; stay busy until it does.
    if (!result.ok) {
      error.value = result.error
      busy.value = false
    }
  }

  function useLocalLibrary(): void {
    busy.value = true
    void desktop?.useLocalLibrary()
  }

  return {
    isDesktop: computed(() => desktop !== undefined),
    serverOrigin,
    address,
    busy,
    error,
    connect,
    useLocalLibrary,
  }
}
