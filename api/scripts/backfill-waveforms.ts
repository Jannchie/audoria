import { argv } from 'node:process'
import { isNull } from 'drizzle-orm'
import { __db as db, tracks, updateTrackWaveform } from '../src/db/index.js'
import { initRuntimeDb } from '../src/db/runtime.js'
import { measureStoredTrackWaveform } from '../src/storage.js'

// `--all` measures every track again, for when the measurement itself has changed.
const remeasureAll = argv.includes('--all')

// A track costs a download and one ffmpeg process. A few at a time use the
// cores of a small server without all of the library sitting in its temp
// directory at once.
const CONCURRENCY = 3

// What is needed to find a track's file and to name the track in the log.
const pendingColumns = {
  id: tracks.id,
  title: tracks.title,
  filename: tracks.filename,
  storageBackend: tracks.storageBackend,
  storageKey: tracks.storageKey,
}

interface PendingTrack {
  id: string
  title: string | null
  filename: string
  storageBackend: string
  storageKey: string
}

async function main(): Promise<void> {
  const query = db.select(pendingColumns).from(tracks)
  const pending: PendingTrack[] = await (remeasureAll ? query : query.where(isNull(tracks.waveform))).all()

  if (pending.length === 0) {
    console.warn('No tracks need backfill.')
    return
  }

  console.warn(`Found ${pending.length} track(s) to measure. Starting backfill...`)

  let updated = 0
  let skipped = 0
  let failed = 0

  async function measure(track: PendingTrack, index: number): Promise<void> {
    const label = `[${index + 1}/${pending.length}] ${track.title ?? track.filename} (${track.id})`
    try {
      const waveform = await measureStoredTrackWaveform(track)
      if (waveform === null) {
        console.warn(`${label}: could not be decoded, skipped`)
        skipped += 1
        return
      }
      await updateTrackWaveform(track.id, waveform)
      console.warn(`${label}: measured`)
      updated += 1
    }
    catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error'
      console.warn(`${label}: failed - ${message}`)
      failed += 1
    }
  }

  // Each lane takes the next track when it is done with its own, so the log
  // is in the order tracks finish rather than the order they were found.
  let next = 0
  async function lane(): Promise<void> {
    while (next < pending.length) {
      const index = next
      next += 1
      await measure(pending[index], index)
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, lane))

  console.warn(`Done. updated=${updated} skipped=${skipped} failed=${failed}`)
}

try {
  initRuntimeDb()
  await main()
}
catch (error) {
  console.error(error)
  process.exitCode = 1
}
