import type { ProgressInfo, UpdateInfo } from 'electron-updater'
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
//
// Checks run on their own (after launch, then every six hours) and when asked
// from the title bar's menu. Only an asked-for check reports that there was
// nothing new, or that it failed: one running on its own stays quiet.

const firstCheckDelayMs = 15_000
const checkIntervalMs = 6 * 60 * 60 * 1000
/** How long the answer to an asked-for check stays in the title bar. */
const answerShownMs = 4000

export type UpdateState
  = | { kind: 'idle' }
    /** A development run, which has no release to update from. */
    | { kind: 'unsupported' }
    | { kind: 'checking' }
    | { kind: 'downloading', version: string, percent: number }
    | { kind: 'ready', version: string }
    | { kind: 'up-to-date' }
    | { kind: 'failed' }

let state: UpdateState = { kind: app.isPackaged ? 'idle' : 'unsupported' }
let asked = false
let answerTimer: NodeJS.Timeout | null = null
const listeners: Array<(state: UpdateState) => void> = []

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

function setState(next: UpdateState): void {
  if (answerTimer) {
    clearTimeout(answerTimer)
    answerTimer = null
  }
  state = next
  for (const listener of listeners) {
    listener(state)
  }
  // An answer is shown for a moment, then the title bar is quiet again.
  if (next.kind === 'up-to-date' || next.kind === 'failed') {
    answerTimer = setTimeout(setState, answerShownMs, { kind: 'idle' })
  }
}

export function updateState(): UpdateState {
  return state
}

/** Calls back on every change of the update state. */
export function onUpdateState(listener: (state: UpdateState) => void): void {
  listeners.push(listener)
}

function check(): void {
  // An update already downloaded or on its way needs no new check.
  if (state.kind === 'checking' || state.kind === 'downloading' || state.kind === 'ready') {
    return
  }
  autoUpdater.checkForUpdates().catch(error => logger.warn('update check failed:', error))
}

/** Checks for an update now, as asked from the title bar's menu, and says how it went. */
export function checkForUpdatesNow(): void {
  if (state.kind === 'unsupported') {
    return
  }
  asked = true
  check()
}

/** Starts checking for updates, in a packaged app (a development run has no release to compare against). */
export function startUpdater(): void {
  if (!app.isPackaged) {
    return
  }
  autoUpdater.logger = logger
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  // Releases carry the full installer; there is no web installer to fetch.
  autoUpdater.disableWebInstaller = true

  autoUpdater.on('checking-for-update', () => {
    if (asked) {
      setState({ kind: 'checking' })
    }
  })
  autoUpdater.on('update-available', (info: UpdateInfo) => {
    asked = false
    setState({ kind: 'downloading', version: info.version, percent: 0 })
  })
  autoUpdater.on('download-progress', (progress: ProgressInfo) => {
    if (state.kind === 'downloading') {
      setState({ ...state, percent: Math.floor(progress.percent) })
    }
  })
  autoUpdater.on('update-downloaded', (info: UpdateInfo) => {
    setState({ kind: 'ready', version: info.version })
  })
  autoUpdater.on('update-not-available', () => {
    setState(asked ? { kind: 'up-to-date' } : { kind: 'idle' })
    asked = false
  })
  // Being offline, or GitHub being slow, is no reason to bother anyone unless
  // they asked: the next check tries again.
  autoUpdater.on('error', (error) => {
    logger.warn('update check failed:', error)
    setState(asked ? { kind: 'failed' } : state.kind === 'ready' ? state : { kind: 'idle' })
    asked = false
  })

  setTimeout(check, firstCheckDelayMs)
  setInterval(check, checkIntervalMs)
}

/** Quits, installs the downloaded update without its wizard, and starts the new version. */
export function installUpdateNow(): void {
  if (state.kind === 'ready') {
    autoUpdater.quitAndInstall(true, true)
  }
}
