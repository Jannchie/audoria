import type { Change } from '../src/db/schema.js'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
// The api package has no vitest dependency; it runs on the built-in runner.
// eslint-disable-next-line test/no-import-node-test
import { before, describe, it } from 'node:test'
import { __db as db } from '../src/db/index.js'
import * as schema from '../src/db/schema.js'
import { initSqlite } from '../src/db/sqlite.js'
import { api, config } from '../src/routes.js'
import { inspectScore, ScoreParseError } from '../src/scores/inspect.js'
import { applyingRemoteChanges } from '../src/sync/changeLog.js'
import { applyDelete, applyUpsert, readEntityState } from '../src/sync/entities.js'
import { insertTrackRow } from './fixtures.js'

const tex = String.raw`\title "Song"
\track "Guitar"
\staff {score tabs}
\tuning (E4 B3 G3 D3 A2 E2)
:4 0.1 2.1 3.1 0.2 | 3.3 2.3 0.3 2.4
\track "Vocal"
\staff {numbered}
:4 C4 D4 E4 F4 | G4 A4 B4 C5`

const musicXml = `<?xml version="1.0"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><key><fifths>2</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><note><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure></part></score-partwise>`

interface ScoreBody {
  id: string
  name: string
  format: string
  source?: string
  parts: unknown[]
  sync: Array<{ bar: number, ms: number }>
}

async function json<T>(response: Response | Promise<Response>): Promise<T> {
  const resolved = await response
  return await resolved.json() as T
}

async function status(response: Promise<Response>): Promise<number> {
  const resolved = await response
  return resolved.status
}

function send(url: string, method: string, body?: unknown) {
  return api.request(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
}

function changeOf(entityId: string): Pick<Change, 'deleted' | 'fields'> | undefined {
  return db.select().from(schema.changes).all().find((row: Change) => row.entity === 'score' && row.entityId === entityId)
}

describe('inspectScore', () => {
  it('lists the parts of AlphaTex and MusicXML', () => {
    const info = inspectScore('alphatex', tex)
    assert.equal(info.bars, 2)
    assert.deepEqual(info.parts.map(part => [part.name, part.stringed]), [['Guitar', true], ['Vocal', false]])
    assert.deepEqual(inspectScore('musicxml', musicXml).parts.map(part => part.name), ['Piano'])
  })

  it('says where AlphaTex goes wrong', () => {
    assert.throws(() => inspectScore('alphatex', String.raw`\track "x"
\staff {bogus}
:4 C4`), (error: unknown) => error instanceof ScoreParseError && /^2:\d+ /.test(error.message))
    assert.throws(() => inspectScore('file', ''), ScoreParseError)
    assert.throws(() => inspectScore('musicxml', '<score-partwise><oops'), ScoreParseError)
  })
})

describe('score routes', () => {
  before(() => {
    initSqlite(path.join(mkdtempSync(path.join(tmpdir(), 'audoria-scores-test-')), 'test.sqlite'))
    config.secretKey = null
  })

  it('adds, lists, changes and removes a track\'s scores, logging each for sync', async () => {
    const { id } = insertTrackRow()
    const created = await send(`/music/${id}/scores`, 'POST', { name: 'Band', format: 'alphatex', source: tex, parts: [{ index: 1, role: 'vocal', views: ['numbered'] }] })
    assert.equal(created.status, 201)
    const score = await json<ScoreBody>(created)
    assert.equal(changeOf(score.id)?.fields, null)

    const second = await json<ScoreBody>(send(`/music/${id}/scores`, 'POST', { name: 'Piano', format: 'musicxml', source: musicXml }))
    const list = await json<{ scores: ScoreBody[] }>(api.request(`/music/${id}/scores`))
    assert.deepEqual(list.scores.map(item => item.name), ['Band', 'Piano'])
    assert.equal(list.scores[0].source, undefined)

    const synced = await send(`/music/${id}/scores/${score.id}`, 'PATCH', { sync: [{ bar: 1, position: 0, occurrence: 0, ms: 4000 }, { bar: 0, position: 0, occurrence: 0, ms: 1500 }] })
    assert.equal(synced.status, 200)
    const syncedBody = await json<ScoreBody>(synced)
    assert.deepEqual(syncedBody.sync.map(point => point.bar), [0, 1])

    const bad = await send(`/music/${id}/scores/${score.id}`, 'PATCH', { source: String.raw`\track "x" :4 C4 | Q9` })
    assert.equal(bad.status, 400)
    const fetched = await json<ScoreBody>(api.request(`/music/${id}/scores/${score.id}`))
    assert.equal(fetched.source, tex)

    assert.equal(await status(api.request(`/music/other/scores/${score.id}`)), 404)
    assert.equal(await status(send(`/music/${id}/scores/${second.id}`, 'DELETE')), 204)
    assert.equal(changeOf(second.id)?.deleted, 1)

    assert.equal(await status(send(`/music/${id}`, 'DELETE')), 204)
    assert.equal(changeOf(score.id)?.deleted, 1)
    assert.equal(await status(api.request(`/music/${id}/scores/${score.id}`)), 404)
  })

  it('turns away a score that won\'t draw, and one for a missing track', async () => {
    const { id } = insertTrackRow()
    const bad = await send(`/music/${id}/scores`, 'POST', { name: 'x', format: 'musicxml', source: '<nope/>' })
    assert.equal(bad.status, 400)
    assert.equal(await status(send('/music/missing/scores', 'POST', { name: 'x', format: 'alphatex', source: tex })), 404)
  })

  it('applies a synced score, and its removal', async () => {
    const { id } = insertTrackRow()
    const fields = { trackId: id, name: 'Synced', format: 'alphatex', source: tex, parts: '[]', sync: '[]', sortOrder: 0, createdAt: 1, updatedAt: 1 }
    await applyingRemoteChanges(() => applyUpsert('score', 'remote-score', fields, async () => null))
    assert.deepEqual(await readEntityState('score', 'remote-score'), fields)
    assert.equal(changeOf('remote-score'), undefined)
    await applyUpsert('score', 'remote-score', { name: 'Renamed' }, async () => null)
    assert.deepEqual(JSON.parse(changeOf('remote-score')!.fields!), ['name'])
    await applyDelete('score', 'remote-score')
    assert.equal(await readEntityState('score', 'remote-score'), null)
  })
})
