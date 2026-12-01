/// <reference types="vite/client" />

/** What the desktop app's preload script hands the page. Absent in a browser. */
interface AudoriaDesktop {
  getInfo: () => Promise<{ version: string, dataDir: string }>
  openDataDir: () => Promise<void>
  /** An update downloaded and waiting to be installed, if any. */
  getReadyUpdate: () => Promise<{ version: string } | null>
  /** Calls back once an update has been downloaded; returns the unsubscribe. */
  onUpdateReady: (listener: (update: { version: string }) => void) => () => void
  /** Quits, installs the waiting update and starts the new version. */
  installUpdate: () => Promise<void>
}

interface Window {
  audoriaDesktop?: AudoriaDesktop
}
