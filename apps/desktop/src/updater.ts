import type { UpdateInfo } from 'electron-updater'
import { appendFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
// Imported statically so the bundle require()s it: electron-updater defines
// `autoUpdater` as a getter on its CommonJS exports, which import() does not
// see. The getter creates the updater on first use, so a development run,
// which never reaches it, has nothing to configure.
import { autoUpdater } from 'electron-updater'

// Updates come from the GitHub releases named in electron-builder.yml
// (`publish`), whose address electron-builder writes into the package as
// app-update.yml. A new version is downloaded in the background; it is
// installed when the app quits, or at once when the person asks to restart.
// Nothing restarts the app on its own, so playback is never cut off.

const firstCheckDelayMs = 15_000
const checkIntervalMs = 6 * 60 * 60 * 1000

export interface ReadyUpdate {
  version: string
}

let started = false
let ready: ReadyUpdate | null = null

function writeLog(level: string, args: unknown[]): void {
  const logDir = app.getPath('logs')
  mkdirSync(logDir, { recursive: true })
  const text = args.map(arg => arg instanceof Error ? (arg.stack ?? arg.message) : typeof arg === 'string' ? arg : JSON.stringify(arg)).join(' ')
  appendFileSync(path.join(logDir, 'updater.log'), `${new Date().toISOString()} ${level} ${text}\n`)
}

const logger = {
  info: (...args: unknown[]) => writeLog('info', args),
  warn: (...args: unknown[]) => writeLog('warn', args),
  error: (...args: unknown[]) => writeLog('error', args),
  debug: (...args: unknown[]) => writeLog('debug', args),
}

export function readyUpdate(): ReadyUpdate | null {
  return ready
}

/**
 * Starts checking for updates in a packaged app (a development run has no
 * release to compare against). `onReady` is told once an update has been
 * downloaded and is waiting to be installed.
 */
export function startUpdater(onReady: (update: ReadyUpdate) => void): void {
  if (!app.isPackaged) {
    return
  }
  started = true
  autoUpdater.logger = logger
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  // Releases carry the full installer; there is no web installer to fetch.
  autoUpdater.disableWebInstaller = true

  autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
    ready = { version: info.version }
    onReady(ready)
  })
  // Being offline, or GitHub being slow, is no reason to bother anyone: the
  // next check tries again.
  autoUpdater.on('error', error => logger.warn('update check failed:', error))

  const check = (): void => {
    autoUpdater.checkForUpdates().catch(error => logger.warn('update check failed:', error))
  }
  setTimeout(check, firstCheckDelayMs)
  setInterval(check, checkIntervalMs)
}

/** Quits, installs the downloaded update without its wizard, and starts the new version. */
export function installUpdateNow(): void {
  if (started && ready) {
    autoUpdater.quitAndInstall(true, true)
  }
}
