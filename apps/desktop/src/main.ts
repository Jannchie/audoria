import type { UtilityProcess } from 'electron'
import type { DesktopMode } from './desktopConfig'
import type { ServerMessage, ServerStop } from './protocol'
import { randomBytes } from 'node:crypto'
import { createWriteStream, mkdirSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell, utilityProcess, WebContentsView } from 'electron'
import ffmpegPath from 'ffmpeg-static'
import { path as ffprobePath } from 'ffprobe-static'
import { decryptToken, encryptToken, readDesktopMode, toServerOrigin, writeDesktopMode } from './desktopConfig'
import { runSelfCheckApp } from './selfcheckMain'
import { localText, titleBarMenu, titleBarStatus } from './titleBar'
import { createTray, showWindow, startAtLoginMenuItem, startHiddenArg } from './tray'
import { checkForUpdatesNow, installUpdateNow, onUpdateState, startUpdater, updateState } from './updater'

// The page is served from this origin. Its requests are forwarded to the
// embedded API by the main process, which adds the launch token; the page
// itself never sees the token or the API's port, and the origin stays the same
// across launches, so whatever the page keeps in localStorage survives.
const appScheme = 'audoria'
const appOrigin = `${appScheme}://app`

protocol.registerSchemesAsPrivileged([{
  scheme: appScheme,
  // `stream` lets <audio> seek with Range requests through the handler.
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true },
}])

// The main process is bundled to CommonJS, where __dirname is app/dist.
// eslint-disable-next-line unicorn/prefer-module
const distDir = __dirname

/**
 * Binary-shipping packages report paths inside app.asar, which a child process
 * cannot execute; electron-builder puts the real file in app.asar.unpacked.
 */
function unpackedPath(p: string): string {
  return p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`)
}

interface RunningServer {
  child: UtilityProcess
  port: number
  token: string
}

let server: RunningServer | null = null
let mainWindow: BrowserWindow | null = null
/** The page, in its view below the title bar (see createWindow). */
let pageView: WebContentsView | null = null
let quitting = false
// Read once at launch; switching modes saves the new one and relaunches.
let desktopMode: DesktopMode = { mode: 'local' }

/** The origin the window shows: the embedded app, or the connected server. */
function windowOrigin(): string {
  return desktopMode.mode === 'remote' ? desktopMode.serverOrigin : appOrigin
}

function libraryDir(): string {
  // A development run keeps its own library, away from the installed app's.
  return path.join(app.getPath('userData'), app.isPackaged ? 'library' : 'library-dev')
}

function frontendDir(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'web')
    : path.resolve(distDir, '../../../../web/dist')
}

function openServerLog(): NodeJS.WritableStream {
  const logDir = app.getPath('logs')
  mkdirSync(logDir, { recursive: true })
  return createWriteStream(path.join(logDir, 'server.log'), { flags: 'a' })
}

/** For a library that syncs, the server and this device's token, handed to the library service. */
function syncEnvironment(): Record<string, string> {
  if (desktopMode.mode !== 'sync') {
    return { AUDORIA_SYNC_ORIGIN: '', AUDORIA_SYNC_TOKEN: '' }
  }
  return { AUDORIA_SYNC_ORIGIN: desktopMode.serverOrigin, AUDORIA_SYNC_TOKEN: decryptToken(desktopMode.encryptedToken) }
}

async function startServer(): Promise<RunningServer> {
  if (!ffmpegPath) {
    throw new Error('ffmpeg-static has no binary for this platform')
  }
  const dataDir = libraryDir()
  const token = randomBytes(32).toString('base64url')
  const child = utilityProcess.fork(path.join(distDir, 'server.mjs'), [], {
    // The developer's own environment is passed through for PATH and the like;
    // everything the API reads to decide where data goes is set here.
    env: {
      ...process.env,
      AUDORIA_LOAD_DOTENV: 'false',
      AUDORIA_DATA_DIR: dataDir,
      AUDORIA_FRONTEND_DIR: frontendDir(),
      AUTH_MODE: 'desktop',
      AUDORIA_LAUNCH_TOKEN: token,
      DB_TYPE: 'sqlite',
      DB_PATH: path.join(dataDir, 'audoria.sqlite'),
      STORAGE_BACKEND: 'fs',
      STORAGE_FS_ROOT: path.join(dataDir, 'storage'),
      FEATURE_EXPLORE: 'false',
      FEATURE_COVER_MASK: 'false',
      FFMPEG_PATH: unpackedPath(ffmpegPath),
      FFPROBE_PATH: unpackedPath(ffprobePath),
      ...syncEnvironment(),
    },
    stdio: 'pipe',
    serviceName: 'Audoria API',
  })

  const log = openServerLog()
  for (const stream of [child.stdout, child.stderr]) {
    stream?.pipe(log, { end: false })
    if (!app.isPackaged) {
      stream?.pipe(process.stdout, { end: false })
    }
  }

  const port = await new Promise<number>((resolve, reject) => {
    child.once('message', (message: ServerMessage) => resolve(message.port))
    child.once('exit', code => reject(new Error(`The library service exited with code ${code} while starting. See ${path.join(app.getPath('logs'), 'server.log')}.`)))
  })

  child.on('exit', (code) => {
    if (quitting) {
      return
    }
    dialog.showErrorBox('Audoria', `The library service stopped unexpectedly (code ${code}). Audoria will close.`)
    app.exit(1)
  })

  return { child, port, token }
}

async function stopServer(): Promise<void> {
  const running = server
  if (!running) {
    return
  }
  server = null
  await new Promise<void>((resolve) => {
    const timeout = setTimeout(() => {
      running.child.kill()
      resolve()
    }, 3000)
    running.child.once('exit', () => {
      clearTimeout(timeout)
      resolve()
    })
    running.child.postMessage({ type: 'stop' } satisfies ServerStop)
  })
}

// Only what the API reads is forwarded. The page's own request carries headers
// that net.fetch refuses to send (a module script's Origin and Sec-Fetch-*
// among them), and none of them mean anything to the API.
const forwardedRequestHeaders = [
  'accept',
  'accept-language',
  'content-type',
  'range',
  'if-range',
  'if-none-match',
  'if-modified-since',
]

// The page may only run its own code. The outside hosts are what the web app
// reaches for on its own: Google Fonts and the Berkeley Mono files on
// cdn.jannchie.com, and for vocal separation in the lyrics
// editor the onnxruntime-web runtime on jsDelivr and the model on Hugging Face
// (which redirects downloads to its CDN hosts).
const contentSecurityPolicy = [
  `default-src 'self'`,
  `script-src 'self' 'wasm-unsafe-eval' https://cdn.jsdelivr.net`,
  `worker-src 'self' blob:`,
  `style-src 'self' 'unsafe-inline' https://fonts.googleapis.com`,
  `font-src 'self' data: https://fonts.gstatic.com https://cdn.jannchie.com`,
  `img-src 'self' data: blob:`,
  `media-src 'self' blob:`,
  `connect-src 'self' https://cdn.jsdelivr.net https://huggingface.co https://*.huggingface.co https://*.hf.co`,
  `object-src 'none'`,
  `base-uri 'self'`,
  `frame-ancestors 'none'`,
].join('; ')

function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers)
  headers.set('Content-Security-Policy', contentSecurityPolicy)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

async function handleAppRequest(request: Request): Promise<Response> {
  const url = new URL(request.url)
  if (url.host !== 'app' || !server) {
    return new Response('Not Found', { status: 404 })
  }
  const headers = new Headers()
  for (const name of forwardedRequestHeaders) {
    const value = request.headers.get(name)
    if (value !== null) {
      headers.set(name, value)
    }
  }
  headers.set('X-Audoria-Launch', server.token)
  const hasBody = request.method !== 'GET' && request.method !== 'HEAD'
  const response = await net.fetch(`http://127.0.0.1:${server.port}${url.pathname}${url.search}`, {
    method: request.method,
    headers,
    body: hasBody ? request.body : null,
    // A streamed request body must be declared half-duplex.
    ...(hasBody ? { duplex: 'half' } : {}),
    redirect: 'manual',
  } as RequestInit)
  // Set on every response: it governs documents and workers, and other
  // responses ignore it.
  return withSecurityHeaders(response)
}

function isAppFrame(event: Electron.IpcMainInvokeEvent): boolean {
  return event.senderFrame?.url.startsWith(`${windowOrigin()}/`) ?? false
}

type ConnectResult = { ok: true } | { ok: false, error: 'invalid-url' | 'unreachable' | 'not-audoria' | 'wrong-key' }

/** Signs this computer in to a server as a device of its own, for syncing (see api/src/sync/devices.ts). */
async function signInDevice(origin: string, secretKey: string): Promise<{ ok: true, deviceId: string, token: string } | { ok: false, error: 'unreachable' | 'wrong-key' }> {
  let response: Response
  try {
    response = await net.fetch(`${origin}/api/v1/auth/devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: secretKey, name: `Audoria on ${os.hostname()}` }),
      signal: AbortSignal.timeout(8000),
    })
  }
  catch {
    return { ok: false, error: 'unreachable' }
  }
  if (response.status === 401) {
    return { ok: false, error: 'wrong-key' }
  }
  const body = await response.json().catch(() => null) as { deviceId?: string, deviceToken?: string } | null
  if (!response.ok || !body?.deviceId || !body.deviceToken) {
    return { ok: false, error: 'unreachable' }
  }
  return { ok: true, deviceId: body.deviceId, token: body.deviceToken }
}

/** Revokes this computer's token on its server, as it stops syncing; unreachable, it is left. */
async function signOutDevice(mode: Extract<DesktopMode, { mode: 'sync' }>): Promise<void> {
  try {
    await net.fetch(`${mode.serverOrigin}/api/v1/auth/devices/${mode.deviceId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${decryptToken(mode.encryptedToken)}` },
      signal: AbortSignal.timeout(5000),
    })
  }
  catch {
    // Revoked from the server's settings instead, if it matters.
  }
}

/** Whether an Audoria server answers at this origin: its API reports its configuration. */
async function probeServer(origin: string): Promise<ConnectResult> {
  let response: Response
  try {
    response = await net.fetch(`${origin}/api/v1/app/config`, { signal: AbortSignal.timeout(8000) })
  }
  catch {
    return { ok: false, error: 'unreachable' }
  }
  const body = await response.json().catch(() => null) as { api?: unknown } | null
  return response.ok && typeof body?.api === 'object' ? { ok: true } : { ok: false, error: 'not-audoria' }
}

/** Saves the new mode and starts over in it: the library service runs only for the local one. */
function relaunchIn(mode: DesktopMode): void {
  writeDesktopMode(mode)
  app.relaunch()
  app.quit()
}

function registerIpc(): void {
  ipcMain.handle('desktop:get-info', (event) => {
    if (!isAppFrame(event)) {
      throw new Error('Not allowed')
    }
    return {
      version: app.getVersion(),
      dataDir: libraryDir(),
      mode: desktopMode.mode,
      serverOrigin: desktopMode.mode === 'local' ? null : desktopMode.serverOrigin,
    }
  })
  ipcMain.handle('desktop:connect-server', async (event, address: unknown, options: unknown): Promise<ConnectResult> => {
    if (!isAppFrame(event)) {
      throw new Error('Not allowed')
    }
    const origin = typeof address === 'string' ? toServerOrigin(address) : null
    if (!origin) {
      return { ok: false, error: 'invalid-url' }
    }
    const result = await probeServer(origin)
    if (!result.ok) {
      return result
    }
    const { sync, secretKey } = (options ?? {}) as { sync?: unknown, secretKey?: unknown }
    if (sync === true) {
      const device = await signInDevice(origin, typeof secretKey === 'string' ? secretKey : '')
      if (!device.ok) {
        return device
      }
      relaunchIn({ mode: 'sync', serverOrigin: origin, deviceId: device.deviceId, encryptedToken: encryptToken(device.token) })
      return { ok: true }
    }
    relaunchIn({ mode: 'remote', serverOrigin: origin })
    return { ok: true }
  })
  ipcMain.handle('desktop:use-local-library', async (event) => {
    if (!isAppFrame(event)) {
      throw new Error('Not allowed')
    }
    await leaveServer()
  })
  ipcMain.handle('desktop:open-data-dir', async (event) => {
    if (!isAppFrame(event)) {
      throw new Error('Not allowed')
    }
    await shell.openPath(libraryDir())
  })

  // The title bar (titlebarPreload.ts): its update status and button, and
  // the menu its brand opens.
  ipcMain.handle('titlebar:get-status', (event) => {
    fromTitleBar(event)
    return titleBarStatus(updateState())
  })
  ipcMain.handle('titlebar:install-update', (event) => {
    fromTitleBar(event)
    installUpdateNow()
  })
  ipcMain.handle('titlebar:open-menu', (event, x: unknown, y: unknown) => {
    fromTitleBar(event)
    if (!mainWindow) {
      return
    }
    Menu.buildFromTemplate([
      ...titleBarMenu(desktopMode, updateState(), {
        checkForUpdates: checkForUpdatesNow,
        installUpdate: installUpdateNow,
        useLocalLibrary: () => void leaveServer(),
        openConnectSettings: () => void pageView?.webContents.loadURL(`${appOrigin}/settings`),
        openLibraryFolder: () => void shell.openPath(libraryDir()),
      }),
      { type: 'separator' },
      startAtLoginMenuItem(),
    ]).popup({ window: mainWindow, x: Math.round(Number(x) || 0), y: Math.round(Number(y) || 0) })
  })
}

/** Answers the window's own title bar only. */
function fromTitleBar(event: Electron.IpcMainInvokeEvent): void {
  if (event.sender !== mainWindow?.webContents) {
    throw new Error('Not allowed')
  }
}

/** Back to the library on this computer, signing this device out of a server it synced with. */
async function leaveServer(): Promise<void> {
  if (desktopMode.mode === 'sync') {
    await signOutDevice(desktopMode)
  }
  relaunchIn({ mode: 'local' })
}

function openExternally(url: string): void {
  if (/^https?:\/\//.test(url)) {
    void shell.openExternal(url)
  }
}

// The title bar the app draws above the page: as tall as Windows' own.
const titleBarHeight = 32

/**
 * The window is the app's title bar (titlebar.html): it drags the window,
 * and the window controls are drawn over its right end. The page sits in a
 * view below it, so no page has to make room for the controls or offer
 * somewhere to drag the window by, whatever it is (a server's pages included).
 */
function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 360,
    minHeight: 560,
    show: false,
    backgroundColor: '#161618',
    autoHideMenuBar: true,
    // A packaged app shows its executable's icon; a development run would
    // otherwise show Electron's.
    ...(app.isPackaged ? {} : { icon: path.resolve(distDir, '../../build/icon.ico') }),
    // The colours are the web app's: --bg under the controls, --text-2 for
    // their glyphs.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#161618', symbolColor: '#a1a1aa', height: titleBarHeight },
    webPreferences: {
      preload: path.join(distDir, 'titlebarPreload.cjs'),
      sandbox: true,
      contextIsolation: true,
    },
  })
  void win.loadFile(path.join(distDir, 'titlebar.html'))

  const page = new WebContentsView({
    webPreferences: {
      preload: path.join(distDir, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      // Hidden in the tray, the player keeps time and moves on as usual.
      backgroundThrottling: false,
    },
  })
  page.setBackgroundColor('#161618')
  pageView = page
  win.contentView.addChildView(page)
  // A page in HTML full screen takes the title bar's room too.
  let pageFullScreen = false
  const layout = () => {
    const { width, height } = win.getContentBounds()
    const top = pageFullScreen ? 0 : titleBarHeight
    page.setBounds({ x: 0, y: top, width, height: height - top })
  }
  layout()
  win.on('resize', layout)
  page.webContents.on('enter-html-full-screen', () => {
    pageFullScreen = true
    layout()
  })
  page.webContents.on('leave-html-full-screen', () => {
    pageFullScreen = false
    layout()
  })

  // The title bar carries the brand, so the page's sidebar leaves its own out.
  // Put in from here rather than by the page, so a server's pages of any
  // version look the same.
  page.webContents.on('dom-ready', () => {
    void page.webContents.insertCSS('.sidebar-brand { display: none !important; }')
  })
  // Started at sign-in, the app waits in the tray until asked for.
  if (!process.argv.includes(startHiddenArg)) {
    win.once('ready-to-show', () => win.show())
  }
  // Closing hides the window in the tray, and the music plays on; quitting
  // (from the tray, or to update or switch libraries) closes it for real.
  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault()
      win.hide()
    }
  })
  win.on('focus', () => page.webContents.focus())
  // Links out of the app open in the browser; the page stays on the app.
  page.webContents.setWindowOpenHandler(({ url }) => {
    openExternally(url)
    return { action: 'deny' }
  })
  page.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${windowOrigin()}/`)) {
      event.preventDefault()
      openExternally(url)
    }
  })
  if (desktopMode.mode === 'remote') {
    offerWayOutWhenUnreachable(win, page.webContents, desktopMode.serverOrigin)
  }
  void page.webContents.loadURL(`${windowOrigin()}/`)
  return win
}

const unreachableText = {
  en: { message: (origin: string) => `Can’t reach ${origin}`, buttons: ['Try again', 'Use this computer’s library', 'Quit'] },
  ja: { message: (origin: string) => `${origin} に接続できません`, buttons: ['再試行', 'このコンピューターのライブラリを使う', '終了'] },
  zh: { message: (origin: string) => `无法连接 ${origin}`, buttons: ['重试', '改用本机曲库', '退出'] },
}

/**
 * The server's page is the only way back to the local library, so when it does
 * not load (offline, the server down) the window would be a dead end. Instead
 * the person is asked what to do.
 */
function offerWayOutWhenUnreachable(win: BrowserWindow, page: Electron.WebContents, origin: string): void {
  page.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
    // -3 is a load the page itself cancelled, such as by navigating again.
    if (!isMainFrame || errorCode === -3) {
      return
    }
    const text = localText(unreachableText)
    win.show()
    void dialog.showMessageBox(win, {
      type: 'warning',
      message: text.message(origin),
      detail: errorDescription,
      buttons: text.buttons,
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    }).then(({ response }) => {
      if (response === 0) {
        void page.loadURL(`${origin}/`)
      }
      else if (response === 1) {
        relaunchIn({ mode: 'local' })
      }
      else {
        app.quit()
      }
    })
  })
}

async function startApp(): Promise<void> {
  desktopMode = readDesktopMode()
  // Connected to a server, the window shows that server's own web app; the
  // library service on this computer is not needed.
  if (desktopMode.mode !== 'remote') {
    try {
      server = await startServer()
    }
    catch (error) {
      dialog.showErrorBox('Audoria', error instanceof Error ? error.message : String(error))
      app.exit(1)
      return
    }
    protocol.handle(appScheme, handleAppRequest)
  }
  registerIpc()
  mainWindow = createWindow()
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  createTray(mainWindow, path.join(distDir, 'icon.ico'))
  onUpdateState((state) => {
    mainWindow?.webContents.send('titlebar:status', titleBarStatus(state))
  })
  startUpdater()
}

function main(): void {
  const selfCheck = process.argv.includes('--selfcheck') || process.argv.includes('--selfcheck-exit')
  if (selfCheck) {
    app.whenReady().then(() => runSelfCheckApp(process.argv.includes('--selfcheck-exit')), (error) => {
      console.error(error)
      app.exit(3)
    })
    app.on('window-all-closed', () => app.quit())
    return
  }

  // A second launch only brings the first window forward: two services on one
  // library would contend for the same database.
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    return
  }
  app.on('second-instance', () => {
    if (mainWindow) {
      showWindow(mainWindow)
    }
  })

  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', (event) => {
    if (quitting) {
      return
    }
    quitting = true
    if (server) {
      event.preventDefault()
      void stopServer().then(() => app.quit())
    }
  })

  void app.whenReady().then(startApp)
}

main()
