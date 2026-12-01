/// <reference types="vite/client" />

/** What the desktop app's preload script hands the page. Absent in a browser. */
interface AudoriaDesktop {
  getInfo: () => Promise<{ version: string, dataDir: string }>
  openDataDir: () => Promise<void>
}

interface Window {
  audoriaDesktop?: AudoriaDesktop
}
