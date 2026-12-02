import type { ChildProcess } from 'node:child_process'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
// The api package has no vitest dependency; it runs on the built-in runner.
// eslint-disable-next-line test/no-import-node-test
import { after, before, describe, it } from 'node:test'
import sharp from 'sharp'
import { config } from '../src/config.js'
import {
  addTrackToPlaylist,
  createPlaylist,
  __db as db,
  deleteTrackRecord,
  getPlaylistTrackIds,
  getTrackById,
  getTrackWaveform,
  listPlaylists,
  updateTrackCover,
  updateTrackEditableMetadata,
  updateTrackWaveform,
} from '../src/db/index.js'
import * as schema from '../src/db/schema.js'
import { initSqlite } from '../src/db/sqlite.js'
import { getStoredTrack, readStoredTrackBuffer, readStoredTrackCoverBuffer, storeTrackCover, storeTrackFile } from '../src/storage.js'
import { syncOnce } from '../src/sync/client.js'
import { cacheTrackAudio, downloadPinnedAudio, downloadSmallAssets, enforceCacheLimit, setCacheLimit, setPin } from '../src/sync/files.js'

// Two devices and a server, for real: the server runs in a child process, and
// this process plays each device in turn by switching to its own database and
// file storage.

const secret = 'end-to-end-secret'
let server: ChildProcess | null = null
const root = mkdtempSync(path.join(tmpdir(), 'audoria-sync-e2e-'))
const savedStorage = config.storage
const savedSync = config.sync

function silentWav(): Buffer {
  const pcm = Buffer.alloc(8000 * 2)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(8000, 24)
  header.writeUInt32LE(16_000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

async function startServer(): Promise<string> {
  const port = 20_000 + Math.floor(Math.random() * 20_000)
  server = spawn(process.execPath, ['--conditions=source', '--import', 'tsx', 'src/index.ts'], {
    cwd: path.resolve(import.meta.dirname, '..'),
    env: {
      ...process.env,
      PORT: String(port),
      AUDORIA_LOAD_DOTENV: 'false',
      AUDORIA_DATA_DIR: path.join(root, 'server'),
      STORAGE_BACKEND: 'fs',
      DB_TYPE: 'sqlite',
      DB_PATH: path.join(root, 'server', 'server.sqlite'),
      STORAGE_FS_ROOT: path.join(root, 'server', 'storage'),
      SECRET_KEY: secret,
      AUTH_MODE: 'secret',
      FEATURE_COVER_MASK: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  await new Promise<void>((resolve, reject) => {
    const onData = (chunk: Buffer) => {
      if (chunk.toString().includes('Server is running')) {
        resolve()
      }
    }
    server!.stdout!.on('data', onData)
    server!.stderr!.on('data', onData)
    server!.once('exit', code => reject(new Error(`server exited with ${code}`)))
  })
  return `http://127.0.0.1:${port}`
}

/** Switches this process to a device: its database and its file storage. */
function useDevice(name: string): void {
  initSqlite(path.join(root, `${name}.sqlite`))
  config.storage = { backend: 'fs', fs: { rootDir: path.join(root, name, 'storage') } }
}

describe('sync between two devices and a server', () => {
  before(async () => {
    const origin = await startServer()
    const response = await fetch(`${origin}/api/v1/auth/devices`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: secret, name: 'test device' }),
    })
    const { deviceToken } = await response.json() as { deviceToken: string }
    config.sync = { origin, token: deviceToken }
  })

  after(() => {
    server?.kill()
    config.storage = savedStorage
    config.sync = savedSync
  })

  let trackId = ''
  let playlistId = ''
  let coverBytes = Buffer.alloc(0)
  const audio = silentWav()

  it('carries a track, its file and a playlist from one device to the other', async () => {
    useDevice('a')
    const filePath = path.join(root, 'tone.wav')
    writeFileSync(filePath, audio)
    const track = await storeTrackFile({ filePath, filename: 'tone.wav', contentType: 'audio/wav' })
    trackId = track.id
    const image = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#3a6' } }).png().toBuffer()
    const cover = await storeTrackCover({ trackId: track.id, body: image })
    await updateTrackCover(track.id, {
      backend: cover.cover.backend,
      key: cover.cover.key,
      contentType: cover.cover.contentType,
      sha256: cover.cover.sha256,
      thumbBackend: cover.thumb.backend,
      thumbKey: cover.thumb.key,
      thumbContentType: cover.thumb.contentType,
      thumbSha256: cover.thumb.sha256,
      thumbhash: cover.thumbhash,
    })
    coverBytes = await readStoredTrackCoverBuffer((await getTrackById(track.id))!)
    const playlist = await createPlaylist({ name: 'Road trip', description: null })
    playlistId = playlist.id
    await addTrackToPlaylist(playlist.id, track.id)
    await syncOnce()

    useDevice('b')
    await syncOnce()
    const pulled = await getTrackById(trackId)
    assert.ok(pulled, 'the track arrived')
    assert.equal(pulled.storageBackend, 'remote', 'its file stays on the server until it is needed')
    const fetched = await readStoredTrackBuffer(pulled)
    assert.ok(fetched.equals(audio), 'and plays from the server byte for byte')
    const ranged = await getStoredTrack(pulled, { start: 0, end: 3 })
    assert.equal(ranged.contentLength, 4)
    const playlists = await listPlaylists()
    assert.deepEqual(playlists.map(p => p.name), ['Road trip'])
    assert.deepEqual(await getPlaylistTrackIds(playlistId), [trackId])
  })

  it('keeps covers, played audio and pinned audio here, and gives back what the cache has no room for', async () => {
    useDevice('b')
    await downloadSmallAssets()
    let track = await getTrackById(trackId)
    assert.equal(track?.coverStorageBackend, 'fs', 'covers are kept')
    const keptCover = await readStoredTrackCoverBuffer(track!)
    assert.ok(keptCover.equals(coverBytes))

    await cacheTrackAudio(trackId)
    track = await getTrackById(trackId)
    assert.equal(track?.storageBackend, 'fs', 'played audio is kept')
    const keptAudio = await readStoredTrackBuffer(track!)
    assert.ok(keptAudio.equals(audio))

    await setCacheLimit(1)
    await enforceCacheLimit()
    track = await getTrackById(trackId)
    assert.equal(track?.storageBackend, 'remote', 'over the limit, it goes back to the server')

    await setPin('playlist', playlistId, true)
    await downloadPinnedAudio()
    await enforceCacheLimit()
    track = await getTrackById(trackId)
    assert.equal(track?.storageBackend, 'fs', 'a pinned playlist’s tracks stay whatever the limit')

    await setPin('playlist', playlistId, false)
    await enforceCacheLimit()
    track = await getTrackById(trackId)
    assert.equal(track?.storageBackend, 'remote')
    await setCacheLimit(10 * 1024 ** 3)
  })

  it('merges edits to different fields made on each device while apart', async () => {
    useDevice('a')
    await updateTrackEditableMetadata(trackId, { title: 'Tone', artists: null, album: null, source: null, lyrics: 'la la', lyricsDoc: null })
    useDevice('b')
    const before = await getTrackById(trackId)
    await updateTrackEditableMetadata(trackId, { ...before!, title: before!.title, album: 'Tests', lyrics: before!.lyrics, lyricsDoc: before!.lyricsDoc })
    // B pushes its album; A then pushes its title and lyrics: each change wins its own fields.
    await syncOnce()
    useDevice('a')
    await syncOnce()
    useDevice('b')
    await syncOnce()
    for (const device of ['a', 'b']) {
      useDevice(device)
      const track = await getTrackById(trackId)
      assert.equal(track?.title, 'Tone', device)
      assert.equal(track?.lyrics, 'la la', device)
      assert.equal(track?.album, 'Tests', device)
    }
  })

  it('hands over a whole library made before it synced, whatever was logged of it', async () => {
    useDevice('c')
    const filePath = path.join(root, 'tone-c.wav')
    writeFileSync(filePath, audio)
    const track = await storeTrackFile({ filePath, filename: 'tone-c.wav', contentType: 'audio/wav' })
    // As in a library older than the change log: the track itself was never
    // logged, only a later edit to one of its fields.
    db.delete(schema.changes).run()
    await updateTrackWaveform(track.id, 'AAAA')
    await syncOnce()

    useDevice('a')
    await syncOnce()
    const arrived = await getTrackById(track.id)
    assert.equal(arrived?.audioSha256, track.audioSha256)
    assert.equal(await getTrackWaveform(track.id), 'AAAA')
  })

  it('removes a track everywhere once one device deletes it', async () => {
    useDevice('b')
    await deleteTrackRecord(trackId)
    await syncOnce()
    useDevice('a')
    await syncOnce()
    assert.equal(await getTrackById(trackId), undefined)
  })
})
