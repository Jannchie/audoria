import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
// The api package has no vitest dependency; it runs on the built-in runner.
// eslint-disable-next-line test/no-import-node-test
import { before, describe, it } from 'node:test'
import sharp from 'sharp'
import { getTrackById, updateTrackAssetHashes } from '../src/db/index.js'
import { initSqlite } from '../src/db/sqlite.js'
import { backfillAssetHashes, getStoredTrack, readStoredTrackCoverBuffer, storeTrackCover, storeTrackFile, storeTrackVocals } from '../src/storage.js'

function sha256(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex')
}

/** A short 16-bit mono WAV of silence: enough for the store to accept it. */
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

async function readAll(body: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of body) {
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

async function storeSilentTrack() {
  const filePath = path.join(mkdtempSync(path.join(tmpdir(), 'audoria-hash-test-')), 'silence.wav')
  writeFileSync(filePath, silentWav())
  return await storeTrackFile({ filePath, filename: 'silence.wav', contentType: 'audio/wav' })
}

describe('stored file hashes', () => {
  before(() => {
    initSqlite(path.join(mkdtempSync(path.join(tmpdir(), 'audoria-hash-db-')), 'test.sqlite'))
  })

  it('name a track’s audio by the bytes that were stored', async () => {
    const record = await storeSilentTrack()
    const object = await getStoredTrack(record)
    const stored = await readAll(object.body)
    assert.equal(record.audioSha256, sha256(stored))
    const row = await getTrackById(record.id)
    assert.equal(row?.audioSha256, sha256(stored))
  })

  it('name each cover variant and the vocal analysis by its bytes', async () => {
    const record = await storeSilentTrack()
    const image = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#e05' } }).png().toBuffer()
    const cover = await storeTrackCover({ trackId: record.id, body: image })
    const withCover = { ...record, coverStorageBackend: cover.cover.backend, coverStorageKey: cover.cover.key, coverThumbStorageBackend: cover.thumb.backend, coverThumbStorageKey: cover.thumb.key }
    assert.equal(cover.cover.sha256, sha256(await readStoredTrackCoverBuffer(withCover, 'cover')))
    assert.equal(cover.thumb.sha256, sha256(await readStoredTrackCoverBuffer(withCover, 'thumb')))

    const analysis = Buffer.from('vocal analysis bytes')
    const vocals = await storeTrackVocals({ trackId: record.id, body: analysis })
    assert.equal(vocals.sha256, sha256(analysis))
  })

  it('are filled in for tracks stored before files were hashed', async () => {
    const record = await storeSilentTrack()
    const expected = record.audioSha256
    await updateTrackAssetHashes(record.id, { audioSha256: null })
    const cleared = await getTrackById(record.id)
    assert.equal(cleared?.audioSha256, null)

    assert.ok(await backfillAssetHashes() >= 1)
    const filled = await getTrackById(record.id)
    assert.equal(filled?.audioSha256, expected)
    // Nothing is left to hash, so a second run changes nothing.
    assert.equal(await backfillAssetHashes(), 0)
  })
})
