// Runs sandboxed before the page and hands it `window.audoriaDesktop`, whose
// shape the web app declares in web/src/vite-env.d.ts. Its presence alone tells
// the page it is in the desktop app.
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('audoriaDesktop', {
  getInfo: () => ipcRenderer.invoke('desktop:get-info'),
  openDataDir: () => ipcRenderer.invoke('desktop:open-data-dir'),
})
