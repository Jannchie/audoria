import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
// The api package has no vitest dependency; it runs on the built-in runner.
// eslint-disable-next-line test/no-import-node-test
import { after, beforeEach, describe, it } from 'node:test'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { getPlaylistTrackIds, getTrackById, listPlaylists } from '../src/db/index.js'
import { initSqlite } from '../src/db/sqlite.js'
import { revokeDevice } from '../src/sync/devices.js'
import { insertTrackRow } from './fixtures.js'

const saved = { secretKey: config.secretKey, auth: config.auth }
const secret = 'server-secret-key'
// The routes exist only on a server with a key, decided as the app is made.
config.secretKey = secret
config.auth = { mode: 'secret', launchToken: null }
const app = createApp({ frontendDir: null })
after(() => {
  config.secretKey = saved.secretKey
  config.auth = saved.auth
})

const redirectUri = 'http://127.0.0.1:33418/callback'
const verifier = 'a-code-verifier-that-is-long-enough-to-count-0123456789'
const challenge = createHash('sha256').update(verifier).digest('base64url')

async function statusOf(response: Promise<Response>): Promise<number> {
  const { status } = await response
  return status
}

async function jsonOf<T>(response: Promise<Response>): Promise<T> {
  const resolved = await response
  return await resolved.json() as T
}

async function register(body: unknown): Promise<Response> {
  return app.request('/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

async function registerClient(): Promise<string> {
  const response = await register({ redirect_uris: [redirectUri], client_name: 'Test Tool' })
  assert.equal(response.status, 201)
  return (await response.json() as { client_id: string }).client_id
}

function authorizeParams(clientId: string, extra: Record<string, string> = {}): URLSearchParams {
  return new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', ...extra })
}

async function consent(clientId: string, fields: Record<string, string>): Promise<Response> {
  const body = authorizeParams(clientId, fields)
  return app.request('/oauth/authorize', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body })
}

async function exchange(code: string, codeVerifier = verifier): Promise<Response> {
  return app.request('/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: codeVerifier, redirect_uri: redirectUri }),
  })
}

/** Goes through the whole sign-in, as a tool and its person would. */
async function signIn(): Promise<string> {
  const clientId = await registerClient()
  const allowed = await consent(clientId, { decision: 'allow', key: secret })
  const code = new URL(allowed.headers.get('location')!).searchParams.get('code')!
  const token = await exchange(code)
  return (await token.json() as { access_token: string }).access_token
}

let rpcId = 0
async function rpc(token: string, method: string, params: unknown = {}): Promise<{ result?: any, error?: any }> {
  const response = await app.request('/mcp', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  })
  assert.equal(response.status, 200)
  return await response.json() as { result?: any, error?: any }
}

async function callTool(token: string, name: string, args: unknown): Promise<any> {
  const { result } = await rpc(token, 'tools/call', { name, arguments: args })
  assert.ok(!result.isError, result.content?.[0]?.text)
  return JSON.parse(result.content[0].text as string)
}

describe('MCP sign-in', () => {
  beforeEach(() => {
    initSqlite(':memory:')
  })

  it('points a tool without a token to the authorization server', async () => {
    const response = await app.request('/mcp', { method: 'POST' })
    assert.equal(response.status, 401)
    const challengeHeader = response.headers.get('www-authenticate') ?? ''
    const metadataUrl = /resource_metadata="([^"]+)"/.exec(challengeHeader)?.[1]
    assert.equal(metadataUrl, 'http://localhost/.well-known/oauth-protected-resource/mcp')

    const resource = await jsonOf<{ resource: string, authorization_servers: string[] }>(app.request(new URL(metadataUrl!).pathname))
    assert.equal(resource.resource, 'http://localhost/mcp')
    const server = await jsonOf<Record<string, unknown>>(app.request('/.well-known/oauth-authorization-server'))
    assert.equal(server.issuer, resource.authorization_servers[0])
    assert.deepEqual(server.code_challenge_methods_supported, ['S256'])
    assert.equal(server.registration_endpoint, 'http://localhost/oauth/register')
  })

  it('takes the public address from the forwarded headers', async () => {
    const response = await app.request('/.well-known/oauth-protected-resource', { headers: { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'music.example.com' } })
    const body = await response.json() as { resource: string }
    assert.equal(body.resource, 'https://music.example.com/mcp')
  })

  it('registers clients, sending none back to an address it did not register', async () => {
    assert.equal(await statusOf(register({ redirect_uris: ['javascript:alert(1)'] })), 400)
    assert.equal(await statusOf(register({ redirect_uris: ['http://evil.example/cb'] })), 400)
    assert.equal(await statusOf(register({ redirect_uris: ['cursor://anysphere.cursor-retrieval/oauth/callback'] })), 201)

    const clientId = await registerClient()
    const elsewhere = await app.request(`/oauth/authorize?${authorizeParams(clientId, { redirect_uri: 'https://evil.example/cb' })}`)
    assert.equal(elsewhere.status, 400)
    assert.equal(elsewhere.headers.get('location'), null)
    const forged = await app.request(`/oauth/authorize?${authorizeParams(`${clientId.slice(0, -2)}xx`)}`)
    assert.equal(forged.status, 400)
  })

  it('asks for the key, then hands out a token for the code once', async () => {
    const clientId = await registerClient()
    const page = await app.request(`/oauth/authorize?${authorizeParams(clientId)}`)
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /Test Tool/)
    assert.match(html, /type="password"/)

    assert.equal(await statusOf(consent(clientId, { decision: 'allow', key: 'wrong' })), 400)
    const allowed = await consent(clientId, { decision: 'allow', key: secret })
    assert.equal(allowed.status, 302)
    const back = new URL(allowed.headers.get('location')!)
    assert.equal(`${back.origin}${back.pathname}`, redirectUri)
    assert.equal(back.searchParams.get('state'), 'xyz')
    assert.equal(back.searchParams.get('iss'), 'http://localhost')
    // Signing in on this page signs the browser in to the app as well.
    assert.match(allowed.headers.get('set-cookie') ?? '', /token=/)

    const code = back.searchParams.get('code')!
    const token = await exchange(code)
    assert.equal(token.status, 200)
    const body = await token.json() as { access_token: string, token_type: string }
    assert.equal(body.token_type, 'Bearer')
    assert.equal(await statusOf(exchange(code)), 400)
  })

  it('turns away a code without its verifier, and a person who says no', async () => {
    const clientId = await registerClient()
    const allowed = await consent(clientId, { decision: 'allow', key: secret })
    const code = new URL(allowed.headers.get('location')!).searchParams.get('code')!
    const wrong = await exchange(code, 'some-other-verifier-of-sufficient-length-0123456789')
    assert.equal(wrong.status, 400)
    assert.equal((await wrong.json() as { error: string }).error, 'invalid_grant')

    const denied = await consent(clientId, { decision: 'deny' })
    assert.equal(new URL(denied.headers.get('location')!).searchParams.get('error'), 'access_denied')
  })

  it('stops answering a token once its device is revoked', async () => {
    const token = await signIn()
    const listed = await rpc(token, 'tools/list')
    assert.ok(listed.result)
    const devices = await jsonOf<{ devices: Array<{ id: string, name: string }> }>(app.request('/api/v1/auth/devices', { headers: { Authorization: `Bearer ${token}` } }))
    assert.equal(devices.devices[0]?.name, 'Test Tool')
    await revokeDevice(devices.devices[0]!.id)
    const response = await app.request('/mcp', { method: 'POST', headers: { Authorization: `Bearer ${token}` } })
    assert.equal(response.status, 401)
  })
})

describe('MCP tools', () => {
  let token: string
  beforeEach(async () => {
    initSqlite(':memory:')
    token = await signIn()
  })

  it('lists the library tools', async () => {
    const { result } = await rpc(token, 'tools/list')
    const names = (result.tools as Array<{ name: string }>).map(tool => tool.name)
    assert.ok(names.includes('search_tracks'))
    assert.ok(names.includes('update_tracks'))
    assert.ok(!names.some(name => name.includes('delete_track')))
  })

  it('finds tracks, fixes their details and puts them in a playlist', async () => {
    const a = insertTrackRow({ title: 'Lemon', artists: '米津玄師', album: 'Lemon' })
    const b = insertTrackRow({ title: 'JANE DOE', artists: '米津玄師, 宇多田ヒカル', album: 'JANE DOE' })
    insertTrackRow({ title: 'Other', artists: 'Someone' })

    const found = await callTool(token, 'search_tracks', { artist: '米津' })
    assert.equal(found.total, 2)
    const byQuery = await callTool(token, 'search_tracks', { query: 'jane' })
    assert.deepEqual(byQuery.tracks.map((track: { id: string }) => track.id), [b.id])

    const updated = await callTool(token, 'update_tracks', { updates: [{ id: a.id, album: 'STRAY SHEEP' }, { id: 'missing' }] })
    assert.deepEqual(updated, { updated: 1, missing: ['missing'] })
    const after = await getTrackById(a.id)
    assert.equal(after?.album, 'STRAY SHEEP')
    assert.equal(after?.title, 'Lemon')

    const playlist = await callTool(token, 'create_playlist', { name: 'Kenshi', trackIds: [b.id, a.id, b.id] })
    assert.equal(playlist.added, 2)
    assert.deepEqual(await getPlaylistTrackIds(playlist.id), [b.id, a.id])
    const reordered = await rpc(token, 'tools/call', { name: 'reorder_playlist', arguments: { playlistId: playlist.id, trackIds: [a.id] } })
    assert.equal(reordered.result.isError, true)
    await callTool(token, 'reorder_playlist', { playlistId: playlist.id, trackIds: [a.id, b.id] })
    assert.deepEqual(await getPlaylistTrackIds(playlist.id), [a.id, b.id])
    const playlists = await listPlaylists()
    assert.equal(playlists[0]?.name, 'Kenshi')
  })

  it('sets lyrics and reads them back', async () => {
    const track = insertTrackRow({ title: 'Song' })
    await callTool(token, 'set_lyrics', { id: track.id, lyrics: '[00:01.00]first line\n[00:05.00]second line' })
    const read = await callTool(token, 'get_track', { id: track.id })
    assert.equal(read.hasLyrics, true)
    assert.match(read.lyrics, /second line/)
    const withoutLyrics = await callTool(token, 'search_tracks', { hasLyrics: false })
    assert.equal(withoutLyrics.total, 0)
  })

  it('adds a score, says where a bad one goes wrong, and removes it', async () => {
    const track = insertTrackRow({ title: 'Song' })
    const source = String.raw`\track "Guitar"
\staff {score tabs}
\tuning (E4 B3 G3 D3 A2 E2)
:4 0.1 2.1 3.1 0.2
\track "Vocal"
\staff {numbered}
:4 C4 D4 E4 F4`
    const added = await callTool(token, 'set_score', { trackId: track.id, name: 'Band', format: 'alphatex', source })
    const listed = await callTool(token, 'list_scores', { trackId: track.id })
    assert.deepEqual(listed.scores[0].parts, [{ index: 0, name: 'Guitar', tab: true }, { index: 1, name: 'Vocal', tab: false }])
    const read = await callTool(token, 'get_score', { scoreId: added.id })
    assert.equal(read.source, source)

    const bad = await rpc(token, 'tools/call', { name: 'set_score', arguments: { trackId: track.id, scoreId: added.id, source: String.raw`\track "x"
\staff {bogus}
:4 C4` } })
    assert.equal(bad.result.isError, true)
    assert.match(bad.result.content[0].text, /2:\d+ /)

    await callTool(token, 'set_score', { trackId: track.id, scoreId: added.id, source: null })
    const after = await callTool(token, 'get_track', { id: track.id })
    assert.deepEqual(after.scores, [])
  })
})
