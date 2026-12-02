// Drives the title bar's update button (titlebar.html). The title bar has no
// script of its own: it is the app's, not the page's, so this preload works
// its DOM directly once it has loaded.
import { ipcRenderer } from 'electron'

interface UpdateLabel {
  label: string
  title: string
}

globalThis.addEventListener('DOMContentLoaded', () => {
  const button = document.querySelector('#update') as HTMLButtonElement
  const show = (update: UpdateLabel | null) => {
    if (!update) {
      return
    }
    button.textContent = update.label
    button.title = update.title
    button.classList.add('is-shown')
  }
  ipcRenderer.on('titlebar:update-ready', (_event, update: UpdateLabel) => show(update))
  void ipcRenderer.invoke('titlebar:get-update').then(show)
  button.addEventListener('click', () => {
    button.disabled = true
    void ipcRenderer.invoke('titlebar:install-update')
  })
})
