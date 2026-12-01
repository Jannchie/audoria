import type { UtilityProcess } from 'electron'
import type { ServerMessage, ServerStop } from './protocol'
import { randomBytes } from 'node:crypto'
import { createWriteStream, mkdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { app, BrowserWindow, dialog, ipcMain, net, protocol, shell, utilityProcess } from 'electron'
import ffmpegPath from 'ffmpeg-static'
import { path as ffprobePath } from 'ffprobe-static'
import { runSelfCheckApp } from './selfcheckMain'
import { installUpdateNow, readyUpdate, startUpdater } from './updater'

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
let quitting = false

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
  return event.senderFrame?.url.startsWith(`${appOrigin}/`) ?? false
}

function registerIpc(): void {
  ipcMain.handle('desktop:get-info', (event) => {
    if (!isAppFrame(event)) {
      throw new Error('Not allowed')
    }
    return { version: app.getVersion(), dataDir: libraryDir() }
  })
  ipcMain.handle('desktop:open-data-dir', async (event) => {
    if (!isAppFrame(event)) {
      throw new Error('Not allowed')
    }
    await shell.openPath(libraryDir())
  })
  ipcMain.handle('desktop:get-ready-update', (event) => {
    if (!isAppFrame(event)) {
      throw new Error('Not allowed')
    }
    return readyUpdate()
  })
  ipcMain.handle('desktop:install-update', (event) => {
    if (!isAppFrame(event)) {
      throw new Error('Not allowed')
    }
    installUpdateNow()
  })
}

function openExternally(url: string): void {
  if (/^https?:\/\//.test(url)) {
    void shell.openExternal(url)
  }
}

// Level with the sidebar's brand row (2.5rem) in the web app.
const titleBarHeight = 40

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
    // No title bar: the page reaches the top edge and the window controls are
    // drawn over it (web/src/composables/useTitleBarOverlay.ts). The colours
    // are the shell's: --bg under the controls, --text-2 for their glyphs.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#161618', symbolColor: '#a1a1aa', height: titleBarHeight },
    webPreferences: {
      preload: path.join(distDir, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
    },
  })
  win.once('ready-to-show', () => win.show())
  // Links out of the app open in the browser; the window stays on the app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternally(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`${appOrigin}/`)) {
      event.preventDefault()
      openExternally(url)
    }
  })
  void win.loadURL(`${appOrigin}/`)
  return win
}

async function startApp(): Promise<void> {
  try {
    server = await startServer()
  }
  catch (error) {
    dialog.showErrorBox('Audoria', error instanceof Error ? error.message : String(error))
    app.exit(1)
    return
  }
  protocol.handle(appScheme, handleAppRequest)
  registerIpc()
  mainWindow = createWindow()
  mainWindow.on('closed', () => {
    mainWindow = null
  })
  startUpdater((update) => {
    mainWindow?.webContents.send('desktop:update-ready', update)
  })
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
      if (mainWindow.isMinimized()) {
        mainWindow.restore()
      }
      mainWindow.focus()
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
