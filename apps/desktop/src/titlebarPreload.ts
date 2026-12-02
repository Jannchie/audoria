// Drives the title bar (titlebar.html): the brand opens the app's menu, and
// the right end shows the update status, or the button that installs a
// downloaded update. The title bar has no script of its own: it is the app's,
// not the page's, so this preload works its DOM directly once it has loaded.
import { ipcRenderer } from 'electron'

interface TitleBarStatus {
  text: string
  title?: string
  installable: boolean
}

globalThis.addEventListener('DOMContentLoaded', () => {
  const brand = document.querySelector('#brand') as HTMLButtonElement
  const status = document.querySelector('#status') as HTMLButtonElement

  brand.addEventListener('click', () => {
    const box = brand.getBoundingClientRect()
    void ipcRenderer.invoke('titlebar:open-menu', box.left, box.bottom)
  })

  const show = (next: TitleBarStatus | null) => {
    status.classList.toggle('is-shown', next !== null)
    status.classList.toggle('is-button', next?.installable === true)
    status.disabled = next?.installable !== true
    status.textContent = next?.text ?? ''
    status.title = next?.title ?? ''
  }
  ipcRenderer.on('titlebar:status', (_event, next: TitleBarStatus | null) => show(next))
  void ipcRenderer.invoke('titlebar:get-status').then(show)
  status.addEventListener('click', () => {
    status.disabled = true
    void ipcRenderer.invoke('titlebar:install-update')
  })
})
