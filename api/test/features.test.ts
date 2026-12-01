import assert from 'node:assert/strict'
import path from 'node:path'
// The api package has no vitest dependency; it runs on the built-in runner.
// eslint-disable-next-line test/no-import-node-test
import { afterEach, before, describe, it } from 'node:test'
import { createApp } from '../src/app.js'
import { appDataDir, config, loadConfig } from '../src/config.js'
import { initSqlite } from '../src/db/sqlite.js'

const fsStorage = { STORAGE_BACKEND: 'fs' }

describe('deployment features', () => {
  before(() => {
    initSqlite(':memory:')
  })

  it('are all on unless turned off', () => {
    assert.deepEqual(loadConfig(fsStorage).features, { explore: true, coverMask: true })
    assert.deepEqual(
      loadConfig({ ...fsStorage, FEATURE_EXPLORE: 'false', FEATURE_COVER_MASK: '0' }).features,
      { explore: false, coverMask: false },
    )
  })

  it('reject a flag that is neither true nor false', () => {
    assert.throws(() => loadConfig({ ...fsStorage, FEATURE_EXPLORE: 'off' }), /FEATURE_EXPLORE/)
  })

  it('are reported to the frontend', async () => {
    const response = await createApp({ frontendDir: null }).request('/api/v1/app/config')
    assert.equal(response.status, 200)
    const body = await response.json() as { features: unknown }
    assert.deepEqual(body.features, config.features)
  })

  describe('without explore', () => {
    const explore = config.features.explore
    afterEach(() => {
      config.features.explore = explore
    })

    it('every musicdl route is not found', async () => {
      const app = createApp({ frontendDir: null })
      config.features.explore = false
      for (const [method, url] of [['GET', '/music/imports/x'], ['POST', '/music/imports'], ['POST', '/music/imports/search'], ['POST', '/music/imports/parse-url']]) {
        const response = await app.request(`/api/v1${url}`, { method })
        assert.equal(response.status, 404, `${method} ${url}`)
      }

      config.features.explore = true
      const response = await app.request('/api/v1/music/imports/parse-url', { method: 'POST' })
      assert.notEqual(response.status, 404)
    })
  })
})

describe('data directory', () => {
  it('holds the database and fs storage unless they are placed elsewhere', () => {
    const defaults = loadConfig(fsStorage)
    assert.equal(defaults.dbPath, path.join(appDataDir, 'audoria.sqlite'))
    assert.equal(defaults.storage.fs?.rootDir, path.join(appDataDir, 'storage'))
  })
})

describe('app without a frontend', () => {
  it('answers a health check at the root', async () => {
    const response = await createApp({ frontendDir: null }).request('/')
    assert.deepEqual(await response.json(), { status: 'ok' })
  })
})
