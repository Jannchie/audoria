import assert from 'node:assert/strict'
// The api package has no vitest dependency; it runs on the built-in runner.
// eslint-disable-next-line test/no-import-node-test
import { afterEach, before, beforeEach, describe, it } from 'node:test'
import { createApp } from '../src/app.js'
import { config, loadConfig } from '../src/config.js'
import { initSqlite } from '../src/db/sqlite.js'

const token = 'a'.repeat(32)
const desktopEnv = { STORAGE_BACKEND: 'fs', AUTH_MODE: 'desktop', AUDORIA_LAUNCH_TOKEN: token }

describe('desktop auth config', () => {
  it('needs a launch token long enough to be unguessable', () => {
    assert.throws(() => loadConfig({ ...desktopEnv, AUDORIA_LAUNCH_TOKEN: undefined }), /AUDORIA_LAUNCH_TOKEN/)
    assert.throws(() => loadConfig({ ...desktopEnv, AUDORIA_LAUNCH_TOKEN: 'short' }), /AUDORIA_LAUNCH_TOKEN/)
    assert.deepEqual(loadConfig(desktopEnv).auth, { mode: 'desktop', launchToken: token })
  })

  it('ignores a SECRET_KEY, so no session can be signed in to', () => {
    assert.equal(loadConfig({ ...desktopEnv, SECRET_KEY: 'server-secret' }).secretKey, null)
  })

  it('rejects an unknown mode', () => {
    assert.throws(() => loadConfig({ STORAGE_BACKEND: 'fs', AUTH_MODE: 'none' }), /AUTH_MODE/)
  })
})

describe('desktop guard', () => {
  const saved = { auth: config.auth, secretKey: config.secretKey }
  const app = createApp({ frontendDir: null })

  before(() => {
    initSqlite(':memory:')
  })
  beforeEach(() => {
    config.auth = { mode: 'desktop', launchToken: token }
    config.secretKey = null
  })
  afterEach(() => {
    config.auth = saved.auth
    config.secretKey = saved.secretKey
  })

  function request(url: string, headers: Record<string, string> = {}, method = 'GET') {
    return app.request(url, { method, headers })
  }

  async function statusOf(url: string, headers: Record<string, string> = {}, method = 'GET') {
    const response = await request(url, headers, method)
    return response.status
  }

  it('lets the app in with the launch token on a loopback host', async () => {
    for (const host of ['127.0.0.1:41234', 'localhost:41234', '[::1]:41234']) {
      const response = await request(`http://${host}/api/v1/music`, { 'X-Audoria-Launch': token })
      assert.equal(response.status, 200, host)
    }
  })

  it('turns away reads and writes without the right token', async () => {
    const url = 'http://127.0.0.1:41234/api/v1'
    assert.equal(await statusOf(`${url}/music`), 401)
    assert.equal(await statusOf(`${url}/music`, { 'X-Audoria-Launch': `${token}b` }), 401)
    assert.equal(await statusOf(`${url}/music`, { 'X-Audoria-Launch': 'b'.repeat(32) }), 401)
    assert.equal(await statusOf(`${url}/openapi.json`), 401)
    assert.equal(await statusOf(`${url}/playlists`, { 'Content-Type': 'application/json' }, 'POST'), 401)
  })

  it('turns away a request addressed to any other host, token or not', async () => {
    for (const host of ['evil.example:41234', '192.168.1.5:41234', '127.0.0.1.nip.io:41234']) {
      const response = await request(`http://${host}/api/v1/music`, { 'X-Audoria-Launch': token })
      assert.equal(response.status, 403, host)
    }
  })

  it('grants no page CORS access', async () => {
    const response = await request('http://127.0.0.1:41234/api/v1/music', { 'X-Audoria-Launch': token, 'Origin': 'https://evil.example' })
    assert.equal(response.headers.get('access-control-allow-origin'), null)
  })

  it('leaves a server as it was', async () => {
    config.auth = { mode: 'secret', launchToken: null }
    const response = await request('http://audoria.example/api/v1/music', { Origin: 'https://audoria.example' })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('access-control-allow-origin'), 'https://audoria.example')
  })
})
