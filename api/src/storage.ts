import type { StorageBackend } from './config.js'
import type { Track, TrackRow } from './db/schema.js'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, mkdtemp, open, rename, rm, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pipeline, Readable, Transform } from 'node:stream'
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'
import { and, eq, or } from 'drizzle-orm'
import sharp from 'sharp'
import { rgbaToThumbHash } from 'thumbhash'
import { AUDIO_SNIFF_BYTES, sniffAudioFormat, withAudioExtension } from './audioFormat.js'
import { config } from './config.js'
import { __db as db, listTracks, listTracksMissingHashes, tracks, updateTrackAssetHashes, updateTrackCoverMask, updateTrackFileFormat, updateTrackStoredFile } from './db/index.js'
import { formatDurationText, probeDurationSecondsFromFile, readEmbeddedMetadata, remuxFlacToMp4 } from './probeAudio.js'
import { recordChange } from './sync/changeLog.js'
import { serverFetch } from './sync/serverClient.js'
import { measureWaveform } from './waveform.js'

interface ByteRange { start: number, end: number }

interface StoredObject {
  body: Readable
  contentType: string | null
  contentLength: number
}

interface ObjectRef {
  backend: StorageBackend
  key: string
}

type StorageBody = Buffer | Readable

type StoredCoverAsset = ObjectRef & {
  contentType: string | null
  sha256: string
}

interface StoredCover {
  cover: StoredCoverAsset
  thumb: StoredCoverAsset
  thumbhash: string
}

type CoverVariant = 'cover' | 'thumb'

const COVER_CONTENT_TYPE = 'image/webp'
const COVER_MASK_KEY_SUFFIX = 'mask-v1'
const COVER_MASK_CONTENT_TYPE = 'image/png'
const COVER_VARIANT_OPTIONS: Record<CoverVariant, { width: number, height: number, quality: number, suffix: string }> = {
  cover: {
    width: 1200,
    height: 1200,
    quality: 82,
    suffix: 'cover',
  },
  thumb: {
    width: 320,
    height: 320,
    quality: 76,
    suffix: 'thumb',
  },
}

interface StorageDriver {
  putObject: (input: {
    key: string
    body: StorageBody
    contentType: string | null
    contentLength?: number | null
  }) => Promise<void>
  getObject: (input: {
    key: string
    range?: ByteRange
  }) => Promise<StoredObject>
  deleteObject: (key: string) => Promise<void>
  /** The object's size, or null when there is no such object. */
  statObject: (key: string) => Promise<{ size: number, contentType: string | null } | null>
}

function getActiveStorageBackend(): StorageBackend {
  return config.storage.backend
}

// A paused or abandoned download keeps its S3 socket out of the pool; once the
// pool fills, every other request (uploads included) queues behind them forever.
const S3_MAX_SOCKETS = 200
const S3_BODY_IDLE_TIMEOUT_MS = 30_000

const configuredS3Client = config.storage.s3
  ? new S3Client({
      endpoint: config.storage.s3.endpoint,
      region: config.storage.s3.region,
      forcePathStyle: config.storage.s3.forcePathStyle,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      requestHandler: {
        httpsAgent: { keepAlive: true, maxSockets: S3_MAX_SOCKETS },
        httpAgent: { keepAlive: true, maxSockets: S3_MAX_SOCKETS },
      },
      credentials: {
        accessKeyId: config.storage.s3.accessKeyId,
        secretAccessKey: config.storage.s3.secretAccessKey,
      },
    })
  : null

function getS3Client(): S3Client {
  if (!configuredS3Client) {
    throw new Error('S3 storage is not configured')
  }
  return configuredS3Client
}

const s3Driver: StorageDriver = {
  async putObject({ key, body, contentType, contentLength }) {
    const s3 = config.storage.s3
    if (!s3) {
      throw new Error('S3 storage is not configured')
    }
    const client = getS3Client()
    const resolvedContentLength = contentLength ?? (Buffer.isBuffer(body) ? body.byteLength : undefined)
    await client.send(
      new PutObjectCommand({
        Bucket: s3.bucket,
        Key: key,
        Body: body,
        ContentType: contentType || undefined,
        ContentLength: resolvedContentLength ?? undefined,
      }),
    )
  },

  async getObject({ key, range }) {
    const s3 = config.storage.s3
    if (!s3) {
      throw new Error('S3 storage is not configured')
    }
    const client = getS3Client()
    const object = await client.send(
      new GetObjectCommand({
        Bucket: s3.bucket,
        Key: key,
        Range: range ? `bytes=${range.start}-${range.end}` : undefined,
      }),
    )
    return {
      body: destroyWhenIdle(toNodeReadable(object.Body), S3_BODY_IDLE_TIMEOUT_MS),
      contentType: object.ContentType ?? null,
      contentLength: Number(object.ContentLength ?? 0),
    }
  },

  async deleteObject(key) {
    const s3 = config.storage.s3
    if (!s3) {
      throw new Error('S3 storage is not configured')
    }
    const client = getS3Client()
    await client.send(
      new DeleteObjectCommand({
        Bucket: s3.bucket,
        Key: key,
      }),
    )
  },

  async statObject(key) {
    const s3 = config.storage.s3
    if (!s3) {
      throw new Error('S3 storage is not configured')
    }
    try {
      const head = await getS3Client().send(new HeadObjectCommand({ Bucket: s3.bucket, Key: key }))
      return { size: Number(head.ContentLength ?? 0), contentType: head.ContentType ?? null }
    }
    catch (error) {
      if (isStorageObjectMissingError(error)) {
        return null
      }
      throw error
    }
  },
}

function normalizeStorageKey(key: string): string {
  const normalized = key.replaceAll('\\', '/').replace(/^\/+/, '').trim()
  if (!normalized) {
    throw new Error('Storage key must not be empty')
  }
  return normalized
}

function resolveFsPath(key: string): string {
  const fsStorage = config.storage.fs
  if (!fsStorage) {
    throw new Error('Filesystem storage is not configured')
  }
  const normalizedKey = normalizeStorageKey(key)
  const resolvedPath = path.resolve(fsStorage.rootDir, normalizedKey)
  const relativePath = path.relative(fsStorage.rootDir, resolvedPath)
  if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    throw new Error(`Invalid storage key: ${key}`)
  }
  return resolvedPath
}

const fsDriver: StorageDriver = {
  async putObject({ key, body }) {
    const targetPath = resolveFsPath(key)
    const directory = path.dirname(targetPath)
    await mkdir(directory, { recursive: true })

    const tempPath = `${targetPath}.${randomUUID()}.tmp`
    try {
      await writeStorageBodyToFile(tempPath, body)
      await rename(tempPath, targetPath)
    }
    catch (error) {
      await unlink(tempPath).catch(() => {})
      throw error
    }
  },

  async getObject({ key, range }) {
    const targetPath = resolveFsPath(key)
    const stats = await stat(targetPath)
    const body = createReadStream(targetPath, range ? { start: range.start, end: range.end } : undefined)
    return {
      body,
      contentType: null,
      contentLength: range ? range.end - range.start + 1 : stats.size,
    }
  },

  async deleteObject(key) {
    const targetPath = resolveFsPath(key)
    await rm(targetPath, { force: true })
  },

  async statObject(key) {
    try {
      const stats = await stat(resolveFsPath(key))
      return { size: stats.size, contentType: null }
    }
    catch (error) {
      if (isStorageObjectMissingError(error)) {
        return null
      }
      throw error
    }
  },
}

/**
 * Files only the server has, on a device that syncs: the key is the file's
 * hash, and reading it fetches it from the server (ranges included, so a
 * track plays while it downloads). Nothing is written or deleted there.
 */
const remoteDriver: StorageDriver = {
  async putObject() {
    throw new Error('A file only the server has cannot be written here')
  },

  async getObject({ key, range }) {
    const response = await serverFetch(`/sync/blobs/${key}`, {
      headers: range ? { Range: `bytes=${range.start}-${range.end}` } : {},
    })
    if (response.status === 404) {
      throw Object.assign(new Error(`The server has no file ${key}`), { code: 'ENOENT' })
    }
    if (!response.ok || !response.body) {
      throw new Error(`The server answered ${response.status} for file ${key}`)
    }
    return {
      body: Readable.fromWeb(response.body as never),
      contentType: response.headers.get('content-type'),
      contentLength: Number(response.headers.get('content-length') ?? 0),
    }
  },

  async deleteObject() {
    // The server keeps its files; this device only stops pointing at one.
  },

  async statObject(key) {
    const response = await serverFetch(`/sync/blobs/${key}`, { method: 'HEAD' })
    if (response.status === 404) {
      return null
    }
    return { size: Number(response.headers.get('content-length') ?? 0), contentType: null }
  },
}

function getStorageDriver(backend: StorageBackend): StorageDriver {
  if (backend === 'fs') {
    return fsDriver
  }
  if (backend === 'remote') {
    return remoteDriver
  }
  return s3Driver
}

function toBufferChunk(rawChunk: unknown): Buffer {
  return Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array)
}

async function writeStorageBodyToFile(
  filePath: string,
  body: StorageBody,
  onProgress?: (transferredBytes: number) => void,
): Promise<number> {
  const handle = await open(filePath, 'w')
  let countedBytes = 0
  try {
    if (Buffer.isBuffer(body)) {
      await handle.writeFile(body)
      countedBytes = body.byteLength
      onProgress?.(countedBytes)
    }
    else {
      for await (const rawChunk of body) {
        const chunk = toBufferChunk(rawChunk)
        await handle.writeFile(chunk)
        countedBytes += chunk.byteLength
        onProgress?.(countedBytes)
      }
    }
    await handle.sync()
    return countedBytes
  }
  finally {
    await handle.close().catch(() => {})
  }
}

/**
 * Destroys an S3 response body that passes no data for `idleMs`, which happens
 * when the client stops reading (a paused player) or disconnects without the
 * cancel reaching us. Destroying it frees the pooled socket.
 */
function destroyWhenIdle(body: Readable, idleMs: number): Readable {
  let timer: NodeJS.Timeout | undefined
  const watched = new Transform({
    transform(chunk, _encoding, callback) {
      timer?.refresh()
      callback(null, chunk)
    },
  })
  timer = setTimeout(() => {
    watched.destroy(new Error(`S3 response body idle for ${idleMs} ms`))
  }, idleMs)
  pipeline(body, watched, () => {
    clearTimeout(timer)
  })
  return watched
}

function toNodeReadable(body: unknown): Readable {
  if (!body) {
    throw new Error('Missing object body')
  }
  if (body instanceof Readable) {
    return body
  }
  if (body instanceof Uint8Array) {
    return Readable.from([Buffer.from(body)])
  }
  if (typeof body === 'object' && body !== null) {
    if (Symbol.asyncIterator in body && typeof body[Symbol.asyncIterator] === 'function') {
      return Readable.from(body as AsyncIterable<Uint8Array>)
    }
    if ('transformToWebStream' in body && typeof body.transformToWebStream === 'function') {
      const webStream = body.transformToWebStream() as globalThis.ReadableStream<Uint8Array>
      return Readable.from((async function* () {
        const reader = webStream.getReader()
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) {
              return
            }
            if (value) {
              yield Buffer.from(value)
            }
          }
        }
        finally {
          reader.releaseLock()
        }
      })())
    }
    if ('transformToByteArray' in body && typeof body.transformToByteArray === 'function') {
      const byteArrayPromise = body.transformToByteArray() as Promise<Uint8Array>
      return Readable.from((async function* () {
        yield Buffer.from(await byteArrayPromise)
      })())
    }
  }
  throw new TypeError('Unsupported storage body type')
}

async function readReadableToBuffer(body: Readable): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const rawChunk of body) {
    chunks.push(toBufferChunk(rawChunk))
  }
  return Buffer.concat(chunks)
}

/** The sha256 of some bytes, as lowercase hex: how synced devices name a file. */
export function sha256OfBuffer(body: Uint8Array): string {
  return createHash('sha256').update(body).digest('hex')
}

async function sha256OfFile(filePath: string): Promise<string> {
  return sha256OfReadable(createReadStream(filePath))
}

async function sha256OfReadable(body: Readable): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of body) {
    hash.update(toBufferChunk(chunk))
  }
  return hash.digest('hex')
}

async function probeAudioDuration(
  filePath: string,
): Promise<{ durationSeconds: number | null, durationText: string | null }> {
  const seconds = await probeDurationSecondsFromFile(filePath)
  if (seconds === null) {
    return { durationSeconds: null, durationText: null }
  }
  return { durationSeconds: seconds, durationText: formatDurationText(seconds) }
}

async function writeTrackBodyToTempFile(
  body: Readable,
  onProgress?: (transferredBytes: number) => void,
): Promise<{ filePath: string, size: number, cleanup: () => Promise<void> }> {
  const directory = await mkdtemp(path.join(tmpdir(), 'audoria-upload-'))
  const filePath = path.join(directory, 'track.bin')
  try {
    const size = await writeStorageBodyToFile(filePath, body, onProgress)
    return {
      filePath,
      size,
      cleanup: async () => {
        await rm(directory, { recursive: true, force: true }).catch(() => {})
      },
    }
  }
  catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

async function readFileHead(filePath: string, length: number): Promise<Uint8Array> {
  const handle = await open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, 0)
    return buffer.subarray(0, bytesRead)
  }
  finally {
    await handle.close()
  }
}

interface PreparedTrackFile {
  filePath: string
  size: number
  filename: string
  contentType: string | null
}

/**
 * Labels an audio file by its actual bytes rather than the name and type it
 * arrived with, and moves FLAC into MP4 so Safari can seek it (see
 * remuxFlacToMp4). Any remuxed copy is written next to the input, so it is
 * cleaned up with the input's temp directory.
 */
async function prepareTrackFile(filePath: string, filename: string, contentType: string | null): Promise<PreparedTrackFile> {
  const format = sniffAudioFormat(await readFileHead(filePath, AUDIO_SNIFF_BYTES))
  if (format?.contentType === 'audio/flac') {
    const remuxedPath = `${filePath}.m4a`
    if (await remuxFlacToMp4(filePath, remuxedPath)) {
      const remuxed = await stat(remuxedPath)
      return {
        filePath: remuxedPath,
        size: remuxed.size,
        filename: withAudioExtension(filename, '.m4a'),
        contentType: 'audio/mp4',
      }
    }
  }
  const original = await stat(filePath)
  return {
    filePath,
    size: original.size,
    filename: format ? withAudioExtension(filename, format.ext) : filename,
    contentType: format?.contentType ?? contentType,
  }
}

/** The columns that say where a track's audio is stored. */
type TrackFileLocation = Pick<Track, 'storageBackend' | 'storageKey'>

function getTrackObjectRef(record: TrackFileLocation): ObjectRef {
  return {
    backend: record.storageBackend as StorageBackend,
    key: record.storageKey,
  }
}

function getTrackCoverMaskKey(trackId: string): string {
  return `covers/${trackId}/${COVER_MASK_KEY_SUFFIX}.png`
}

function getCoverObjectRef(record: Track, variant: CoverVariant = 'cover'): ObjectRef | null {
  if (variant === 'thumb' && record.coverThumbStorageBackend && record.coverThumbStorageKey) {
    return {
      backend: record.coverThumbStorageBackend as StorageBackend,
      key: record.coverThumbStorageKey,
    }
  }
  if (!record.coverStorageBackend || !record.coverStorageKey) {
    return null
  }
  return {
    backend: record.coverStorageBackend as StorageBackend,
    key: record.coverStorageKey,
  }
}

function getCoverMaskObjectRef(record: Track): ObjectRef | null {
  if (!record.coverStorageBackend || !record.coverStorageKey) {
    return null
  }
  // A cover only the server has: its mask is fetched from there by hash too.
  if (record.coverStorageBackend === 'remote') {
    return record.coverMaskSha256 ? { backend: 'remote', key: record.coverMaskSha256 } : null
  }
  return {
    backend: record.coverStorageBackend as StorageBackend,
    key: getTrackCoverMaskKey(record.id),
  }
}

function getTrackVocalsKey(trackId: string): string {
  return `vocals/${trackId}/analysis.bin`
}

function getVocalsObjectRef(record: Track): ObjectRef | null {
  if (!record.vocalsStorageBackend || !record.vocalsStorageKey) {
    return null
  }
  return {
    backend: record.vocalsStorageBackend as StorageBackend,
    key: record.vocalsStorageKey,
  }
}

async function createCoverVariant(body: Uint8Array, variant: CoverVariant): Promise<Buffer> {
  const { width, height, quality } = COVER_VARIANT_OPTIONS[variant]
  return await sharp(body)
    .rotate()
    .resize({
      width,
      height,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality })
    .toBuffer()
}

export async function createCoverThumbhash(body: Uint8Array): Promise<string> {
  const { data, info } = await sharp(body)
    .rotate()
    .resize({
      width: 100,
      height: 100,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })

  const hash = rgbaToThumbHash(info.width, info.height, data)
  return Buffer.from(hash).toString('base64')
}

export async function storeTrack({
  filename,
  contentType,
  body,
  onProgress,
}: {
  filename: string
  contentType: string | null
  size?: number | null
  body: Readable
  onProgress?: (transferredBytes: number) => void
}): Promise<TrackRow> {
  const tempFile = await writeTrackBodyToTempFile(body, onProgress)
  try {
    const record = await storeTrackFile({ filePath: tempFile.filePath, filename, contentType })
    onProgress?.(tempFile.size)
    return record
  }
  finally {
    await tempFile.cleanup()
  }
}

/**
 * Stores an audio file that is already on local disk. A FLAC remux is written
 * next to it, so the caller owns the file's directory and removes it afterwards.
 */
export async function storeTrackFile({
  filePath,
  filename,
  contentType,
}: {
  filePath: string
  filename: string
  contentType: string | null
}): Promise<TrackRow> {
  const id = randomUUID()
  const createdAt = Date.now()

  const prepared = await prepareTrackFile(filePath, filename || 'audio', contentType)
  const storageKey = `music/${id}-${prepared.filename}`
  const storageBackend = getActiveStorageBackend()
  const driver = getStorageDriver(storageBackend)

  // Reading the file and uploading it do not wait for each other; the record
  // is written once both are done. Both are seen to their end even when one
  // fails, because the caller removes the file as soon as this returns.
  const [reading, uploading] = await Promise.allSettled([
    Promise.all([
      probeAudioDuration(filePath),
      readEmbeddedMetadata(filePath),
      measureWaveform(filePath),
      sha256OfFile(prepared.filePath),
    ]),
    driver.putObject({
      key: storageKey,
      body: createReadStream(prepared.filePath),
      contentType: prepared.contentType,
      contentLength: prepared.size,
    }),
  ])
  if (uploading.status === 'rejected') {
    throw uploading.reason
  }
  if (reading.status === 'rejected') {
    // No record will point at the object that was just uploaded.
    await driver.deleteObject(storageKey).catch(() => {})
    throw reading.reason
  }
  const [{ durationSeconds, durationText }, embedded, waveform, audioSha256] = reading.value

  let embeddedCover: StoredCover | null = null
  if (embedded.cover) {
    try {
      embeddedCover = await storeTrackCover({ trackId: id, body: embedded.cover })
    }
    catch (error) {
      console.warn(`Failed to store embedded cover for ${id}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const record: TrackRow = {
    id,
    filename: prepared.filename,
    storageBackend,
    storageKey,
    coverStorageBackend: embeddedCover?.cover.backend ?? null,
    coverStorageKey: embeddedCover?.cover.key ?? null,
    coverContentType: embeddedCover?.cover.contentType ?? null,
    coverThumbStorageBackend: embeddedCover?.thumb.backend ?? null,
    coverThumbStorageKey: embeddedCover?.thumb.key ?? null,
    coverThumbContentType: embeddedCover?.thumb.contentType ?? null,
    coverThumbhash: embeddedCover?.thumbhash ?? null,
    coverMaskRequestedAt: embeddedCover ? createdAt : null,
    title: embedded.title,
    artists: embedded.artists,
    album: embedded.album,
    source: null,
    sourceIdentifier: null,
    durationText,
    durationSeconds,
    size: prepared.size,
    contentType: prepared.contentType,
    lyrics: embedded.lyrics,
    lyricsDoc: null,
    vocalsStorageBackend: null,
    vocalsStorageKey: null,
    vocalsUpdatedAt: null,
    waveform,
    sortOrder: null,
    playCount: 0,
    skipCount: 0,
    listenedSeconds: 0,
    lastPlayedAt: null,
    createdAt,
    audioSha256,
    coverSha256: embeddedCover?.cover.sha256 ?? null,
    coverThumbSha256: embeddedCover?.thumb.sha256 ?? null,
    coverMaskSha256: null,
    vocalsSha256: null,
  }

  db.insert(tracks).values(record).run()
  await recordChange('track', id)
  return record
}

export async function storeTrackCover({
  trackId,
  body,
}: {
  trackId: string
  body: Uint8Array
}): Promise<StoredCover> {
  const storageBackend = getActiveStorageBackend()
  const driver = getStorageDriver(storageBackend)
  const [
    coverBody,
    thumbBody,
    thumbhash,
  ] = await Promise.all([
    createCoverVariant(body, 'cover'),
    createCoverVariant(body, 'thumb'),
    createCoverThumbhash(body),
  ])
  // The foreground mask is left to the import worker (see coverMaskRequestedAt),
  // so this process never loads the mask model.
  const coverKey = `covers/${trackId}/${COVER_VARIANT_OPTIONS.cover.suffix}.webp`
  const thumbKey = `covers/${trackId}/${COVER_VARIANT_OPTIONS.thumb.suffix}.webp`

  await Promise.all([
    driver.putObject({
      key: coverKey,
      body: coverBody,
      contentType: COVER_CONTENT_TYPE,
    }),
    driver.putObject({
      key: thumbKey,
      body: thumbBody,
      contentType: COVER_CONTENT_TYPE,
    }),
  ])

  return {
    cover: {
      backend: storageBackend,
      key: coverKey,
      contentType: COVER_CONTENT_TYPE,
      sha256: sha256OfBuffer(coverBody),
    },
    thumb: {
      backend: storageBackend,
      key: thumbKey,
      contentType: COVER_CONTENT_TYPE,
      sha256: sha256OfBuffer(thumbBody),
    },
    thumbhash,
  }
}

export async function getStoredTrackCover(record: Track, variant: CoverVariant = 'cover'): Promise<StoredObject> {
  const ref = getCoverObjectRef(record, variant)
  if (!ref) {
    throw new Error('Track cover is not stored')
  }
  return getStorageDriver(ref.backend).getObject({ key: ref.key })
}

export async function getStoredTrackCoverMask(record: Track): Promise<StoredObject> {
  const ref = getCoverMaskObjectRef(record)
  if (!ref) {
    throw new Error('Track cover mask is not stored')
  }
  return getStorageDriver(ref.backend).getObject({ key: ref.key })
}

export async function readStoredTrackCoverBuffer(record: Track, variant: CoverVariant = 'cover'): Promise<Buffer> {
  const object = await getStoredTrackCover(record, variant)
  return readReadableToBuffer(object.body)
}

export async function readStoredTrackCoverMaskBuffer(record: Track): Promise<Buffer> {
  const object = await getStoredTrackCoverMask(record)
  return readReadableToBuffer(object.body)
}

export async function storeTrackCoverMask(record: Track): Promise<void> {
  const ref = getCoverMaskObjectRef(record)
  if (!ref) {
    throw new Error('Track cover is not stored')
  }
  // Loaded on demand so only the process that generates masks pulls in
  // onnxruntime and the model.
  const { generateCoverMaskPng } = await import('./coverMask.js')
  const coverObject = await getStoredTrackCover(record)
  const coverBody = await readReadableToBuffer(coverObject.body)
  const maskBody = await generateCoverMaskPng(
    coverBody,
    coverObject.contentType ?? record.coverContentType ?? COVER_CONTENT_TYPE,
  )
  await getStorageDriver(ref.backend).putObject({
    key: ref.key,
    body: maskBody,
    contentType: COVER_MASK_CONTENT_TYPE,
  })
  await updateTrackCoverMask(record.id, sha256OfBuffer(maskBody))
}

async function deleteObjectIfPresent(ref: ObjectRef): Promise<void> {
  try {
    await getStorageDriver(ref.backend).deleteObject(ref.key)
  }
  catch (error) {
    if (!isStorageObjectMissingError(error)) {
      throw error
    }
  }
}

export async function deleteStoredTrack(record: Track): Promise<void> {
  await deleteUnreferencedObjects(trackObjectRefs(record), { exceptTrackId: record.id })
}

type TrackObjectRole = 'audio' | 'cover' | 'coverThumb' | 'coverMask' | 'vocals'

/** Every stored object a track points at, with what it is to the track. */
export function trackObjectRefs(record: Track): Array<ObjectRef & { role: TrackObjectRole }> {
  const refs: Array<ObjectRef & { role: TrackObjectRole }> = []
  const add = (role: TrackObjectRole, ref: ObjectRef | null) => {
    if (ref && ref.key) {
      refs.push({ ...ref, role })
    }
  }
  add('audio', getTrackObjectRef(record))
  add('cover', getCoverObjectRef(record, 'cover'))
  if (record.coverThumbStorageBackend && record.coverThumbStorageKey) {
    add('coverThumb', getCoverObjectRef(record, 'thumb'))
  }
  add('coverMask', getCoverMaskObjectRef(record))
  add('vocals', getVocalsObjectRef(record))
  return refs
}

async function isObjectReferenced(ref: ObjectRef & { role: TrackObjectRole }, exceptTrackId?: string): Promise<boolean> {
  if (ref.role === 'coverMask') {
    // A mask's key names its track (see getTrackCoverMaskKey): it is in use
    // while that track is.
    const trackId = /^covers\/([^/]+)\//.exec(ref.key)?.[1]
    if (!trackId || trackId === exceptTrackId) {
      return false
    }
    const owner = await db.select({ id: tracks.id }).from(tracks).where(eq(tracks.id, trackId)).get()
    return owner !== undefined
  }
  const t = tracks
  const users = await db.select({ id: t.id }).from(t).where(or(
    and(eq(t.storageBackend, ref.backend), eq(t.storageKey, ref.key)),
    and(eq(t.coverStorageBackend, ref.backend), eq(t.coverStorageKey, ref.key)),
    and(eq(t.coverThumbStorageBackend, ref.backend), eq(t.coverThumbStorageKey, ref.key)),
    and(eq(t.vocalsStorageBackend, ref.backend), eq(t.vocalsStorageKey, ref.key)),
  )).all() as Array<{ id: string }>
  return users.some(user => user.id !== exceptTrackId)
}

/**
 * Deletes the stored objects that no track points at any more. Files a device
 * uploads are stored once under their hash and may be shared by tracks, so a
 * track going (or changing a file) only removes what nothing else uses.
 */
export async function deleteUnreferencedObjects(
  refs: Array<ObjectRef & { role: TrackObjectRole }>,
  options: { exceptTrackId?: string } = {},
): Promise<void> {
  const seen = new Set<string>()
  for (const ref of refs) {
    const id = `${ref.backend}:${ref.key}`
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    if (!(await isObjectReferenced(ref, options.exceptTrackId))) {
      await deleteObjectIfPresent(ref)
    }
  }
}

/**
 * Deletes a track's cover, thumbnail and mask before the track stops pointing
 * at them. The cover and thumbnail stay if another track shares them (files
 * pushed by a device are stored once by hash); the mask is the track's own.
 */
export async function deleteTrackCover(record: Track): Promise<void> {
  await deleteTrackCoverExcept(record, [], { exceptTrackId: record.id })
}

/** As deleteTrackCover, keeping `keepRefs` (the cover just stored in their place). */
export async function deleteTrackCoverExcept(record: Track, keepRefs: ObjectRef[], options: { exceptTrackId?: string } = {}): Promise<void> {
  const keepKeys = new Set(keepRefs.map(ref => `${ref.backend}:${ref.key}`))
  const refs = trackObjectRefs(record)
    .filter(ref => ref.role === 'cover' || ref.role === 'coverThumb' || ref.role === 'coverMask')
    .filter(ref => !keepKeys.has(`${ref.backend}:${ref.key}`))
  const mask = refs.filter(ref => ref.role === 'coverMask')
  await Promise.all(mask.map(deleteObjectIfPresent))
  await deleteUnreferencedObjects(refs.filter(ref => ref.role !== 'coverMask'), options)
}

/**
 * Stores a track's vocal analysis. The bytes are produced and read by the client only,
 * so they are kept as given.
 */
export async function storeTrackVocals({
  trackId,
  body,
}: {
  trackId: string
  body: Buffer
}): Promise<{ backend: StorageBackend, key: string, sha256: string }> {
  const backend = getActiveStorageBackend()
  const key = getTrackVocalsKey(trackId)
  await getStorageDriver(backend).putObject({
    key,
    body,
    contentType: 'application/octet-stream',
    contentLength: body.byteLength,
  })
  return { backend, key, sha256: sha256OfBuffer(body) }
}

export async function readStoredTrackVocalsBuffer(record: Track): Promise<Buffer> {
  const ref = getVocalsObjectRef(record)
  if (!ref) {
    throw new Error('Track vocals are not stored')
  }
  const object = await getStorageDriver(ref.backend).getObject({ key: ref.key })
  return readReadableToBuffer(object.body)
}

/**
 * Deletes the stored vocal analysis unless it sits at `keep`, which is where a
 * replacement was just written.
 */
export async function deleteTrackVocals(record: Track, keep?: { backend: StorageBackend, key: string }): Promise<void> {
  const ref = getVocalsObjectRef(record)
  if (!ref || (keep && keep.backend === ref.backend && keep.key === ref.key)) {
    return
  }
  // Pushed by a device, it may be one file another track shares.
  await deleteUnreferencedObjects([{ ...ref, role: 'vocals' }])
}

/**
 * Re-derives each stored track's content type and extension from its leading
 * bytes, fixing records imported before uploads were sniffed. Returns how many
 * records changed. Only reads a few bytes per track, so it is cheap to rerun.
 */
export async function repairTrackFormats(): Promise<number> {
  let repaired = 0
  for (const record of await listTracks()) {
    try {
      const object = await getStoredTrack(record, { start: 0, end: Math.min(record.size, AUDIO_SNIFF_BYTES) - 1 })
      const format = sniffAudioFormat(await readReadableToBuffer(object.body))
      if (!format) {
        continue
      }
      const filename = withAudioExtension(record.filename, format.ext)
      if (format.contentType === record.contentType && filename === record.filename) {
        continue
      }
      await updateTrackFileFormat(record.id, { filename, contentType: format.contentType })
      repaired += 1
    }
    catch (error) {
      console.warn(`Failed to check format of ${record.id}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return repaired
}

/**
 * Moves every stored FLAC track into MP4 (see prepareTrackFile). The new
 * object is written and the record repointed before the old object is
 * deleted, so a failure midway leaves the track playable. Returns how many
 * tracks were converted; tracks already in MP4 are skipped, so reruns are cheap.
 */
export async function migrateFlacTracksToMp4(): Promise<number> {
  let migrated = 0
  for (const record of await listTracks()) {
    if (record.contentType !== 'audio/flac') {
      continue
    }
    try {
      const object = await getStoredTrack(record)
      const tempFile = await writeTrackBodyToTempFile(object.body)
      try {
        const prepared = await prepareTrackFile(tempFile.filePath, record.filename, record.contentType)
        if (prepared.contentType !== 'audio/mp4') {
          continue
        }
        const storageBackend = getActiveStorageBackend()
        const storageKey = `music/${record.id}-${prepared.filename}`
        await getStorageDriver(storageBackend).putObject({
          key: storageKey,
          body: createReadStream(prepared.filePath),
          contentType: prepared.contentType,
          contentLength: prepared.size,
        })
        await updateTrackStoredFile(record.id, {
          storageBackend,
          storageKey,
          filename: prepared.filename,
          contentType: prepared.contentType,
          size: prepared.size,
          audioSha256: await sha256OfFile(prepared.filePath),
        })
        // The original goes unless another track shares it (as a file pushed
        // by a device may be).
        await deleteUnreferencedObjects([{ ...getTrackObjectRef(record), role: 'audio' }]).catch((error: unknown) => {
          console.warn(`Converted ${record.id} but could not delete its FLAC original: ${error instanceof Error ? error.message : String(error)}`)
        })
        migrated += 1
      }
      finally {
        await tempFile.cleanup()
      }
    }
    catch (error) {
      console.warn(`Failed to convert ${record.id} to MP4: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return migrated
}

/** The sha256 of a stored object, null when there is no such object. */
async function hashObject(ref: ObjectRef | null): Promise<string | null> {
  if (!ref) {
    return null
  }
  try {
    const object = await getStorageDriver(ref.backend).getObject({ key: ref.key })
    return await sha256OfReadable(object.body)
  }
  catch (error) {
    if (isStorageObjectMissingError(error)) {
      return null
    }
    throw error
  }
}

/**
 * Hashes the stored files of tracks stored before files were hashed, one track
 * at a time. A track's audio is read in full, so the first run over a large
 * library on S3 downloads it once; later runs only look at what is missing.
 * A cover mask that was never generated stays null. Returns how many tracks
 * gained a hash.
 */
export async function backfillAssetHashes(): Promise<number> {
  let hashed = 0
  for (const record of await listTracksMissingHashes()) {
    const hashes: Parameters<typeof updateTrackAssetHashes>[1] = {}
    try {
      if (!record.audioSha256) {
        hashes.audioSha256 = await hashObject(getTrackObjectRef(record))
      }
      if (!record.coverSha256 && record.coverStorageKey) {
        hashes.coverSha256 = await hashObject(getCoverObjectRef(record, 'cover'))
      }
      if (!record.coverThumbSha256 && record.coverThumbStorageKey) {
        hashes.coverThumbSha256 = await hashObject(getCoverObjectRef(record, 'thumb'))
      }
      if (!record.coverMaskSha256 && record.coverStorageKey && !record.coverMaskRequestedAt) {
        hashes.coverMaskSha256 = await hashObject(getCoverMaskObjectRef(record))
      }
      if (!record.vocalsSha256 && record.vocalsStorageKey) {
        hashes.vocalsSha256 = await hashObject(getVocalsObjectRef(record))
      }
    }
    catch (error) {
      console.warn(`Failed to hash the files of ${record.id}: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    const found = Object.fromEntries(Object.entries(hashes).filter(([, value]) => value)) as typeof hashes
    if (Object.keys(found).length > 0) {
      await updateTrackAssetHashes(record.id, found)
      hashed += 1
    }
  }
  return hashed
}

/**
 * Measures the waveform of a track that is already stored, for tracks stored
 * before waveforms were kept. ffmpeg needs a seekable file (an MP4 may keep
 * its index at the end), so the object is copied to disk first.
 */
export async function measureStoredTrackWaveform(record: TrackFileLocation): Promise<string | null> {
  const object = await getStoredTrack(record)
  const tempFile = await writeTrackBodyToTempFile(object.body)
  try {
    return await measureWaveform(tempFile.filePath)
  }
  finally {
    await tempFile.cleanup()
  }
}

export async function readStoredTrackBuffer(record: Track): Promise<Buffer> {
  const object = await getStoredTrack(record)
  return readReadableToBuffer(object.body)
}

export async function getStoredTrack(record: TrackFileLocation, range?: ByteRange): Promise<StoredObject> {
  const ref = getTrackObjectRef(record)
  return getStorageDriver(ref.backend).getObject({
    key: ref.key,
    range,
  })
}

// ── Files by hash, as devices that sync exchange them ──

const SHA256_PATTERN = /^[0-9a-f]{64}$/

export function isSha256(value: string): boolean {
  return SHA256_PATTERN.test(value)
}

/** The largest file a device uploads, or keeps from its server. */
export const MAX_BLOB_BYTES = 2 * 1024 * 1024 * 1024

/** Where a file a device uploads is stored: once per hash, whatever tracks use it. */
export function blobKey(sha256: string): string {
  return `blobs/${sha256.slice(0, 2)}/${sha256}`
}

/** An uploaded file whose bytes did not hash to the name it was sent under. */
export class BlobHashMismatchError extends Error {}

/** An upload larger than a file can be. */
export class BlobTooLargeError extends Error {}

/**
 * Stores an uploaded file under its hash, after checking that the bytes hash
 * to it: a device names files by hash, so a wrong one would hand other devices
 * the wrong bytes. Returns where it was stored.
 */
export async function storeBlob(sha256: string, body: Readable, maxBytes: number, contentType: string | null): Promise<ObjectRef & { size: number }> {
  const hash = createHash('sha256')
  let size = 0
  const counted = new Transform({
    transform(chunk, _encoding, callback) {
      const buffer = toBufferChunk(chunk)
      size += buffer.byteLength
      if (size > maxBytes) {
        callback(new BlobTooLargeError(`Upload exceeds ${maxBytes} bytes`))
        return
      }
      hash.update(buffer)
      callback(null, buffer)
    },
  })
  const tempFile = await writeTrackBodyToTempFile(body.pipe(counted))
  try {
    if (hash.digest('hex') !== sha256) {
      throw new BlobHashMismatchError('The uploaded bytes do not hash to the name they were sent under')
    }
    const ref = { backend: getActiveStorageBackend(), key: blobKey(sha256) }
    await getStorageDriver(ref.backend).putObject({
      key: ref.key,
      body: createReadStream(tempFile.filePath),
      contentType,
      contentLength: tempFile.size,
    })
    return { ...ref, size: tempFile.size }
  }
  finally {
    await tempFile.cleanup()
  }
}

/**
 * Fetches a file only the server has and keeps it here under its hash,
 * checking the bytes on the way (see storeBlob). Returns where it is now.
 */
export async function keepServerFile(sha256: string, contentType: string | null): Promise<ObjectRef & { size: number }> {
  const object = await remoteDriver.getObject({ key: sha256 })
  return await storeBlob(sha256, object.body, MAX_BLOB_BYTES, contentType)
}

/**
 * Keeps a track's cover mask from the server, where masks are found: next to
 * the track's cover, under the track's own key (getTrackCoverMaskKey).
 */
export async function keepServerMask(trackId: string, sha256: string): Promise<void> {
  const object = await remoteDriver.getObject({ key: sha256 })
  const body = await readReadableToBuffer(object.body)
  if (sha256OfBuffer(body) !== sha256) {
    throw new BlobHashMismatchError(`The server's mask ${sha256} did not match its hash`)
  }
  await getStorageDriver(getActiveStorageBackend()).putObject({ key: getTrackCoverMaskKey(trackId), body, contentType: COVER_MASK_CONTENT_TYPE })
}

/** The size of a stored object, or null when there is none. */
export async function statStoredObject(ref: { backend: string, key: string }): Promise<{ size: number, contentType: string | null } | null> {
  return getStorageDriver(ref.backend as StorageBackend).statObject(ref.key)
}

export async function getStoredObject(ref: { backend: string, key: string }, range?: ByteRange): Promise<StoredObject> {
  return getStorageDriver(ref.backend as StorageBackend).getObject({ key: ref.key, range })
}

export function isStorageObjectMissingError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const candidate = error as {
    code?: string
    name?: string
    $metadata?: { httpStatusCode?: number }
  }
  return candidate.code === 'ENOENT'
    || candidate.code === 'NoSuchKey'
    || candidate.name === 'NoSuchKey'
    || candidate.name === 'NotFound'
    || candidate.$metadata?.httpStatusCode === 404
}
