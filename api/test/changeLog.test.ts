import type { Change } from '../src/db/schema.js'
import assert from 'node:assert/strict'
// The api package has no vitest dependency; it runs on the built-in runner.
// eslint-disable-next-line test/no-import-node-test
import { beforeEach, describe, it } from 'node:test'
import {
  addTrackToPlaylist,
  createPlaylist,
  __db as db,
  deletePlaylist,
  deleteTrackRecord,
  removeTrackFromAllPlaylists,
  removeTrackFromPlaylist,
  reorderPlaylistTracks,
  updatePlaylist,
  updateTrackLyrics,
  updateTrackWaveform,
} from '../src/db/index.js'
import { deletePlayEventsForTrack, recordPlayEvent } from '../src/db/playStats.js'
import * as schema from '../src/db/schema.js'
import { initSqlite } from '../src/db/sqlite.js'
import { applyingRemoteChanges, playlistTrackId } from '../src/sync/changeLog.js'
import { logUnloggedEntities } from '../src/sync/entities.js'
import { insertTrackRow } from './fixtures.js'

function changes(): Array<Pick<Change, 'entity' | 'entityId' | 'deleted'> & { fields: string[] | null }> {
  return db.select().from(schema.changes).orderBy(schema.changes.seq).all().map((row: Change) => ({ entity: row.entity, entityId: row.entityId, deleted: row.deleted, fields: row.fields === null ? null : JSON.parse(row.fields) as string[] }))
}

function changeOf(entity: string, entityId: string) {
  return changes().find(row => row.entity === entity && row.entityId === entityId)
}

describe('change log', () => {
  beforeEach(() => {
    initSqlite(':memory:')
  })

  it('keeps one row per entity, with the fields that changed value since', async () => {
    const track = insertTrackRow()
    await updateTrackLyrics(track.id, { lyrics: 'la', lyricsDoc: null })
    await updateTrackWaveform(track.id, 'AAAA')
    assert.deepEqual(changes(), [{ entity: 'track', entityId: track.id, deleted: 0, fields: ['lyrics', 'waveform'] }])
  })

  it('records a deletion in place of the changes before it', async () => {
    const track = insertTrackRow()
    await updateTrackWaveform(track.id, 'AAAA')
    await deleteTrackRecord(track.id)
    assert.deepEqual(changes(), [{ entity: 'track', entityId: track.id, deleted: 1, fields: null }])
  })

  it('follows a playlist and its entries through their whole life', async () => {
    const [a, b] = [insertTrackRow(), insertTrackRow()]
    const playlist = await createPlaylist({ name: 'Mix', description: null })
    assert.deepEqual(changeOf('playlist', playlist.id)?.fields, null)

    await addTrackToPlaylist(playlist.id, a.id)
    await addTrackToPlaylist(playlist.id, b.id)
    assert.equal(changeOf('playlistTrack', playlistTrackId(playlist.id, a.id))?.fields, null)

    await reorderPlaylistTracks(playlist.id, [b.id, a.id])
    await removeTrackFromPlaylist(playlist.id, b.id)
    assert.equal(changeOf('playlistTrack', playlistTrackId(playlist.id, b.id))?.deleted, 1)
    // The entry left behind moved up, and its position change is recorded.
    assert.equal(changeOf('playlistTrack', playlistTrackId(playlist.id, a.id))?.deleted, 0)

    await updatePlaylist(playlist.id, { name: 'Renamed', description: 'x' })
    await deletePlaylist(playlist.id)
    assert.equal(changeOf('playlist', playlist.id)?.deleted, 1)
    assert.equal(changeOf('playlistTrack', playlistTrackId(playlist.id, a.id))?.deleted, 1)
  })

  it('records the entries a deleted track leaves', async () => {
    const track = insertTrackRow()
    const playlist = await createPlaylist({ name: 'Mix', description: null })
    await addTrackToPlaylist(playlist.id, track.id)
    await removeTrackFromAllPlaylists(track.id)
    assert.equal(changeOf('playlistTrack', playlistTrackId(playlist.id, track.id))?.deleted, 1)
  })

  it('records listening sessions, and their removal', async () => {
    const track = insertTrackRow()
    const now = Date.now()
    await recordPlayEvent({ sessionId: 's1', track, startedAt: now - 200_000, listenedSeconds: 150, durationSeconds: null, status: 'ended', now })
    assert.equal(changeOf('playEvent', 's1')?.deleted, 0)
    await deletePlayEventsForTrack(track.id)
    assert.equal(changeOf('playEvent', 's1')?.deleted, 1)
  })

  it('records nothing for what a device applies from its server', async () => {
    const track = insertTrackRow()
    await applyingRemoteChanges(async () => {
      await updateTrackWaveform(track.id, 'BBBB')
      await createPlaylist({ name: 'From elsewhere', description: null })
    })
    assert.deepEqual(changes(), [])
  })
})

describe('play counts', () => {
  beforeEach(() => {
    initSqlite(':memory:')
  })

  it('are counted from the listening sessions, so a session reported twice counts once', async () => {
    const track = insertTrackRow({ durationSeconds: 180 })
    const now = Date.now()
    const report = { sessionId: 'p1', track, startedAt: now - 200_000, listenedSeconds: 170, durationSeconds: null, status: 'ended' as const, now }
    await recordPlayEvent(report)
    await recordPlayEvent(report)
    await recordPlayEvent({ ...report, sessionId: 'p2' })
    const row = db.select().from(schema.tracks).all().find((t: schema.TrackRow) => t.id === track.id)
    assert.equal(row?.playCount, 2)
    assert.equal(row?.listenedSeconds, 340)
    assert.equal(row?.lastPlayedAt, now - 200_000)
  })

  it('logs, whole, what a server held before it kept a change log', async () => {
    const [a, b] = [insertTrackRow(), insertTrackRow()]
    const playlist = await createPlaylist({ name: 'Mix', description: null })
    await addTrackToPlaylist(playlist.id, a.id)
    const now = Date.now()
    await recordPlayEvent({ sessionId: 's1', track: a, startedAt: now - 200_000, listenedSeconds: 150, durationSeconds: null, status: 'ended', now })
    // As if all of it predated the log, except b's later edit.
    db.delete(schema.changes).run()
    await updateTrackWaveform(b.id, 'AAAA')

    assert.equal(await logUnloggedEntities(), 4)
    assert.equal(changeOf('track', a.id)?.fields, null)
    assert.deepEqual(changeOf('track', b.id)?.fields, ['waveform'])
    assert.equal(changeOf('playlist', playlist.id)?.fields, null)
    assert.equal(changeOf('playlistTrack', playlistTrackId(playlist.id, a.id))?.fields, null)
    assert.equal(changes().filter(row => row.entity === 'playEvent').length, 1)
    assert.equal(await logUnloggedEntities(), 0)
  })
})
