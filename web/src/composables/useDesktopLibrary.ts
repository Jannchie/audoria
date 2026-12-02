import { computed, onMounted, ref } from 'vue'

// The desktop app's choice of library: the one on this computer, kept in sync
// with a self-hosted server or not, or the server's own web app shown in the
// window. Connecting or going back relaunches the app, so nothing here
// changes the page in place.

// Named by the preload's interface (vite-env.d.ts), not again here.
export type ConnectError = Extract<Awaited<ReturnType<AudoriaDesktop['connectServer']>>, { ok: false }>['error']
export type DesktopLibraryMode = Awaited<ReturnType<AudoriaDesktop['getInfo']>>['mode']

export function useDesktopLibrary() {
  const desktop = (globalThis as { audoriaDesktop?: AudoriaDesktop }).audoriaDesktop
  const mode = ref<DesktopLibraryMode>('local')
  const serverOrigin = ref<string | null>(null)
  const address = ref('')
  /** Sync this library with the server (true), or only show the server's pages. */
  const sync = ref(true)
  const secretKey = ref('')
  const busy = ref(false)
  const error = ref<ConnectError | null>(null)

  onMounted(async () => {
    const info = await desktop?.getInfo()
    mode.value = info?.mode ?? 'local'
    serverOrigin.value = info?.serverOrigin ?? null
  })

  async function connect(): Promise<void> {
    if (!desktop || busy.value) {
      return
    }
    busy.value = true
    error.value = null
    const result = await desktop.connectServer(address.value, { sync: sync.value, secretKey: secretKey.value })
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
    mode,
    serverOrigin,
    address,
    sync,
    secretKey,
    busy,
    error,
    connect,
    useLocalLibrary,
  }
}
