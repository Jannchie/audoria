import type { ApiReferenceConfiguration } from '@scalar/hono-api-reference'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import { OpenAPIHono } from '@hono/zod-openapi'
import { Scalar } from '@scalar/hono-api-reference'
import { initRuntimeDb } from './db/runtime.js'
import { api, config } from './routes.js'

initRuntimeDb()

// ── OpenAPI document and reference page ──
// Registered before the mount below: app.route() copies the routes `api` has
// at that moment, so anything added to `api` afterwards is never served.
api.doc31('/openapi.json', {
  openapi: '3.1.0',
  info: {
    title: 'Audoria API',
    version: '1.0.0',
  },
})

type ScalarDocsConfig = Partial<ApiReferenceConfiguration> & {
  spec?: {
    url?: string
    content?: string
  }
}

const docsMiddleware = Scalar({
  spec: {
    url: '/api/v1/openapi.json',
  },
  pageTitle: 'Audoria API Reference',
} as ScalarDocsConfig)

api.get('/docs', docsMiddleware)

// ── Mount API under /api/v1, then serve frontend SPA ──
const app = new OpenAPIHono()
app.route('/api/v1', api)

// ── In production, serve frontend SPA from the same origin ──
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const frontendDistPath = path.join(__dirname, '../../web/dist')

if (existsSync(frontendDistPath)) {
  const mimeTypes: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'application/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.json': 'application/json',
    '.woff2': 'font/woff2',
    '.ico': 'image/x-icon',
  }

  app.get('*', async (c) => {
    const reqPath = new URL(c.req.url).pathname
    const filePath = reqPath === '/' ? '/index.html' : reqPath
    const fullPath = path.join(frontendDistPath, filePath)

    if (fullPath.startsWith(frontendDistPath) && existsSync(fullPath)) {
      const ext = path.extname(fullPath)
      const basename = path.basename(fullPath)
      const content = readFileSync(fullPath)

      // sw.js and workbox bundles must never be cached — they carry the
      // precache revision list.  Stale SW means stale app forever.
      const isServiceWorker = basename === 'sw.js' || basename.startsWith('workbox-')
      const cacheControl = ext === '.html' || isServiceWorker
        ? 'no-store, max-age=0'
        : 'public, max-age=31536000, immutable'

      return c.body(content, 200, {
        'Content-Type': mimeTypes[ext] ?? 'application/octet-stream',
        'Cache-Control': cacheControl,
      })
    }

    // SPA fallback: serve index.html for client-side routes
    const indexPath = path.join(frontendDistPath, 'index.html')
    if (existsSync(indexPath)) {
      const content = readFileSync(indexPath)
      return c.body(content, 200, { 'Content-Type': 'text/html' })
    }

    return c.json({ message: 'Not Found' }, 404)
  })
}
else {
  app.get('/', c => c.json({ status: 'ok' }))
}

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
