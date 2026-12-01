// Runs sandboxed before the page and hands it `window.audoriaDesktop`, whose
// shape the web app declares in web/src/vite-env.d.ts. Its presence alone tells
// the page it is in the desktop app.
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('audoriaDesktop', {
  getInfo: () => ipcRenderer.invoke('desktop:get-info'),
  openDataDir: () => ipcRenderer.invoke('desktop:open-data-dir'),
  getReadyUpdate: () => ipcRenderer.invoke('desktop:get-ready-update'),
  onUpdateReady: (listener: (update: { version: string }) => void) => {
    const handler = (_event: unknown, update: { version: string }) => listener(update)
    ipcRenderer.on('desktop:update-ready', handler)
    return () => {
      ipcRenderer.removeListener('desktop:update-ready', handler)
    }
  },
  installUpdate: () => ipcRenderer.invoke('desktop:install-update'),
})
