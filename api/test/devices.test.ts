import assert from 'node:assert/strict'
// The api package has no vitest dependency; it runs on the built-in runner.
// eslint-disable-next-line test/no-import-node-test
import { afterEach, beforeEach, describe, it } from 'node:test'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { initSqlite } from '../src/db/sqlite.js'

const app = createApp({ frontendDir: null })
const saved = { secretKey: config.secretKey, auth: config.auth }
const secret = 'server-secret-key'

function request(path: string, init: RequestInit & { bearer?: string } = {}) {
  const headers = new Headers(init.headers)
  if (init.bearer) {
    headers.set('Authorization', `Bearer ${init.bearer}`)
  }
  return app.request(`/api/v1${path}`, { ...init, headers })
}

async function signIn(token: string, name = 'Desktop'): Promise<Response> {
  return request('/auth/devices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, name }) })
}

async function deviceToken(): Promise<{ deviceId: string, deviceToken: string }> {
  const response = await signIn(secret)
  assert.equal(response.status, 201)
  return await response.json() as { deviceId: string, deviceToken: string }
}

describe('device tokens', () => {
  beforeEach(() => {
    initSqlite(':memory:')
    config.secretKey = secret
    config.auth = { mode: 'secret', launchToken: null }
  })
  afterEach(() => {
    config.secretKey = saved.secretKey
    config.auth = saved.auth
  })

  it('are given for the server’s secret key only', async () => {
    const wrong = await signIn('not the key')
    assert.equal(wrong.status, 401)
    const { deviceToken: token } = await deviceToken()
    assert.ok(token.length >= 40)
  })

  it('open what needs signing in, which nothing else does', async () => {
    const { deviceToken: token } = await deviceToken()
    const signedOut = await request('/sync/changes')
    assert.equal(signedOut.status, 401)
    const signedIn = await request('/sync/changes', { bearer: token })
    assert.equal(signedIn.status, 200)
    const forged = await request('/sync/changes', { bearer: `${token}x` })
    assert.equal(forged.status, 401)
  })

  it('can be listed and revoked, after which they open nothing, not even what a guest reads', async () => {
    const { deviceId, deviceToken: token } = await deviceToken()
    const other = await deviceToken()

    const listed = await request('/auth/devices', { bearer: other.deviceToken })
    const { devices } = await listed.json() as { devices: Array<{ id: string, name: string }> }
    assert.deepEqual(devices.map(device => device.id).sort(), [deviceId, other.deviceId].sort())

    const revoked = await request(`/auth/devices/${deviceId}`, { method: 'DELETE', bearer: other.deviceToken })
    assert.equal(revoked.status, 204)
    const afterwards = await request('/sync/changes', { bearer: token })
    assert.equal(afterwards.status, 401)
    const guestRead = await request('/music', { bearer: token })
    assert.equal(guestRead.status, 401)
    const asGuest = await request('/music')
    assert.equal(asGuest.status, 200)
    const stillValid = await request('/sync/changes', { bearer: other.deviceToken })
    assert.equal(stillValid.status, 200)
  })
})
