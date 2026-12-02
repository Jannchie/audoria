import type { ReadableStream } from 'node:stream/web'
import type { MusicDlSongInfo } from './musicdl.js'
import { Readable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { config } from './config.js'
import {
  claimNextQueuedMusicImportJob,
  clearTrackCoverMaskRequest,
  getNextTrackAwaitingCoverMask,
  markMusicImportJobFailed,
  markMusicImportJobSucceeded,
  requeueRunningMusicImportJobs,
  updateMusicImportJobProgress,
  updateTrackImportedMetadata,
} from './db/index.js'
import { lyricsColumnsFromSource } from './lyrics/store.js'
import { MusicDlBridgeError, MusicDlUnavailableError, openMusicDlStream } from './musicdl.js'
import { backfillAssetHashes, migrateFlacTracksToMp4, repairTrackFormats, storeTrack, storeTrackCover, storeTrackCoverMask } from './storage.js'
import { logUnloggedEntities } from './sync/entities.js'

const coverFetchTimeoutMs = 15_000
const maxCoverAssetBytes = 20 * 1024 * 1024

function toErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message
  }
  return 'Unknown import error'
}

function toSourceIdentifier(identifier: MusicDlSongInfo['identifier']): string | null {
  if (identifier === null || identifier === undefined) {
    return null
  }
  const value = String(identifier).trim()
  return value || null
}

function readContentLength(response: Response): number | null {
  const raw = response.headers.get('content-length')
  if (!raw) {
    return null
  }
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : null
}

async function readLimitedResponseBody(response: Response): Promise<Uint8Array> {
  const contentLength = readContentLength(response)
  if (contentLength !== null && contentLength > maxCoverAssetBytes) {
    throw new Error(`Cover image exceeds ${maxCoverAssetBytes} bytes`)
  }

  if (!response.body) {
    const body = new Uint8Array(await response.arrayBuffer())
    if (body.byteLength > maxCoverAssetBytes) {
      throw new Error(`Cover image exceeds ${maxCoverAssetBytes} bytes`)
    }
    return body
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let totalBytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (!value) {
        continue
      }
      totalBytes += value.byteLength
      if (totalBytes > maxCoverAssetBytes) {
        await reader.cancel().catch(() => {})
        throw new Error(`Cover image exceeds ${maxCoverAssetBytes} bytes`)
      }
      chunks.push(value)
    }
  }
  finally {
    reader.releaseLock()
  }

  const body = new Uint8Array(totalBytes)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return body
}

async function fetchCoverAsset(coverUrl: string): Promise<{ body: Uint8Array, contentType: string | null } | null> {
  const abortController = new AbortController()
  const timeout = globalThis.setTimeout(() => abortController.abort(), coverFetchTimeoutMs)
  try {
    const response = await fetch(coverUrl, { signal: abortController.signal })
    if (!response.ok) {
      throw new Error(`Failed to fetch cover: ${response.status} ${response.statusText}`)
    }
    const body = await readLimitedResponseBody(response)
    if (body.byteLength === 0) {
      return null
    }
    return {
      body,
      contentType: response.headers.get('content-type'),
    }
  }
  finally {
    globalThis.clearTimeout(timeout)
  }
}

async function processNextJob(): Promise<boolean> {
  const job = await claimNextQueuedMusicImportJob()
  if (!job) {
    return false
  }

  try {
    const songInfo = JSON.parse(job.songInfoJson) as MusicDlSongInfo
    const imported = await openMusicDlStream(songInfo, config.musicdl)
    const totalBytes = imported.contentLength ?? songInfo.file_size_bytes
    let lastProgressAt = 0
    updateMusicImportJobProgress(job.id, {
      progressBytes: 0,
      totalBytes: totalBytes ?? null,
    })

    const track = await storeTrack({
      filename: imported.filename,
      contentType: imported.contentType,
      size: totalBytes,
      body: Readable.fromWeb(imported.body as unknown as ReadableStream),
      onProgress: (progressBytes) => {
        const now = Date.now()
        if (now - lastProgressAt < 200 && (!totalBytes || progressBytes < totalBytes)) {
          return
        }
        lastProgressAt = now
        updateMusicImportJobProgress(job.id, {
          progressBytes,
          totalBytes: totalBytes ?? null,
        })
      },
    })

    let storedCover: Awaited<ReturnType<typeof storeTrackCover>> | null = null
    // A cover embedded in the downloaded file was already stored by storeTrack.
    if (songInfo.cover_url && !track.coverStorageKey) {
      try {
        const cover = await fetchCoverAsset(songInfo.cover_url)
        if (cover) {
          storedCover = await storeTrackCover({
            trackId: track.id,
            body: cover.body,
          })
        }
      }
      catch (error) {
        console.warn(`Failed to fetch cover for ${track.id}: ${toErrorMessage(error)}`)
      }
    }

    // Source metadata wins; tags embedded in the file fill whatever the source left out.
    updateTrackImportedMetadata(track.id, {
      coverStorageBackend: storedCover?.cover.backend ?? track.coverStorageBackend,
      coverStorageKey: storedCover?.cover.key ?? track.coverStorageKey,
      coverContentType: storedCover?.cover.contentType ?? track.coverContentType,
      coverThumbStorageBackend: storedCover?.thumb.backend ?? track.coverThumbStorageBackend,
      coverThumbStorageKey: storedCover?.thumb.key ?? track.coverThumbStorageKey,
      coverThumbContentType: storedCover?.thumb.contentType ?? track.coverThumbContentType,
      coverThumbhash: storedCover?.thumbhash ?? track.coverThumbhash,
      coverSha256: storedCover?.cover.sha256 ?? track.coverSha256,
      coverThumbSha256: storedCover?.thumb.sha256 ?? track.coverThumbSha256,
      coverMaskSha256: storedCover ? null : track.coverMaskSha256,
      coverMaskRequestedAt: storedCover ? Date.now() : track.coverMaskRequestedAt,
      ...lyricsColumnsFromSource(songInfo, track),
      title: songInfo.song_name ?? track.title,
      artists: songInfo.singers ?? track.artists,
      album: songInfo.album ?? track.album,
      source: songInfo.source,
      sourceIdentifier: toSourceIdentifier(songInfo.identifier),
      durationText: track.durationText ?? (track.durationSeconds ? songInfo.duration : null),
      durationSeconds: typeof track.durationSeconds === 'number' && track.durationSeconds > 0
        ? track.durationSeconds
        : (typeof songInfo.duration_s === 'number' && songInfo.duration_s > 0 ? songInfo.duration_s : null),
    })

    markMusicImportJobSucceeded(job.id, track.id, track.size)
  }
  catch (error) {
    const message = error instanceof MusicDlUnavailableError || error instanceof MusicDlBridgeError
      ? error.message
      : toErrorMessage(error)
    markMusicImportJobFailed(job.id, message)
  }

  return true
}

// Covers are stored without their foreground mask; it is generated here so the
// mask model lives only in this process.
async function processNextCoverMask(): Promise<boolean> {
  const track = await getNextTrackAwaitingCoverMask()
  if (!track?.coverMaskRequestedAt) {
    return false
  }

  try {
    await storeTrackCoverMask(track)
  }
  catch (error) {
    // The mask only drives a cover effect. Drop the request instead of retrying
    // forever; `backfill:cover-masks` can fill it in later.
    console.warn(`Failed to generate cover mask for ${track.id}: ${toErrorMessage(error)}`)
  }
  await clearTrackCoverMaskRequest(track.id, track.coverMaskRequestedAt)
  return true
}

// Fixes up tracks stored before uploads were normalized. The type repair runs
// first because the MP4 migration picks its tracks by the repaired type.
async function maintainStoredTracks(): Promise<void> {
  try {
    const repaired = await repairTrackFormats()
    if (repaired > 0) {
      console.warn(`Corrected the format of ${repaired} track(s) from their file headers`)
    }
    const migrated = await migrateFlacTracksToMp4()
    if (migrated > 0) {
      console.warn(`Moved ${migrated} FLAC track(s) into MP4`)
    }
    // After the migration, which gives the tracks it converts new files.
    const hashed = await backfillAssetHashes()
    if (hashed > 0) {
      console.warn(`Hashed the stored files of ${hashed} track(s)`)
    }
    // On a server (a device that syncs logs its library as it first syncs):
    // what predates the change log goes into it, so devices can pull it.
    if (!config.sync) {
      const logged = await logUnloggedEntities()
      if (logged > 0) {
        console.warn(`Logged ${logged} existing item(s) for sync`)
      }
    }
  }
  catch (error) {
    console.warn(`Stored track maintenance failed: ${toErrorMessage(error)}`)
  }
}

export interface StartWorkerOptions {
  /** Stops the loop once the task in hand is done. */
  signal?: AbortSignal
}

/**
 * Works through queued imports and pending cover masks until `signal` aborts,
 * skipping whichever of them the deployment turned off. The database must be
 * initialized first (initRuntimeDb).
 */
export async function startWorker({ signal }: StartWorkerOptions = {}): Promise<void> {
  const { explore, coverMask } = config.features
  if (explore) {
    requeueRunningMusicImportJobs()
  }
  console.warn('Import worker is running')

  // Runs alongside the job loop; a failure here must not stop imports.
  void maintainStoredTracks()

  while (!signal?.aborted) {
    // Imports go first; masks fill the idle time between them. A mask request
    // left while masks are off stays queued and is served once they are on.
    const processed = (explore && await processNextJob()) || (coverMask && await processNextCoverMask())
    if (!processed) {
      await sleep(config.importWorkerPollMs, undefined, { signal }).catch(() => {})
    }
  }
}
