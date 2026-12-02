import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
// The api package has no vitest dependency; it runs on the built-in runner.
// eslint-disable-next-line test/no-import-node-test
import { afterEach, beforeEach, describe, it } from 'node:test'
import { createApp } from '../src/app.js'
import { config } from '../src/config.js'
import { addTrackToPlaylist, createPlaylist, getPlaylistById, getTrackById } from '../src/db/index.js'
import { initSqlite } from '../src/db/sqlite.js'
import { statStoredObject } from '../src/storage.js'
import { playlistTrackId } from '../src/sync/changeLog.js'
import { insertTrackRow } from './fixtures.js'

const app = createApp({ frontendDir: null })
const saved = { secretKey: config.secretKey, auth: config.auth }

function sha256(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex')
}

async function json<T = any>(response: Response): Promise<T> {
  return await response.json() as T
}

function get(path: string, headers: Record<string, string> = {}) {
  return app.request(`/api/v1/sync${path}`, { headers })
}

function push(ops: unknown[]) {
  return app.request('/api/v1/sync/ops', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ops }) })
}

function putBlob(hash: string, body: Uint8Array) {
  return app.request(`/api/v1/sync/blobs/${hash}`, { method: 'PUT', headers: { 'Content-Type': 'audio/mpeg' }, body })
}

function trackFields(audio: Uint8Array, overrides: Record<string, unknown> = {}) {
  return {
    filename: 'song.mp3',
    title: 'Song',
    size: audio.byteLength,
    contentType: 'audio/mpeg',
    createdAt: 1,
    audio: { sha256: sha256(audio) },
    cover: null,
    coverThumb: null,
    coverMask: null,
    vocals: null,
    ...overrides,
  }
}

describe('sync API', () => {
  beforeEach(() => {
    initSqlite(':memory:')
    // Authentication is the subject of its own tests.
    config.secretKey = null
    config.auth = { mode: 'secret', launchToken: null }
  })
  afterEach(() => {
    config.secretKey = saved.secretKey
    config.auth = saved.auth
  })

  it('hands out what changed after a cursor, as each entity is now, page by page', async () => {
    const track = insertTrackRow({ title: 'Before' })
    const playlist = await createPlaylist({ name: 'Mix', description: null })
    await addTrackToPlaylist(playlist.id, track.id)

    // The playlist and its entry (the track was inserted without the log).
    const first = await json(await get('/changes?since=0&limit=1'))
    assert.equal(first.changes.length, 1)
    assert.equal(first.hasMore, true)
    const rest = await json(await get(`/changes?since=${first.cursor}`))
    assert.equal(rest.hasMore, false)
    const all = [...first.changes, ...rest.changes]
    const entry = all.find((change: any) => change.entity === 'playlistTrack')
    assert.equal(entry.id, playlistTrackId(playlist.id, track.id))
    assert.deepEqual(entry.state, { position: 0, createdAt: entry.state.createdAt })
    const pl = all.findLast((change: any) => change.entity === 'playlist')
    assert.equal(pl.state.name, 'Mix')
  })

  it('applies a device’s changes field by field, each operation once', async () => {
    const id = randomUUID()
    let result = await json(await push([{ id: 'op-1', entity: 'playlist', entityId: id, fields: { name: 'From the desktop', description: null, createdAt: 1, updatedAt: 1 } }]))
    assert.deepEqual(result.results, [{ id: 'op-1', status: 'applied' }])

    // Two devices changed different fields; both changes stay.
    result = await json(await push([
      { id: 'op-2', entity: 'playlist', entityId: id, fields: { name: 'Renamed' } },
      { id: 'op-3', entity: 'playlist', entityId: id, fields: { description: 'Notes' } },
      { id: 'op-2', entity: 'playlist', entityId: id, fields: { name: 'Replayed' } },
    ]))
    assert.deepEqual(result.results.map((r: any) => r.status), ['applied', 'applied', 'duplicate'])
    const playlist = await getPlaylistById(id)
    assert.equal(playlist?.name, 'Renamed')
    assert.equal(playlist?.description, 'Notes')
    assert.ok(result.seq > 0)
  })

  it('asks for the files a push names before applying it, and checks what it is sent', async () => {
    const audio = Buffer.from('fake mp3 bytes for a synced track')
    const id = randomUUID()
    const op = { id: 'op-track', entity: 'track', entityId: id, fields: trackFields(audio) }

    let result = await json(await push([op]))
    assert.deepEqual(result.results, [])
    assert.deepEqual(result.missing, [sha256(audio)])

    const wrong = await putBlob(sha256(audio), Buffer.from('other bytes'))
    assert.equal(wrong.status, 422)
    const absent = await get(`/blobs/${sha256(audio)}`)
    assert.equal(absent.status, 404)
    const stored = await putBlob(sha256(audio), audio)
    assert.equal(stored.status, 201)

    result = await json(await push([op]))
    assert.deepEqual(result.results, [{ id: 'op-track', status: 'applied' }])
    const track = await getTrackById(id)
    assert.equal(track?.audioSha256, sha256(audio))
    assert.equal(track?.title, 'Song')

    const ranged = await get(`/blobs/${sha256(audio)}`, { Range: 'bytes=0-3' })
    assert.equal(ranged.status, 206)
    assert.equal(Buffer.from(await ranged.arrayBuffer()).toString(), 'fake')
  })

  it('deletes a track’s file with it, unless another track shares it', async () => {
    const audio = Buffer.from('bytes two tracks share')
    await putBlob(sha256(audio), audio)
    const [a, b] = [randomUUID(), randomUUID()]
    await push([
      { id: 'a', entity: 'track', entityId: a, fields: trackFields(audio) },
      { id: 'b', entity: 'track', entityId: b, fields: trackFields(audio) },
    ])
    const ref = { backend: (await getTrackById(a))!.storageBackend, key: (await getTrackById(a))!.storageKey }

    await push([{ id: 'del-a', entity: 'track', entityId: a, deleted: true }])
    assert.equal(await getTrackById(a), undefined)
    assert.ok(await statStoredObject(ref), 'kept for the track that still uses it')

    await push([{ id: 'del-b', entity: 'track', entityId: b, deleted: true }])
    assert.equal(await statStoredObject(ref), null)
  })

  it('merges a listening session reported by two devices into the most of each', async () => {
    const track = insertTrackRow({ durationSeconds: 200 })
    const session = { trackId: track.id, startedAt: 1000, updatedAt: 2000, endedAt: null, listenedSeconds: 30, durationSeconds: 200, counted: 0, completed: 0, skipped: 0, endReason: null }
    await push([
      { id: 'e1', entity: 'playEvent', entityId: 's', fields: session },
      { id: 'e2', entity: 'playEvent', entityId: 's', fields: { ...session, listenedSeconds: 190, counted: 1, completed: 1, endedAt: 3000, endReason: 'ended' } },
      { id: 'e3', entity: 'playEvent', entityId: 's', fields: { ...session, listenedSeconds: 10 } },
    ])
    const row = await getTrackById(track.id)
    assert.equal(row?.playCount, 1)
    assert.equal(row?.listenedSeconds, 190)
  })
})
