/// <reference types="vite/client" />

/** What the desktop app's preload script hands the page. Absent in a browser. */
interface AudoriaDesktop {
  /** `serverOrigin` is the server the library syncs with, or whose pages the window shows. */
  getInfo: () => Promise<{ version: string, dataDir: string, mode: 'local' | 'sync' | 'remote', serverOrigin: string | null }>
  openDataDir: () => Promise<void>
  /** An update downloaded and waiting to be installed, if any. */
  getReadyUpdate: () => Promise<{ version: string } | null>
  /** Calls back once an update has been downloaded; returns the unsubscribe. */
  onUpdateReady: (listener: (update: { version: string }) => void) => () => void
  /** Quits, installs the waiting update and starts the new version. */
  installUpdate: () => Promise<void>
  /**
   * Checks that an Audoria server answers there, then relaunches: syncing this
   * library with it (signed in with its secret key), or showing its pages.
   */
  connectServer: (address: string, options?: { sync: boolean, secretKey?: string }) => Promise<{ ok: true } | { ok: false, error: 'invalid-url' | 'unreachable' | 'not-audoria' | 'wrong-key' }>
  /** Relaunches on the library on this computer, no longer syncing. */
  useLocalLibrary: () => Promise<void>
}

interface Window {
  audoriaDesktop?: AudoriaDesktop
}
