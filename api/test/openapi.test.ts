import assert from 'node:assert/strict'
// The api package has no vitest dependency; it runs on the built-in runner.
// eslint-disable-next-line test/no-import-node-test
import { describe, it } from 'node:test'
import { OpenAPIHono } from '@hono/zod-openapi'
import { api } from '../src/routes.js'

describe('OpenAPI document', () => {
  it('is served by the api itself, as OpenAPI 3.1 JSON', async () => {
    const response = await api.request('/openapi.json')
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /^application\/json/)

    const document = await response.json() as { openapi: string, paths: Record<string, unknown> }
    assert.equal(document.openapi, '3.1.0')
    assert.ok(document.paths['/music/{id}/waveform'])
  })

  it('comes with a reference page that finds it wherever the api is mounted', async () => {
    const app = new OpenAPIHono()
    app.route('/somewhere/else', api)

    const page = await app.request('/somewhere/else/docs')
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-type') ?? '', /^text\/html/)
    const [, url] = /"url":\s*"([^"]*)"/.exec(await page.text()) ?? []
    assert.equal(url, 'openapi.json')

    // The page's own address is what a browser resolves that against.
    const { pathname } = new URL(url, 'http://localhost/somewhere/else/docs')
    const document = await app.request(pathname)
    assert.equal(document.status, 200)
  })
})
