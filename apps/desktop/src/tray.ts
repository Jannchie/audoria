import type { BrowserWindow } from 'electron'
import path from 'node:path'
import { app, Menu, Tray } from 'electron'
import { localText } from './titleBar'

// The tray icon: closing the window only hides it there, so music keeps
// playing; the tray's menu brings the window back or quits. The app can also
// start at sign-in, straight into the tray.

/** Passed to a launch at sign-in, which starts without showing the window. */
export const startHiddenArg = '--hidden'

const texts = {
  en: { show: 'Show Audoria', startAtLogin: 'Start at login', quit: 'Quit Audoria' },
  ja: { show: 'Audoria を表示', startAtLogin: 'ログイン時に起動', quit: 'Audoria を終了' },
  zh: { show: '显示 Audoria', startAtLogin: '开机时启动', quit: '退出 Audoria' },
}

let tray: Tray | null = null

export function showWindow(win: BrowserWindow): void {
  if (win.isMinimized()) {
    win.restore()
  }
  win.show()
  win.focus()
}

/**
 * Whether the app starts at sign-in. Only a packaged app can: a development
 * run would register Electron itself.
 */
function startsAtLogin(): boolean {
  return app.isPackaged && app.getLoginItemSettings({ args: [startHiddenArg] }).openAtLogin
}

function setStartsAtLogin(openAtLogin: boolean): void {
  app.setLoginItemSettings({ openAtLogin, args: [startHiddenArg] })
}

/** A menu item that turns starting at sign-in on and off. */
export function startAtLoginMenuItem(): Electron.MenuItemConstructorOptions {
  return {
    label: localText(texts).startAtLogin,
    type: 'checkbox',
    checked: startsAtLogin(),
    enabled: app.isPackaged,
    click: item => setStartsAtLogin(item.checked),
  }
}

export function createTray(win: BrowserWindow, iconPath: string): void {
  const text = localText(texts)
  tray = new Tray(path.resolve(iconPath))
  tray.setToolTip('Audoria')
  // Clicking the icon brings the window back; its menu is on the right button.
  tray.on('click', () => showWindow(win))
  // Built when opened, so the start-at-login check is current.
  tray.on('right-click', () => {
    tray?.popUpContextMenu(Menu.buildFromTemplate([
      { label: text.show, click: () => showWindow(win) },
      { type: 'separator' },
      startAtLoginMenuItem(),
      { type: 'separator' },
      { label: text.quit, click: () => app.quit() },
    ]))
  })
}
