import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { OpenAPIHono } from '@hono/zod-openapi'
import { createMcpRoutes, mcpAvailable } from './mcp/index.js'
import { api } from './routes.js'

export interface CreateAppOptions {
  /**
   * A built frontend (web/dist) to serve from the same origin, with an SPA
   * fallback to its index.html. Without one the root answers a health check.
   */
  frontendDir: string | null
}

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

/**
 * The whole HTTP surface: the API under /api/v1 and, when given, the frontend.
 * The database must be initialized first (initRuntimeDb).
 */
export function createApp({ frontendDir }: CreateAppOptions): OpenAPIHono {
  const app = new OpenAPIHono()
  app.route('/api/v1', api)
  // At the root: OAuth discovery lives under /.well-known on the origin.
  if (mcpAvailable()) {
    app.route('/', createMcpRoutes())
  }

  if (!frontendDir || !existsSync(frontendDir)) {
    app.get('/', c => c.json({ status: 'ok' }))
    return app
  }

  app.get('*', async (c) => {
    const reqPath = new URL(c.req.url).pathname
    const filePath = reqPath === '/' ? '/index.html' : reqPath
    const fullPath = path.join(frontendDir, filePath)

    if (fullPath.startsWith(frontendDir) && existsSync(fullPath)) {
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
    const indexPath = path.join(frontendDir, 'index.html')
    if (existsSync(indexPath)) {
      const content = readFileSync(indexPath)
      return c.body(content, 200, { 'Content-Type': 'text/html' })
    }

    return c.json({ message: 'Not Found' }, 404)
  })

  return app
}
