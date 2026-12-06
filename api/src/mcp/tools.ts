import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { Track } from '../db/schema.js'
import { TtmlParseError } from '@audoria/lyrics-core'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import {
  addTrackToPlaylist,
  createPlaylist,
  deletePlaylist,
  getPlaylistById,
  getPlaylistIdsForTracks,
  getPlaylistTrackIds,
  getPlaylistTracks,
  getTrackById,
  listAllTrackPlaylistPairs,
  listPlaylists,
  listTracks,
  removeTrackFromPlaylist,
  reorderPlaylistTracks,
  updatePlaylist,
  updateTrackEditableMetadata,
  updateTrackLyrics,
} from '../db/index.js'
import { lyricsColumnsFromEdit } from '../lyrics/store.js'
import { inspectScore, ScoreParseError } from '../scores/inspect.js'
import { SCORE_SOURCE_MAX, scoreFormats } from '../scores/schema.js'
import { createTrackScore, deleteTrackScore, getTrackScore, listTrackScores, updateTrackScore } from '../scores/store.js'

// The library as MCP tools: finding tracks, fixing their details and lyrics,
// and keeping playlists. Every write goes through the same functions as the
// app's own, so it is logged and syncs to the devices like any edit. Deleting
// tracks is left out: an AI tool should not be able to lose someone's music.

const instructions = `Audoria is a personal music library. Tracks have a title, artists (one string, several artists separated by ", "), an album and a source (where the file came from). Find track ids with search_tracks before changing anything; batch changes into one update_tracks call. Playlists keep their tracks in order. Tracks can have sheet music (scores): each score is one source, AlphaTex or MusicXML, holding one or more parts; the app shows each part as staff notation, guitar tab or numbered notation (简谱), so write the notes once rather than once per notation.`

// ── Shapes ──

interface TrackSummary {
  id: string
  title: string | null
  artists: string | null
  album: string | null
  source: string | null
  durationSeconds: number | null
  hasLyrics: boolean
  playCount: number
  lastPlayedAt: string | null
  addedAt: string
  playlistIds?: string[]
}

function summarize(track: Track, playlistIds?: string[]): TrackSummary {
  return {
    id: track.id,
    title: track.title,
    artists: track.artists,
    album: track.album,
    source: track.source,
    durationSeconds: track.durationSeconds,
    hasLyrics: Boolean(track.lyrics?.trim()),
    playCount: track.playCount ?? 0,
    lastPlayedAt: track.lastPlayedAt ? new Date(track.lastPlayedAt).toISOString() : null,
    addedAt: new Date(track.createdAt).toISOString(),
    ...(playlistIds ? { playlistIds } : {}),
  }
}

function result(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }
}

function failure(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

/** Text as compared when searching: case, width and accents aside. */
function fold(value: string | null | undefined): string {
  return (value ?? '').normalize('NFKC').toLowerCase()
}

const trackIds = z.array(z.string().min(1)).min(1).max(1000)
const nullableText = z.string().max(1000).nullable()

// ── Playlists ──

/** Adds tracks to a playlist in the order given, skipping unknown ids and those already in it. */
async function addTracks(playlistId: string, ids: string[]): Promise<{ added: number, alreadyIn: string[], missing: string[] }> {
  const present = new Set(await getPlaylistTrackIds(playlistId))
  const alreadyIn: string[] = []
  const missing: string[] = []
  let added = 0
  for (const trackId of ids) {
    if (present.has(trackId)) {
      alreadyIn.push(trackId)
      continue
    }
    if (!await getTrackById(trackId)) {
      missing.push(trackId)
      continue
    }
    await addTrackToPlaylist(playlistId, trackId)
    present.add(trackId)
    added += 1
  }
  return { added, alreadyIn, missing }
}

// ── Server ──

/** A fresh server for one request: the endpoint is stateless (see mcp/index.ts). */
export function createLibraryServer(): McpServer {
  const server = new McpServer({ name: 'audoria', version: '1.0.0' }, { instructions })

  server.registerTool('search_tracks', {
    title: 'Search tracks',
    description: 'Finds tracks in the library. Every filter is optional; text filters match parts of words, ignoring case.',
    inputSchema: {
      query: z.string().optional().describe('Matches the title, artists or album'),
      artist: z.string().optional(),
      album: z.string().optional(),
      playlistId: z.string().optional().describe('Only tracks in this playlist'),
      hasLyrics: z.boolean().optional(),
      sort: z.enum(['added', 'plays', 'lastPlayed', 'title']).optional().describe('Newest first by default'),
      limit: z.number().int().min(1).max(500).optional().describe('50 by default'),
      offset: z.number().int().min(0).optional(),
    },
    annotations: { readOnlyHint: true },
  }, async (input) => {
    const [tracks, pairs] = await Promise.all([listTracks(), listAllTrackPlaylistPairs()])
    const query = fold(input.query)
    const artist = fold(input.artist)
    const album = fold(input.album)
    const matched = tracks.filter((track) => {
      if (query && ![track.title, track.artists, track.album].some(value => fold(value).includes(query))) {
        return false
      }
      if (artist && !fold(track.artists).includes(artist)) {
        return false
      }
      if (album && !fold(track.album).includes(album)) {
        return false
      }
      if (input.playlistId && !(pairs.get(track.id) ?? []).includes(input.playlistId)) {
        return false
      }
      return input.hasLyrics === undefined || Boolean(track.lyrics?.trim()) === input.hasLyrics
    })
    const sort = input.sort ?? 'added'
    switch (sort) {
      case 'plays': {
        matched.sort((a, b) => (b.playCount ?? 0) - (a.playCount ?? 0))

        break
      }
      case 'lastPlayed': {
        matched.sort((a, b) => (b.lastPlayedAt ?? 0) - (a.lastPlayedAt ?? 0))

        break
      }
      case 'title': {
        matched.sort((a, b) => (a.title ?? a.filename).localeCompare(b.title ?? b.filename))

        break
      }
    // No default
    }
    const offset = input.offset ?? 0
    const page = matched.slice(offset, offset + (input.limit ?? 50))
    return result({ total: matched.length, offset, tracks: page.map(track => summarize(track, pairs.get(track.id) ?? [])) })
  })

  server.registerTool('get_track', {
    title: 'Get a track',
    description: 'A track\'s details, its playlists, and its lyrics as stored (LRC or plain text).',
    inputSchema: { id: z.string().min(1) },
    annotations: { readOnlyHint: true },
  }, async ({ id }) => {
    const track = await getTrackById(id)
    if (!track) {
      return failure(`No track ${id}`)
    }
    const playlists = await getPlaylistIdsForTracks([id])
    const playlistIds = playlists.get(id) ?? []
    const scores = await listTrackScores(id)
    return result({ ...summarize(track, playlistIds), filename: track.filename, lyrics: track.lyrics, scores: scores.map(score => ({ id: score.id, name: score.name, format: score.format })) })
  })

  server.registerTool('update_tracks', {
    title: 'Update tracks',
    description: 'Changes the title, artists, album or source of one or more tracks. Fields left out stay as they are; null clears one.',
    inputSchema: {
      updates: z.array(z.object({
        id: z.string().min(1),
        title: nullableText.optional(),
        artists: nullableText.optional().describe('Several artists separated by ", "'),
        album: nullableText.optional(),
        source: nullableText.optional(),
      })).min(1).max(1000),
    },
    annotations: { idempotentHint: true },
  }, async ({ updates }) => {
    const missing: string[] = []
    let updated = 0
    for (const update of updates) {
      const track = await getTrackById(update.id)
      if (!track) {
        missing.push(update.id)
        continue
      }
      await updateTrackEditableMetadata(track.id, {
        title: update.title === undefined ? track.title : update.title,
        artists: update.artists === undefined ? track.artists : update.artists,
        album: update.album === undefined ? track.album : update.album,
        source: update.source === undefined ? track.source : update.source,
        lyrics: track.lyrics,
        lyricsDoc: track.lyricsDoc,
      })
      updated += 1
    }
    return result({ updated, missing })
  })

  server.registerTool('set_lyrics', {
    title: 'Set lyrics',
    description: 'Replaces a track\'s lyrics: LRC (with [mm:ss.xx] times), TTML, or plain text. Null removes them. LRC over word-timed lyrics keeps their word timing where the lines still match.',
    inputSchema: { id: z.string().min(1), lyrics: z.string().max(500_000).nullable() },
    annotations: { idempotentHint: true },
  }, async ({ id, lyrics }) => {
    const track = await getTrackById(id)
    if (!track) {
      return failure(`No track ${id}`)
    }
    try {
      await updateTrackLyrics(id, lyricsColumnsFromEdit(lyrics, track))
    }
    catch (error) {
      if (error instanceof TtmlParseError) {
        return failure(`Invalid TTML: ${error.message}`)
      }
      throw error
    }
    return result({ updated: true })
  })

  server.registerTool('list_scores', {
    title: 'List scores',
    description: 'A track\'s sheet music: each score\'s id, name, format and the parts in it (by index and name), without the source.',
    inputSchema: { trackId: z.string().min(1) },
    annotations: { readOnlyHint: true },
  }, async ({ trackId }) => {
    if (!await getTrackById(trackId)) {
      return failure(`No track ${trackId}`)
    }
    const scores = []
    for (const info of await listTrackScores(trackId)) {
      const score = (await getTrackScore(info.id))!
      let parts: Array<{ index: number, name: string, tab: boolean }> = []
      try {
        parts = inspectScore(score.format, score.source).parts.map(part => ({ index: part.index, name: part.name, tab: part.stringed }))
      }
      catch {}
      scores.push({ id: score.id, name: score.name, format: score.format, parts, synced: score.sync.length > 0 })
    }
    return result({ scores })
  })

  server.registerTool('get_score', {
    title: 'Get a score',
    description: 'A score with its source, to read or change it.',
    inputSchema: { scoreId: z.string().min(1) },
    annotations: { readOnlyHint: true },
  }, async ({ scoreId }) => {
    const score = await getTrackScore(scoreId)
    if (!score) {
      return failure(`No score ${scoreId}`)
    }
    if (score.format === 'file') {
      return result({ id: score.id, trackId: score.trackId, name: score.name, format: score.format, source: null, note: 'A binary file (Guitar Pro or .mxl); its source is not shown' })
    }
    return result({ id: score.id, trackId: score.trackId, name: score.name, format: score.format, source: score.source })
  })

  server.registerTool('set_score', {
    title: 'Set a score',
    description: String.raw`Adds sheet music to a track, or changes or removes one of its scores. Without scoreId a new score is added (name, format and source needed); with it, fields left out stay as they are and a null source removes the score. AlphaTex (alphatab.net/docs/alphatex) is the easiest to write: one \track per part, \staff {score}, {tabs} or {numbered} for how it is shown by default, \tuning for a fretted part. The source is checked before it is kept; errors give line:column.`,
    inputSchema: {
      trackId: z.string().min(1),
      scoreId: z.string().min(1).optional(),
      name: z.string().trim().min(1).max(200).optional(),
      format: z.enum(scoreFormats.filter(format => format !== 'file') as ['alphatex', 'musicxml']).optional(),
      source: z.string().min(1).max(SCORE_SOURCE_MAX).nullable().optional(),
    },
  }, async ({ trackId, scoreId, name, format, source }) => {
    if (!await getTrackById(trackId)) {
      return failure(`No track ${trackId}`)
    }
    const existing = scoreId ? await getTrackScore(scoreId) : undefined
    if (scoreId && existing?.trackId !== trackId) {
      return failure(`No score ${scoreId} on track ${trackId}`)
    }
    if (existing && source === null) {
      await deleteTrackScore(existing.id)
      return result({ removed: true })
    }
    if (!existing && (!name || !format || !source)) {
      return failure('A new score needs a name, a format and a source')
    }
    if (source || format) {
      try {
        inspectScore(format ?? existing!.format, source ?? existing!.source)
      }
      catch (error) {
        if (error instanceof ScoreParseError) {
          return failure(`The score can't be read:\n${error.message}`)
        }
        throw error
      }
    }
    const score = existing
      ? await updateTrackScore(existing.id, { name, format, source: source ?? undefined })
      : await createTrackScore(trackId, { name: name!, format: format!, source: source! })
    return result({ id: score!.id, name: score!.name })
  })

  server.registerTool('list_playlists', {
    title: 'List playlists',
    description: 'Every playlist, most recently changed first.',
    annotations: { readOnlyHint: true },
  }, async () => {
    const playlists = await listPlaylists()
    return result(playlists.map(playlist => ({
      id: playlist.id,
      name: playlist.name,
      description: playlist.description,
      trackCount: playlist.trackCount,
      totalDurationSeconds: playlist.totalDurationSeconds,
      updatedAt: new Date(playlist.updatedAt).toISOString(),
    })))
  })

  server.registerTool('get_playlist', {
    title: 'Get a playlist',
    description: 'A playlist and its tracks, in order.',
    inputSchema: { id: z.string().min(1) },
    annotations: { readOnlyHint: true },
  }, async ({ id }) => {
    const playlist = await getPlaylistById(id)
    if (!playlist) {
      return failure(`No playlist ${id}`)
    }
    const tracks = await getPlaylistTracks(id)
    return result({ id: playlist.id, name: playlist.name, description: playlist.description, tracks: tracks.map(track => summarize(track)) })
  })

  server.registerTool('create_playlist', {
    title: 'Create a playlist',
    description: 'Makes a playlist, optionally with tracks in the order given.',
    inputSchema: {
      name: z.string().trim().min(1).max(200),
      description: z.string().max(2000).optional(),
      trackIds: trackIds.optional(),
    },
  }, async ({ name, description, trackIds: ids }) => {
    const playlist = await createPlaylist({ name, description: description ?? null })
    const added = ids ? await addTracks(playlist.id, ids) : { added: 0, alreadyIn: [], missing: [] }
    return result({ id: playlist.id, name: playlist.name, ...added })
  })

  server.registerTool('update_playlist', {
    title: 'Rename a playlist',
    description: 'Changes a playlist\'s name or description.',
    inputSchema: {
      id: z.string().min(1),
      name: z.string().trim().min(1).max(200).optional(),
      description: z.string().max(2000).nullable().optional(),
    },
    annotations: { idempotentHint: true },
  }, async ({ id, name, description }) => {
    const playlist = await getPlaylistById(id)
    if (!playlist) {
      return failure(`No playlist ${id}`)
    }
    await updatePlaylist(id, {
      name: name ?? playlist.name,
      description: description === undefined ? playlist.description : description,
    })
    return result({ updated: true })
  })

  server.registerTool('delete_playlist', {
    title: 'Delete a playlist',
    description: 'Deletes a playlist. Its tracks stay in the library.',
    inputSchema: { id: z.string().min(1) },
    annotations: { destructiveHint: true, idempotentHint: true },
  }, async ({ id }) => {
    if (!await getPlaylistById(id)) {
      return failure(`No playlist ${id}`)
    }
    await deletePlaylist(id)
    return result({ deleted: true })
  })

  server.registerTool('add_to_playlist', {
    title: 'Add to a playlist',
    description: 'Appends tracks to a playlist in the order given. Tracks already in it are skipped.',
    inputSchema: { playlistId: z.string().min(1), trackIds },
    annotations: { idempotentHint: true },
  }, async ({ playlistId, trackIds: ids }) => {
    if (!await getPlaylistById(playlistId)) {
      return failure(`No playlist ${playlistId}`)
    }
    return result(await addTracks(playlistId, ids))
  })

  server.registerTool('remove_from_playlist', {
    title: 'Remove from a playlist',
    description: 'Takes tracks out of a playlist. They stay in the library.',
    inputSchema: { playlistId: z.string().min(1), trackIds },
    annotations: { destructiveHint: true, idempotentHint: true },
  }, async ({ playlistId, trackIds: ids }) => {
    if (!await getPlaylistById(playlistId)) {
      return failure(`No playlist ${playlistId}`)
    }
    let removed = 0
    for (const trackId of ids) {
      if (await removeTrackFromPlaylist(playlistId, trackId)) {
        removed += 1
      }
    }
    return result({ removed })
  })

  server.registerTool('reorder_playlist', {
    title: 'Reorder a playlist',
    description: 'Puts a playlist\'s tracks in the order given. List every track of the playlist exactly once.',
    inputSchema: { playlistId: z.string().min(1), trackIds },
    annotations: { idempotentHint: true },
  }, async ({ playlistId, trackIds: ids }) => {
    if (!await getPlaylistById(playlistId)) {
      return failure(`No playlist ${playlistId}`)
    }
    const current = await getPlaylistTrackIds(playlistId)
    const given = new Set(ids)
    if (given.size !== ids.length || given.size !== current.length || !current.every(trackId => given.has(trackId))) {
      return failure(`List each of the playlist's ${current.length} tracks exactly once`)
    }
    await reorderPlaylistTracks(playlistId, ids)
    return result({ reordered: true })
  })

  return server
}
