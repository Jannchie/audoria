import type { Context } from 'hono'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { getCookie } from 'hono/cookie'
import { config } from '../config.js'
import { createSessionToken, secretMatches, setSessionCookie, verifySessionToken } from '../session.js'
import { createDevice } from '../sync/devices.js'

// How an AI tool (Claude Code, Cursor, VS Code, Claude.ai…) signs in to the
// server's MCP endpoint, as the MCP authorization spec lays out: the endpoint
// answers 401 and names its metadata, the tool finds the authorization server
// there, registers itself, and sends the person's browser to the consent page
// below. Once they allow it (signing in with the SECRET_KEY if this browser
// has no session yet), the tool trades the code for a token.
//
// The token is a device token (sync/devices.ts), so each connected tool shows
// up in Settings next to the synced devices and can be revoked the same way.
// Nothing else is stored: a registered client's id carries its own details,
// signed with the SECRET_KEY, and codes live in memory for a few minutes.

const CODE_TTL_MS = 10 * 60 * 1000
const CLIENT_METADATA_TTL_MS = 10 * 60 * 1000
const MAX_REDIRECT_URIS = 10

/** The address people reach the server at, as the tools must see it. */
export function publicOrigin(c: Context): string {
  if (config.publicUrl) {
    return config.publicUrl
  }
  const url = new URL(c.req.url)
  const forwardedProto = c.req.header('x-forwarded-proto')?.split(',')[0]?.trim()
  const forwardedHost = c.req.header('x-forwarded-host')?.split(',')[0]?.trim()
  const proto = forwardedProto || url.protocol.slice(0, -1)
  const host = forwardedHost || c.req.header('host') || url.host
  return `${proto}://${host}`
}

export function resourceMetadataUrl(c: Context): string {
  return `${publicOrigin(c)}/.well-known/oauth-protected-resource/mcp`
}

// ── Clients ──

interface Client {
  id: string
  name: string
  redirectUris: string[]
}

function sign(payload: string): string {
  return createHmac('sha256', config.secretKey!).update(`oauth-client:${payload}`).digest('base64url')
}

/** A client's id, which carries its name and redirect URIs, signed. */
function encodeClientId(name: string, redirectUris: string[]): string {
  const payload = Buffer.from(JSON.stringify({ n: name, r: redirectUris })).toString('base64url')
  return `ac1.${payload}.${sign(payload)}`
}

function decodeClientId(id: string): Client | null {
  const [prefix, payload, signature] = id.split('.')
  if (prefix !== 'ac1' || !payload || !signature) {
    return null
  }
  const expected = Buffer.from(sign(payload))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return null
  }
  try {
    const { n, r } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { n: string, r: string[] }
    return { id, name: n, redirectUris: r }
  }
  catch {
    return null
  }
}

/**
 * Where a client may be sent back to: a web address over HTTPS, the loopback
 * over plain HTTP (a tool listening on a local port), or an app's own scheme
 * (cursor://, vscode://). Schemes that run code or read files are not.
 */
function isAllowedRedirectUri(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  }
  catch {
    return false
  }
  if (url.hash) {
    return false
  }
  if (url.protocol === 'https:') {
    return true
  }
  if (url.protocol === 'http:') {
    return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  }
  return !['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:', 'ftp:', 'ws:', 'wss:'].includes(url.protocol)
}

const clientMetadataCache = new Map<string, { client: Client, expiresAt: number }>()

/**
 * A client named by the address of its metadata document (an MCP "Client ID
 * Metadata Document"): fetched, and trusted for the redirect URIs it lists.
 */
async function fetchClientMetadata(id: string): Promise<Client | null> {
  const cached = clientMetadataCache.get(id)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.client
  }
  try {
    const response = await fetch(id, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(5000) })
    const text = response.ok ? await response.text() : ''
    if (!text || text.length > 64 * 1024) {
      return null
    }
    const doc = JSON.parse(text) as { client_id?: unknown, client_name?: unknown, redirect_uris?: unknown }
    const redirectUris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.filter((uri): uri is string => typeof uri === 'string' && isAllowedRedirectUri(uri)) : []
    if (doc.client_id !== id || redirectUris.length === 0) {
      return null
    }
    const name = typeof doc.client_name === 'string' && doc.client_name.trim() ? doc.client_name.trim().slice(0, 100) : new URL(id).host
    const client = { id, name, redirectUris }
    clientMetadataCache.set(id, { client, expiresAt: Date.now() + CLIENT_METADATA_TTL_MS })
    return client
  }
  catch {
    return null
  }
}

async function findClient(id: string): Promise<Client | null> {
  if (id.startsWith('https://')) {
    return await fetchClientMetadata(id)
  }
  return decodeClientId(id)
}

// ── Codes ──

interface PendingCode {
  clientId: string
  clientName: string
  redirectUri: string
  codeChallenge: string
  expiresAt: number
}

const codes = new Map<string, PendingCode>()

function issueCode(pending: Omit<PendingCode, 'expiresAt'>): string {
  const now = Date.now()
  for (const [code, entry] of codes) {
    if (entry.expiresAt <= now) {
      codes.delete(code)
    }
  }
  const code = randomBytes(32).toString('base64url')
  codes.set(code, { ...pending, expiresAt: now + CODE_TTL_MS })
  return code
}

/** Takes a code, once: a second attempt finds nothing. */
function redeemCode(code: string): PendingCode | null {
  const entry = codes.get(code)
  codes.delete(code)
  return entry && entry.expiresAt > Date.now() ? entry : null
}

function s256(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

// ── The consent page ──

const pageTexts = {
  en: {
    title: (client: string) => `Allow ${client} to manage your library?`,
    detail: 'It will be able to read and change tracks, lyrics and playlists. You can revoke it in Settings at any time.',
    returnsTo: (host: string) => `You will return to ${host}.`,
    key: 'Server key',
    allow: 'Allow',
    deny: 'Cancel',
    wrongKey: 'That key is not right.',
    invalid: 'This sign-in link is not valid. Start again from the app.',
  },
  ja: {
    title: (client: string) => `${client} にライブラリの管理を許可しますか？`,
    detail: '曲、歌詞、プレイリストの閲覧と変更ができるようになります。設定からいつでも取り消せます。',
    returnsTo: (host: string) => `許可すると ${host} に戻ります。`,
    key: 'サーバーキー',
    allow: '許可',
    deny: 'キャンセル',
    wrongKey: 'キーが正しくありません。',
    invalid: 'このリンクは無効です。アプリからやり直してください。',
  },
  zh: {
    title: (client: string) => `允许 ${client} 管理你的曲库？`,
    detail: '它将可以查看和修改歌曲、歌词和歌单。之后可以随时在设置里撤销。',
    returnsTo: (host: string) => `授权后会回到 ${host}。`,
    key: '服务器密钥',
    allow: '允许',
    deny: '取消',
    wrongKey: '密钥不正确。',
    invalid: '这个授权链接无效，请从应用里重新发起。',
  },
}

type PageText = typeof pageTexts.en

function pageText(c: Context): PageText {
  const language = (c.req.header('accept-language') ?? '').toLowerCase()
  const first = language.split(',')[0] ?? ''
  return first.startsWith('zh') ? pageTexts.zh : first.startsWith('ja') ? pageTexts.ja : pageTexts.en
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll('\'', '&#39;')
}

function page(c: Context, body: string, status: 200 | 400 = 200): Response {
  const html = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Audoria</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #161618; color: #e4e4e7; font: 15px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width: min(400px, calc(100vw - 32px)); }
  .brand { display: flex; align-items: center; gap: 8px; margin-bottom: 28px; font-weight: 600; color: #a1a1aa; }
  h1 { margin: 0 0 8px; font-size: 20px; font-weight: 600; color: #fafafa; }
  p { margin: 0 0 8px; color: #a1a1aa; }
  label { display: block; margin: 20px 0 6px; font-size: 13px; color: #a1a1aa; }
  input[type=password] { box-sizing: border-box; width: 100%; padding: 9px 12px; border: 1px solid #3f3f46; border-radius: 8px; background: #1f1f22; color: inherit; font: inherit; }
  input[type=password]:focus { outline: 2px solid #a78bfa; outline-offset: 1px; }
  .actions { display: flex; gap: 8px; margin-top: 24px; }
  button { flex: 1; padding: 9px 12px; border: 1px solid #3f3f46; border-radius: 8px; background: #26262a; color: inherit; font: inherit; cursor: pointer; }
  button.primary { border-color: transparent; background: #fafafa; color: #18181b; font-weight: 600; }
  .error { margin-top: 12px; color: #f87171; }
</style></head>
<body><main><div class="brand">Audoria</div>${body}</main></body></html>`
  // No form-action: the form's answer redirects to the tool's own address,
  // which may be a loopback port or an app scheme that CSP cannot list.
  c.header('Content-Security-Policy', 'default-src \'none\'; style-src \'unsafe-inline\'; frame-ancestors \'none\'')
  c.header('X-Frame-Options', 'DENY')
  c.header('Cache-Control', 'no-store')
  return c.html(html, status)
}

interface AuthorizeRequest {
  client: Client
  redirectUri: string
  state: string | null
  codeChallenge: string
}

const forwardedParams = ['client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'response_type', 'scope', 'resource'] as const

function consentPage(c: Context, request: AuthorizeRequest, params: Record<string, string>, options: { signedIn: boolean, wrongKey: boolean }): Response {
  const text = pageText(c)
  const hidden = forwardedParams
    .filter(name => params[name] !== undefined)
    .map(name => `<input type="hidden" name="${name}" value="${escapeHtml(params[name]!)}">`)
    .join('')
  let host: string
  try {
    const url = new URL(request.redirectUri)
    host = url.host || `${url.protocol}//`
  }
  catch {
    host = request.redirectUri
  }
  const keyField = options.signedIn
    ? ''
    : `<label for="key">${text.key}</label><input id="key" name="key" type="password" autocomplete="current-password" required autofocus>`
  return page(c, `<h1>${escapeHtml(text.title(request.client.name))}</h1>
<p>${text.detail}</p>
<p>${escapeHtml(text.returnsTo(host))}</p>
<form method="post" action="/oauth/authorize">${hidden}${keyField}
${options.wrongKey ? `<p class="error">${text.wrongKey}</p>` : ''}
<div class="actions"><button type="submit" name="decision" value="deny" formnovalidate>${text.deny}</button><button class="primary" type="submit" name="decision" value="allow">${text.allow}</button></div>
</form>`, options.wrongKey ? 400 : 200)
}

function redirectWith(c: Context, redirectUri: string, values: Record<string, string | null>): Response {
  const url = new URL(redirectUri)
  for (const [key, value] of Object.entries(values)) {
    if (value !== null) {
      url.searchParams.set(key, value)
    }
  }
  return c.redirect(url.toString(), 302)
}

/**
 * Checks an authorization request. The client and its redirect URI come first:
 * until both are known good, nothing may be sent back to that address.
 */
async function readAuthorizeRequest(c: Context, params: Record<string, string>): Promise<{ ok: true, request: AuthorizeRequest } | { ok: false, response: Response }> {
  const client = params.client_id ? await findClient(params.client_id) : null
  const redirectUri = params.redirect_uri ?? (client?.redirectUris.length === 1 ? client.redirectUris[0] : undefined)
  if (!client || !redirectUri || !client.redirectUris.includes(redirectUri)) {
    return { ok: false, response: page(c, `<h1>${pageText(c).invalid}</h1>`, 400) }
  }
  const state = params.state ?? null
  const fail = (error: string, description: string) => ({
    ok: false as const,
    response: redirectWith(c, redirectUri, { error, error_description: description, state, iss: publicOrigin(c) }),
  })
  if (params.response_type !== 'code') {
    return fail('unsupported_response_type', 'Only the authorization code flow is supported')
  }
  if (!params.code_challenge || params.code_challenge_method !== 'S256') {
    return fail('invalid_request', 'PKCE with S256 is required')
  }
  return { ok: true, request: { client, redirectUri, state, codeChallenge: params.code_challenge } }
}

function hasSession(c: Context): boolean {
  const token = getCookie(c, 'token')
  return Boolean(token && verifySessionToken(token, config.secretKey!))
}

function oauthError(c: Context, error: string, description: string, status: 400 | 401 = 400): Response {
  c.header('Cache-Control', 'no-store')
  return c.json({ error, error_description: description }, status)
}

// ── Routes ──

/** What the MCP endpoint is, and who signs tools in to it (RFC 9728). */
function protectedResource(c: Context): Response {
  return c.json({
    resource: `${publicOrigin(c)}/mcp`,
    authorization_servers: [publicOrigin(c)],
    bearer_methods_supported: ['header'],
    resource_name: 'Audoria',
  })
}

/** The authorization server's metadata (RFC 8414). */
function authorizationServer(c: Context): Response {
  const origin = publicOrigin(c)
  return c.json({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  })
}

/** OAuth for the MCP endpoint, at the root of the server: discovery, registration, consent and tokens. */
export function createOAuthRoutes(): Hono {
  const app = new Hono()

  app.get('/.well-known/oauth-protected-resource', protectedResource)
  app.get('/.well-known/oauth-protected-resource/mcp', protectedResource)

  app.get('/.well-known/oauth-authorization-server', authorizationServer)
  app.get('/.well-known/openid-configuration', authorizationServer)

  // Dynamic client registration (RFC 7591), for public clients only.
  app.post('/oauth/register', async (c) => {
    const body = await c.req.json().catch(() => null) as { redirect_uris?: unknown, client_name?: unknown, token_endpoint_auth_method?: unknown } | null
    const redirectUris = Array.isArray(body?.redirect_uris) ? body.redirect_uris : []
    if (redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS || !redirectUris.every(uri => typeof uri === 'string' && isAllowedRedirectUri(uri))) {
      return oauthError(c, 'invalid_redirect_uri', 'Give one to ten redirect URIs: https, a loopback http address, or an app scheme')
    }
    const name = typeof body?.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 100) : 'AI tool'
    const clientId = encodeClientId(name, redirectUris as string[])
    c.header('Cache-Control', 'no-store')
    return c.json({
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }, 201)
  })

  app.get('/oauth/authorize', async (c) => {
    const params = c.req.query()
    const read = await readAuthorizeRequest(c, params)
    if (!read.ok) {
      return read.response
    }
    return consentPage(c, read.request, params, { signedIn: hasSession(c), wrongKey: false })
  })

  app.post('/oauth/authorize', async (c) => {
    const form = await c.req.parseBody()
    const params = Object.fromEntries(Object.entries(form).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    const read = await readAuthorizeRequest(c, params)
    if (!read.ok) {
      return read.response
    }
    const { request } = read
    const iss = publicOrigin(c)
    if (params.decision !== 'allow') {
      return redirectWith(c, request.redirectUri, { error: 'access_denied', state: request.state, iss })
    }
    if (!hasSession(c)) {
      if (!secretMatches(params.key ?? '', config.secretKey!)) {
        return consentPage(c, request, params, { signedIn: false, wrongKey: true })
      }
      // Signed in here once, the browser stays signed in to the app as well.
      setSessionCookie(c, createSessionToken(config.secretKey!))
    }
    const code = issueCode({
      clientId: request.client.id,
      clientName: request.client.name,
      redirectUri: request.redirectUri,
      codeChallenge: request.codeChallenge,
    })
    return redirectWith(c, request.redirectUri, { code, state: request.state, iss })
  })

  app.post('/oauth/token', async (c) => {
    const form = await c.req.parseBody()
    const field = (name: string) => typeof form[name] === 'string' ? form[name] : ''
    if (field('grant_type') !== 'authorization_code') {
      return oauthError(c, 'unsupported_grant_type', 'Only authorization_code is supported')
    }
    const pending = redeemCode(field('code'))
    if (!pending) {
      return oauthError(c, 'invalid_grant', 'The code is unknown, used or expired')
    }
    if (field('client_id') && field('client_id') !== pending.clientId) {
      return oauthError(c, 'invalid_grant', 'The code was issued to another client')
    }
    if (field('redirect_uri') && field('redirect_uri') !== pending.redirectUri) {
      return oauthError(c, 'invalid_grant', 'The redirect URI does not match')
    }
    if (!field('code_verifier') || s256(field('code_verifier')) !== pending.codeChallenge) {
      return oauthError(c, 'invalid_grant', 'The code verifier does not match')
    }
    const device = await createDevice(pending.clientName)
    c.header('Cache-Control', 'no-store')
    return c.json({ access_token: device.token, token_type: 'Bearer' })
  })

  return app
}
