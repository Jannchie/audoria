// Runs sandboxed before the page and hands it `window.audoriaDesktop`, whose
// shape the web app declares in web/src/vite-env.d.ts. Its presence alone tells
// the page it is in the desktop app. It is given to the connected server's
// pages too; the main process answers only the origin the window was opened on.
import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('audoriaDesktop', {
  getInfo: () => ipcRenderer.invoke('desktop:get-info'),
  openDataDir: () => ipcRenderer.invoke('desktop:open-data-dir'),
  connectServer: (address: string, options?: { sync: boolean, secretKey?: string }) => ipcRenderer.invoke('desktop:connect-server', address, options),
  useLocalLibrary: () => ipcRenderer.invoke('desktop:use-local-library'),
})
