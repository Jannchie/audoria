import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { config } from '../config.js'
import { findDeviceByToken } from '../sync/devices.js'
import { createOAuthRoutes, resourceMetadataUrl } from './oauth.js'
import { createLibraryServer } from './tools.js'

// The MCP endpoint, /mcp, and the OAuth that signs AI tools in to it (see
// oauth.ts). Only a self-hosted server with a SECRET_KEY has it: the desktop
// app's API is not reachable from outside, and a server without a key has
// nobody to ask for consent.

export function mcpAvailable(): boolean {
  return config.auth.mode === 'secret' && Boolean(config.secretKey)
}

export function createMcpRoutes(): Hono {
  const app = new Hono()

  // The tools reach these from anywhere, browser-based ones included; none of
  // them relies on cookies, so no origin needs singling out.
  const publicCors = cors({
    origin: '*',
    allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Authorization', 'Content-Type', 'Mcp-Protocol-Version', 'Mcp-Session-Id', 'Last-Event-ID'],
    exposeHeaders: ['WWW-Authenticate', 'Mcp-Session-Id'],
  })
  for (const path of ['/mcp', '/.well-known/*', '/oauth/register', '/oauth/token']) {
    app.use(path, publicCors)
  }

  app.route('/', createOAuthRoutes())

  // Stateless: each request gets a server and transport of its own, so nothing
  // is kept between requests and answers come back as plain JSON.
  app.all('/mcp', async (c) => {
    const header = c.req.header('authorization')
    const device = header?.startsWith('Bearer ') ? await findDeviceByToken(header.slice('Bearer '.length).trim()) : null
    if (!device) {
      c.header('WWW-Authenticate', `Bearer resource_metadata="${resourceMetadataUrl(c)}"`)
      return c.json({ error: 'invalid_token', error_description: 'Sign in to use the library' }, 401)
    }
    const server = createLibraryServer()
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    await server.connect(transport)
    return transport.handleRequest(c.req.raw)
  })

  return app
}
