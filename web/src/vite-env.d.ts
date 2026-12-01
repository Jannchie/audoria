/// <reference types="vite/client" />

/** What the desktop app's preload script hands the page. Absent in a browser. */
interface AudoriaDesktop {
  /** `serverOrigin` is set while the window shows a self-hosted server. */
  getInfo: () => Promise<{ version: string, dataDir: string, serverOrigin: string | null }>
  openDataDir: () => Promise<void>
  /** An update downloaded and waiting to be installed, if any. */
  getReadyUpdate: () => Promise<{ version: string } | null>
  /** Calls back once an update has been downloaded; returns the unsubscribe. */
  onUpdateReady: (listener: (update: { version: string }) => void) => () => void
  /** Quits, installs the waiting update and starts the new version. */
  installUpdate: () => Promise<void>
  /** Checks that an Audoria server answers there, then relaunches showing it. */
  connectServer: (address: string) => Promise<{ ok: true } | { ok: false, error: 'invalid-url' | 'unreachable' | 'not-audoria' }>
  /** Relaunches showing the library on this computer. */
  useLocalLibrary: () => Promise<void>
}

interface Window {
  audoriaDesktop?: AudoriaDesktop
}
