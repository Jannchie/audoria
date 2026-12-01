import type { Track } from '../src/db/index.js'
import { argv } from 'node:process'
import { isNull } from 'drizzle-orm'
import { __db as db, tracks, updateTrackWaveform } from '../src/db/index.js'
import { initRuntimeDb } from '../src/db/runtime.js'
import { measureStoredTrackWaveform } from '../src/storage.js'

// `--all` measures every track again, for when the measurement itself has changed.
const remeasureAll = argv.includes('--all')

async function main(): Promise<void> {
  const query = db.select().from(tracks)
  const pending: Track[] = await (remeasureAll ? query : query.where(isNull(tracks.waveform))).all()

  if (pending.length === 0) {
    console.warn('No tracks need backfill.')
    return
  }

  console.warn(`Found ${pending.length} track(s) to measure. Starting backfill...`)

  let updated = 0
  let skipped = 0
  let failed = 0

  for (const [index, track] of pending.entries()) {
    const label = `[${index + 1}/${pending.length}] ${track.title ?? track.filename} (${track.id})`
    try {
      const waveform = await measureStoredTrackWaveform(track)
      if (waveform === null) {
        console.warn(`${label}: could not be decoded, skipped`)
        skipped += 1
        continue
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
