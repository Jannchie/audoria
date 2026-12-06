import assert from 'node:assert/strict'
// eslint-disable-next-line test/no-import-node-test
import { describe, it } from 'node:test'
import { inspectScore, ScoreParseError } from '../src/alphatab.js'
import { normalizeParts, normalizeSync, toggledViews, withPartSetting, withSyncPoint } from '../src/index.js'

const tex = String.raw`\title "Song"
\track "Guitar"
\staff {score tabs}
\tuning (E4 B3 G3 D3 A2 E2)
:4 0.1 2.1 3.1 0.2 | 3.3 2.3 0.3 2.4
\track "Vocal"
\staff {numbered}
:4 C4 D4 E4 F4 | G4 A4 B4 C5`

const musicXml = `<?xml version="1.0"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><key><fifths>2</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><note><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note></measure></part></score-partwise>`

describe('inspectScore', () => {
  it('lists the parts of AlphaTex and MusicXML', () => {
    assert.deepEqual(inspectScore('alphatex', tex).map(part => [part.name, part.stringed, part.sourceViews]), [['Guitar', true, ['score', 'tabs']], ['Vocal', false, ['numbered']]])
    assert.deepEqual(inspectScore('musicxml', musicXml).map(part => part.name), ['Piano'])
  })

  it('says where AlphaTex goes wrong', () => {
    assert.throws(() => inspectScore('alphatex', String.raw`\track "x"
\staff {bogus}
:4 C4`), (error: unknown) => error instanceof ScoreParseError && /^2:\d+ /.test(error.message))
    assert.throws(() => inspectScore('file', ''), ScoreParseError)
    assert.throws(() => inspectScore('musicxml', '<score-partwise><oops'), ScoreParseError)
  })
})

describe('part settings', () => {
  it('keeps one setting per part, without empty values', () => {
    assert.deepEqual(normalizeParts([{ index: 1, label: '' }, { index: 0, hidden: false, views: [] }, { index: 1, label: 'Lead' }]), [{ index: 0 }, { index: 1, label: 'Lead' }])
    assert.deepEqual(withPartSetting([{ index: 0, label: 'A' }], 0, { hidden: true }), [{ index: 0, label: 'A', hidden: true }])
  })

  it('toggles views in the order they are offered, never to none', () => {
    assert.deepEqual(toggledViews(['score'], 'numbered'), ['numbered', 'score'])
    assert.equal(toggledViews(['score'], 'score'), null)
  })
})

describe('sync points', () => {
  it('keeps them in playing order, one per point, a new pin replacing the old', () => {
    const points = [{ bar: 1, position: 0, occurrence: 0, ms: 2000 }, { bar: 0, position: 0, occurrence: 0, ms: 0 }]
    assert.deepEqual(normalizeSync(points).map(point => point.bar), [0, 1])
    assert.deepEqual(withSyncPoint(points, { bar: 1, position: 0, occurrence: 0, ms: 1500 }).map(point => point.ms), [0, 1500])
  })
})
