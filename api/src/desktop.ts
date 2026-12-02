// The API as the desktop app embeds it: run in an Electron utilityProcess,
// it serves the API and the built frontend on a random loopback port and works
// through the import worker's queue in the same process.
//
// Everything it needs arrives in the environment from the app's main process
// (apps/desktop/src/main.ts), before any module here loads: the configuration
// is read at import. The messages it exchanges with the main process are
// declared on that side, in apps/desktop/src/protocol.ts.
import process from 'node:process'
import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { config } from './config.js'
import { initRuntimeDb } from './db/runtime.js'
import { startWorker } from './importWorker.js'
import { startSyncing } from './sync/client.js'

/** Electron's channel to the parent process, present only in a utilityProcess. */
interface ParentPort {
  postMessage: (message: unknown) => void
  on: (event: 'message', listener: (event: { data: unknown }) => void) => void
}

const { parentPort } = process as unknown as { parentPort?: ParentPort }
if (!parentPort) {
  throw new Error('desktop.ts runs only as an Electron utility process')
}

const stopping = new AbortController()

initRuntimeDb()
const app = createApp({ frontendDir: process.env.AUDORIA_FRONTEND_DIR ?? null })

const server = serve(
  {
    fetch: app.fetch,
    hostname: '127.0.0.1',
    port: 0,
    // Keep the native Request/Response globals, as index.ts does.
    overrideGlobalObjects: false,
  },
  info => parentPort.postMessage({ type: 'ready', port: info.port }),
)

const worker = startWorker({ signal: stopping.signal }).catch((error: unknown) => {
  console.error('Import worker stopped:', error)
})

// Connected to a server, the library syncs with it (see sync/client.ts).
const syncing = config.sync
  ? startSyncing({ signal: stopping.signal }).catch((error: unknown) => {
      console.error('Sync stopped:', error)
    })
  : Promise.resolve()

// Asked to stop, it lets the task in hand finish rather than leave a half
// imported track behind.
parentPort.on('message', ({ data }) => {
  if ((data as { type?: unknown } | null)?.type !== 'stop') {
    return
  }
  stopping.abort()
  server.close()
  void Promise.all([worker, syncing]).then(() => process.exit(0))
})
