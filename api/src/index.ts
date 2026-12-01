import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { config } from './config.js'
import { initRuntimeDb } from './db/runtime.js'

initRuntimeDb()

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = createApp({ frontendDir: path.join(__dirname, '../../web/dist') })

serve(
  {
    fetch: app.fetch,
    port: config.port,
    // Keep the native Request/Response globals. Hono's replacements break
    // `instanceof Response` in @huggingface/transformers, so it never caches a
    // downloaded model and the cover mask fails whenever the cache is empty.
    overrideGlobalObjects: false,
  },
  (info) => {
    console.warn(`Server is running on http://localhost:${info.port}`)
  },
)
