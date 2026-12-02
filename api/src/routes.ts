import type { Context } from 'hono'
import type { ReadableStream } from 'node:stream/web'
import type { ConfigOverrides } from './configOverrides.js'
import type { MusicImportJob, MusicImportJobStatus, Playlist, PlaylistSummary, Track } from './db/schema.js'
import type { LyricsColumns } from './lyrics/store.js'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { env } from 'node:process'
import { Readable } from 'node:stream'
import { lyricsDocToTtml, TtmlParseError, validateLyricsDoc } from '@audoria/lyrics-core'
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { Scalar } from '@scalar/hono-api-reference'
import { getCookie, setCookie } from 'hono/cookie'
import { cors } from 'hono/cors'
import { abortUploadSession, completeUploadSession, createUploadSession, UploadSessionError, writeUploadChunk } from './chunkedUpload.js'
import { aiProviderApiKeyEnvNames, config, loadConfig, mergeConfigSources, pickSecretConfigSource, readPersistedConfigSource } from './config.js'
import { applyConfigOverrides, writePersistedConfigOverrides } from './configOverrides.js'
import {
  addTrackToPlaylist,
  createMusicImportJobFromCandidate,
  createPlaylist,
  deletePlaylist,
  deleteTrackRecord,
  getMusicImportCandidateById,
  getMusicImportJobById,
  getPlaylistById,
  getPlaylistIdsForTracks,
  getPlaylistTrackIds,
  getPlaylistTracks,
  getTrackById,
  getTrackWaveform,
  insertMusicImportCandidates,
  listAllTrackPlaylistPairs,
  listPlaylists,
  listTracks,
  pruneExpiredMusicImportCandidates,
  removeTrackFromAllPlaylists,
  removeTrackFromPlaylist,
  reorderPlaylistTracks,
  reorderTracks,
  updatePlaylist,
  updateTrackCover,
  updateTrackEditableMetadata,
  updateTrackLyrics,
  updateTrackVocals,
} from './db/index.js'
import { deletePlayEventsForTrack, getListeningStats, PlaySessionConflictError, recordPlayEvent } from './db/playStats.js'
import { annotateLyricsFurigana } from './furigana.js'
import { parseRangeHeader } from './httpRange.js'
import { LyricsDocSchema } from './lyrics/schema.js'
import { lyricsColumnsFromDoc, lyricsColumnsFromEdit, readLyricsDoc } from './lyrics/store.js'
import { MusicDlBridgeError, MusicDlUnavailableError, resolveMusicDlSongInfo, resolveMusicUrl, searchMusicDl } from './musicdl.js'
import { musicDlSources, musicDlUrlSources } from './musicSources.js'
import {
  deleteStoredTrack,
  deleteTrackCover,
  deleteTrackCoverExcept,
  deleteTrackVocals,
  getStoredTrack,
  getStoredTrackCover,
  isStorageObjectMissingError,
  readStoredTrackCoverMaskBuffer,
  readStoredTrackVocalsBuffer,
  storeTrack,
  storeTrackCover,
  storeTrackVocals,
} from './storage.js'
import { createDevice, findDeviceByToken, listDevices, revokeDevice } from './sync/devices.js'
import { noteTrackPlayed } from './sync/files.js'
import { syncApi, syncClientApi } from './sync/routes.js'
import { decodeWaveform, WAVEFORM_BUCKETS, WAVEFORM_VERSION } from './waveform.js'

function buildCoverPath(id: string, variant: 'cover' | 'thumb' = 'cover'): string {
  if (variant === 'thumb') {
    return `/music/${id}/cover/thumb`
  }
  return `/music/${id}/cover`
}

function toMusicResponse(row: Track, playlistIds: string[] = []) {
  return {
    id: row.id,
    filename: row.filename,
    size: row.size,
    contentType: row.contentType,
    coverUrl: row.coverStorageKey ? buildCoverPath(row.id, 'cover') : null,
    coverThumbUrl: row.coverStorageKey ? buildCoverPath(row.id, 'thumb') : null,
    coverThumbhash: row.coverThumbhash,
    lyrics: row.lyrics,
    hasLyricsDoc: row.lyricsDoc !== null,
    hasVocals: row.vocalsStorageKey !== null,
    // On a device that syncs, audio only the server has plays only online.
    availableOffline: row.storageBackend !== 'remote',
    title: row.title,
    artists: row.artists,
    album: row.album,
    source: row.source,
    sourceIdentifier: row.sourceIdentifier,
    durationText: row.durationText,
    durationSeconds: row.durationSeconds,
    playlistIds,
    playCount: row.playCount ?? 0,
    skipCount: row.skipCount ?? 0,
    listenedSeconds: row.listenedSeconds ?? 0,
    lastPlayedAt: row.lastPlayedAt ? new Date(row.lastPlayedAt).toISOString() : null,
    createdAt: new Date(row.createdAt).toISOString(),
  }
}

/** Reads a track back after a change, shaped for the response; undefined if it has gone. */
async function loadMusicResponse(id: string) {
  const record = await getTrackById(id)
  if (!record) {
    return
  }
  const playlistIds = await getPlaylistIdsForTracks([record.id])
  return toMusicResponse(record, playlistIds.get(record.id) ?? [])
}

function toMusicImportJobResponse(job: MusicImportJob) {
  return {
    id: job.id,
    source: job.source,
    songName: job.songName,
    singers: job.singers,
    status: job.status as MusicImportJobStatus,
    trackId: job.trackId,
    errorMessage: job.errorMessage,
    progressBytes: job.progressBytes,
    totalBytes: job.totalBytes,
    progressPercent: job.progressPercent,
    createdAt: new Date(job.createdAt).toISOString(),
    updatedAt: new Date(job.updatedAt).toISOString(),
    startedAt: job.startedAt ? new Date(job.startedAt).toISOString() : null,
    finishedAt: job.finishedAt ? new Date(job.finishedAt).toISOString() : null,
  }
}

function toPlaylistSummaryResponse(playlist: PlaylistSummary) {
  return {
    id: playlist.id,
    name: playlist.name,
    description: playlist.description,
    trackCount: playlist.trackCount,
    totalDurationSeconds: playlist.totalDurationSeconds,
    previewCoverUrls: playlist.previewTrackIds.map(id => buildCoverPath(id, 'thumb')),
    previewCoverThumbhashes: playlist.previewCoverThumbhashes,
    createdAt: new Date(playlist.createdAt).toISOString(),
    updatedAt: new Date(playlist.updatedAt).toISOString(),
  }
}

async function toPlaylistDetailResponse(playlist: Playlist, playlistTracks: Track[]) {
  const totalDurationSeconds = playlistTracks.reduce((sum, track) => sum + (track.durationSeconds ?? 0), 0)
  const previewCoverTracks = playlistTracks
    .filter(track => track.coverThumbStorageKey || track.coverStorageKey)
    .slice(0, 4)
  const previewCoverUrls = previewCoverTracks.map(track => buildCoverPath(track.id, 'thumb'))
  const trackIdToPlaylistIds = await getPlaylistIdsForTracks(playlistTracks.map(track => track.id))

  return {
    id: playlist.id,
    name: playlist.name,
    description: playlist.description,
    trackCount: playlistTracks.length,
    totalDurationSeconds,
    previewCoverUrls,
    previewCoverThumbhashes: previewCoverTracks.map(track => track.coverThumbhash),
    createdAt: new Date(playlist.createdAt).toISOString(),
    updatedAt: new Date(playlist.updatedAt).toISOString(),
    tracks: playlistTracks.map(track => toMusicResponse(track, trackIdToPlaylistIds.get(track.id) ?? [])),
  }
}

const MusicSchema = z.object({
  id: z.string().openapi({ example: 'a3f9d3d1-9c9d-4a40-a54d-0e4cb7acb8a0' }),
  filename: z.string().openapi({ example: 'track.mp3' }),
  size: z.number().int().nonnegative().openapi({ example: 1_280_000 }),
  contentType: z.string().nullable().openapi({ example: 'audio/mpeg' }),
  coverUrl: z.string().nullable().openapi({ example: '/music/a3f9d3d1-9c9d-4a40-a54d-0e4cb7acb8a0/cover' }),
  coverThumbUrl: z.string().nullable().openapi({ example: '/music/a3f9d3d1-9c9d-4a40-a54d-0e4cb7acb8a0/cover/thumb' }),
  coverThumbhash: z.string().nullable().openapi({ example: '2OcRJYB4d3h/iIeHeEh3eIhw+j2A=' }),
  lyrics: z.string().nullable().openapi({ example: '[00:00.00] Lyrics line' }),
  hasLyricsDoc: z.boolean().openapi({ description: 'The lyrics have been edited into a document, fetched from /music/{id}/lyrics; otherwise `lyrics` is the whole of them' }),
  hasVocals: z.boolean().openapi({ description: 'A vocal analysis is stored, fetched from /music/{id}/vocals' }),
  availableOffline: z.boolean().openapi({ description: 'The audio is on this device. False on a device that syncs, for audio only its server has' }),
  title: z.string().nullable().openapi({ example: '稻香' }),
  artists: z.string().nullable().openapi({ example: '周杰伦' }),
  album: z.string().nullable().openapi({ example: '魔杰座' }),
  source: z.string().nullable().openapi({ example: 'NeteaseMusicClient' }),
  sourceIdentifier: z.string().nullable().openapi({ example: '1901371647' }),
  durationText: z.string().nullable().openapi({ example: '00:03:43' }),
  durationSeconds: z.number().int().nullable().openapi({ example: 223 }),
  playlistIds: z.array(z.string()).openapi({
    example: ['3d4fe5c7-280f-4b32-bf8d-7571466ae1a3'],
    description: 'Ids of playlists this track is part of',
  }),
  playCount: z.number().int().nonnegative().openapi({ example: 12, description: 'Counted plays (see play rule on POST /music/{id}/plays)' }),
  skipCount: z.number().int().nonnegative().openapi({ example: 2, description: 'Sessions skipped before the play threshold' }),
  listenedSeconds: z.number().int().nonnegative().openapi({ example: 2410, description: 'Total seconds actually listened (excludes paused time and seeked-over ranges)' }),
  lastPlayedAt: z.string().datetime().nullable().openapi({ example: '2024-01-03T21:15:00.000Z' }),
  createdAt: z.string().datetime().openapi({ example: '2024-01-01T12:00:00.000Z' }),
}).openapi('Music')

const ErrorSchema = z.object({
  message: z.string(),
})

const PlaylistSchema = z.object({
  id: z.string().openapi({ example: '3d4fe5c7-280f-4b32-bf8d-7571466ae1a3' }),
  name: z.string().openapi({ example: 'Favorites' }),
  description: z.string().nullable().openapi({ example: 'Tracks for focused listening' }),
  trackCount: z.number().int().nonnegative().openapi({ example: 12 }),
  totalDurationSeconds: z.number().int().nonnegative().openapi({ example: 2765 }),
  previewCoverUrls: z.array(z.string()).max(4).openapi({
    example: ['/music/a3f9d3d1-9c9d-4a40-a54d-0e4cb7acb8a0/cover/thumb'],
  }),
  previewCoverThumbhashes: z.array(z.string().nullable()).max(4).openapi({
    example: ['2OcRJYB4d3h/iIeHeEh3eIhw+j2A='],
  }),
  createdAt: z.string().datetime().openapi({ example: '2024-01-01T12:00:00.000Z' }),
  updatedAt: z.string().datetime().openapi({ example: '2024-01-02T08:30:00.000Z' }),
}).openapi('Playlist')

const PlaylistDetailSchema = PlaylistSchema.extend({
  tracks: z.array(MusicSchema),
}).openapi('PlaylistDetail')

const PlaylistInputSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).nullable().optional(),
}).openapi('PlaylistInput')

const PlaylistTrackInputSchema = z.object({
  trackId: z.string().min(1),
}).openapi('PlaylistTrackInput')

const PlaylistReorderRequestSchema = z.object({
  trackIds: z.array(z.string().min(1)).max(10_000),
}).openapi('PlaylistReorderRequest')

const MusicDlSourceSchema = z.enum(musicDlSources).openapi('MusicDlSource')
const MusicDlUrlSourceSchema = z.enum(musicDlUrlSources).openapi('MusicDlUrlSource')

const MusicDlSearchRequestSchema = z.object({
  keyword: z.string().trim().min(1).max(120),
  source: MusicDlSourceSchema.optional(),
  limitPerSource: z.number().int().min(1).max(50).optional(),
}).openapi('MusicDlSearchRequest')

const MusicDlSearchResultSchema = z.object({
  id: z.string().openapi({ example: '1db3c804-2b09-4d56-8a52-9a0276d46457' }),
  songName: z.string().openapi({ example: '稻香' }),
  singers: z.string().openapi({ example: '周杰伦' }),
  album: z.string().openapi({ example: '魔杰座' }),
  source: z.string().openapi({ example: 'NeteaseMusicClient' }),
  sourceIdentifier: z.string().nullable().openapi({ example: '1901371647' }),
  ext: z.string().openapi({ example: 'mp3' }),
  fileSize: z.string().openapi({ example: '10.23MB' }),
  duration: z.string().openapi({ example: '00:03:43' }),
  coverUrl: z.string().nullable().openapi({ example: 'https://example.com/cover.jpg' }),
  downloadable: z.boolean().openapi({ example: true }),
}).openapi('MusicDlSearchResult')

const MusicImportJobSchema = z.object({
  id: z.string().openapi({ example: 'a707f0a9-5e31-49cc-8c6a-fc52f770f5c2' }),
  source: z.string().openapi({ example: 'NeteaseMusicClient' }),
  songName: z.string().openapi({ example: '稻香' }),
  singers: z.string().openapi({ example: '周杰伦' }),
  status: z.enum(['queued', 'running', 'succeeded', 'failed']).openapi({ example: 'queued' }),
  trackId: z.string().nullable().openapi({ example: 'c83a85b7-8d29-4fef-b4b2-15a420595b6b' }),
  errorMessage: z.string().nullable().openapi({ example: 'musicdl request timed out' }),
  progressBytes: z.number().int().nullable().openapi({ example: 5_242_880 }),
  totalBytes: z.number().int().nullable().openapi({ example: 10_485_760 }),
  progressPercent: z.number().int().min(0).max(100).nullable().openapi({ example: 50 }),
  createdAt: z.string().datetime().openapi({ example: '2024-01-01T12:00:00.000Z' }),
  updatedAt: z.string().datetime().openapi({ example: '2024-01-01T12:00:01.000Z' }),
  startedAt: z.string().datetime().nullable().openapi({ example: '2024-01-01T12:00:01.000Z' }),
  finishedAt: z.string().datetime().nullable().openapi({ example: '2024-01-01T12:00:12.000Z' }),
}).openapi('MusicImportJob')

const MusicDlImportRequestSchema = z.object({
  resultId: z.string().min(1),
}).openapi('MusicDlImportRequest')

const UpdateMusicRequestSchema = z.object({
  title: z.string().max(512).nullable().optional(),
  artists: z.string().max(512).nullable().optional(),
  album: z.string().max(512).nullable().optional(),
  source: z.string().max(128).nullable().optional(),
  lyrics: z.string().max(1_000_000).nullable().optional().openapi({ description: 'LRC, plain text, or TTML, which is stored as a lyrics document' }),
}).openapi('UpdateMusicRequest')

const MusicDlParseUrlRequestSchema = z.object({
  url: z.string().trim().min(1).max(512),
}).openapi('MusicDlParseUrlRequest')

const AppConfigSchema = z.object({
  api: z.object({
    port: z.number().int().openapi({ example: 8787 }),
  }),
  metadata: z.discriminatedUnion('backend', [
    z.object({
      backend: z.literal('sqlite').openapi({ example: 'sqlite' }),
      dbPath: z.string().openapi({ example: './api/data/audoria.sqlite' }),
    }),
    z.object({
      backend: z.literal('d1').openapi({ example: 'd1' }),
      accountId: z.string().openapi({ example: '0123456789abcdef0123456789abcdef' }),
      databaseId: z.string().openapi({ example: '01234567-89ab-cdef-0123-456789abcdef' }),
    }),
  ]),
  storage: z.discriminatedUnion('backend', [
    z.object({
      backend: z.literal('fs'),
      rootDir: z.string().openapi({ example: './api/data/storage' }),
    }),
    z.object({
      backend: z.literal('s3'),
      bucket: z.string().openapi({ example: 'audoria' }),
      endpoint: z.string().nullable().openapi({ example: 'http://127.0.0.1:9000' }),
      region: z.string().openapi({ example: 'us-east-1' }),
      forcePathStyle: z.boolean().openapi({ example: true }),
      accessKeyConfigured: z.boolean().openapi({ example: true }),
      secretKeyConfigured: z.boolean().openapi({ example: true }),
    }),
  ]),
  ai: z.object({
    defaultProvider: z.string().openapi({ example: 'openai' }),
    providers: z.record(z.string(), z.object({
      apiKeyEnvName: z.string().openapi({ example: 'OPENAI_API_KEY' }),
      apiKeyConfigured: z.boolean().openapi({ example: true }),
      apiKeySource: z.enum(['environment', 'settings']).nullable().openapi({ example: 'settings' }),
      defaultModel: z.string().nullable().openapi({ example: 'gpt-4o' }),
      baseUrl: z.string().nullable().openapi({ example: 'https://api.openai.com/v1' }),
    })),
  }),
  musicdl: z.object({
    sources: z.array(MusicDlSourceSchema).openapi({ example: ['NeteaseMusicClient', 'QQMusicClient'] }),
    urlSources: z.array(MusicDlUrlSourceSchema).openapi({ example: ['Bilibili', 'Youtube'] }),
    searchTimeoutMs: z.number().int().openapi({ example: 30_000 }),
    downloadTimeoutMs: z.number().int().openapi({ example: 180_000 }),
  }),
  imports: z.object({
    candidateTtlMs: z.number().int().openapi({ example: 1_800_000 }),
    workerPollMs: z.number().int().openapi({ example: 3000 }),
  }),
  features: z.object({
    explore: z.boolean().openapi({ description: 'Explore and Parse: importing from third-party sources' }),
    coverMask: z.boolean().openapi({ description: 'Cover foreground masks' }),
  }),
}).openapi('AppConfig')

const AppConfigUpdateSchema = z.object({
  metadata: z.object({
    dbPath: z.string().trim().min(1).optional(),
  }).optional(),
  storage: z.discriminatedUnion('backend', [
    z.object({
      backend: z.literal('fs'),
      rootDir: z.string().trim().min(1),
    }),
    z.object({
      backend: z.literal('s3'),
      bucket: z.string().trim().min(1),
      endpoint: z.string().trim().nullable().optional(),
      region: z.string().trim().min(1),
      accessKeyId: z.string().optional(),
      secretAccessKey: z.string().optional(),
    }),
  ]).optional(),
  ai: z.object({
    defaultProvider: z.string().optional(),
    providers: z.record(z.string(), z.object({
      apiKey: z.string().optional(),
      removeApiKey: z.boolean().optional(),
      defaultModel: z.string().optional(),
      baseUrl: z.string().nullable().optional(),
    }).optional()).optional(),
  }).optional(),
  musicdl: z.object({
    sources: z.array(MusicDlSourceSchema).min(1).optional(),
    urlSources: z.array(MusicDlUrlSourceSchema).min(1).optional(),
    searchTimeoutMs: z.number().int().min(1).optional(),
    downloadTimeoutMs: z.number().int().min(1).optional(),
  }).optional(),
  imports: z.object({
    candidateTtlMs: z.number().int().min(1).optional(),
    workerPollMs: z.number().int().min(1).optional(),
  }).optional(),
}).openapi('AppConfigUpdate')

const AppConfigUpdateResponseSchema = z.object({
  config: AppConfigSchema,
  restartRequired: z.boolean(),
}).openapi('AppConfigUpdateResponse')

type AppConfigUpdate = z.infer<typeof AppConfigUpdateSchema>

function getConfiguredValueSource(key: string, configured: boolean): 'environment' | 'settings' | null {
  if (!configured) {
    return null
  }
  return env[key]?.trim() ? 'environment' : 'settings'
}

function toAppConfigResponse(appConfig = loadConfig()) {
  const storage = appConfig.storage.backend === 'fs'
    ? {
        backend: 'fs' as const,
        rootDir: appConfig.storage.fs?.rootDir ?? '',
      }
    : {
        backend: 's3' as const,
        bucket: appConfig.storage.s3?.bucket ?? '',
        endpoint: appConfig.storage.s3?.endpoint ?? null,
        region: appConfig.storage.s3?.region ?? '',
        forcePathStyle: appConfig.storage.s3?.forcePathStyle ?? true,
        accessKeyConfigured: Boolean(appConfig.storage.s3?.accessKeyId),
        secretKeyConfigured: Boolean(appConfig.storage.s3?.secretAccessKey),
      }

  const providers: Record<string, {
    apiKeyEnvName: string
    apiKeyConfigured: boolean
    apiKeySource: 'environment' | 'settings' | null
    defaultModel: string | null
    baseUrl: string | null
  }> = {}

  for (const [providerName, providerConfig] of Object.entries(appConfig.ai.providers)) {
    const apiKeyConfigured = Boolean(providerConfig.apiKey)
    providers[providerName] = {
      apiKeyEnvName: providerConfig.apiKeyEnvName,
      apiKeyConfigured,
      apiKeySource: getConfiguredValueSource(providerConfig.apiKeyEnvName, apiKeyConfigured),
      defaultModel: providerConfig.defaultModel ?? null,
      baseUrl: providerConfig.baseUrl ?? null,
    }
  }

  return {
    api: {
      port: appConfig.port,
    },
    metadata: appConfig.dbType === 'd1'
      ? {
          backend: 'd1' as const,
          accountId: appConfig.d1?.accountId ?? '',
          databaseId: appConfig.d1?.databaseId ?? '',
        }
      : {
          backend: 'sqlite' as const,
          dbPath: appConfig.dbPath,
        },
    storage,
    ai: {
      defaultProvider: appConfig.ai.defaultProvider,
      providers,
    },
    musicdl: {
      sources: [...appConfig.musicdl.sources],
      urlSources: [...appConfig.musicdl.urlSources],
      searchTimeoutMs: appConfig.musicdl.searchTimeoutMs,
      downloadTimeoutMs: appConfig.musicdl.downloadTimeoutMs,
    },
    imports: {
      candidateTtlMs: appConfig.importCandidateTtlMs,
      workerPollMs: appConfig.importWorkerPollMs,
    },
    features: { ...appConfig.features },
  }
}

function assignOptionalSecret(overrides: ConfigOverrides, key: string, value: string | null | undefined): void {
  if (value === null) {
    overrides[key] = null
    return
  }
  const trimmed = value?.trim()
  if (trimmed) {
    overrides[key] = trimmed
  }
}

function toConfigOverrides(update: AppConfigUpdate): ConfigOverrides {
  const overrides: ConfigOverrides = {}

  if (update.metadata && 'dbPath' in update.metadata && update.metadata.dbPath) {
    overrides.DB_PATH = update.metadata.dbPath
  }

  if (update.storage?.backend === 'fs') {
    overrides.STORAGE_BACKEND = 'fs'
    overrides.STORAGE_FS_ROOT = update.storage.rootDir
  }
  if (update.storage?.backend === 's3') {
    overrides.STORAGE_BACKEND = 's3'
    overrides.S3_BUCKET = update.storage.bucket
    overrides.S3_ENDPOINT = update.storage.endpoint?.trim() || null
    overrides.S3_REGION = update.storage.region
    assignOptionalSecret(overrides, 'S3_ACCESS_KEY_ID', update.storage.accessKeyId)
    assignOptionalSecret(overrides, 'S3_SECRET_ACCESS_KEY', update.storage.secretAccessKey)
  }

  const providersUpdate = update.ai?.providers
  if (providersUpdate) {
    for (const [providerName, providerUpdate] of Object.entries(providersUpdate)) {
      if (!providerUpdate) {
        continue
      }
      const envName = aiProviderApiKeyEnvNames[providerName as keyof typeof aiProviderApiKeyEnvNames]
      if (envName) {
        if (providerUpdate.removeApiKey) {
          overrides[envName] = null
        }
        else {
          assignOptionalSecret(overrides, envName, providerUpdate.apiKey)
        }
      }
      const modelKey = `AI_${providerName.toUpperCase()}_DEFAULT_MODEL` as const
      if (providerUpdate.defaultModel !== undefined) {
        overrides[modelKey] = providerUpdate.defaultModel || null
      }
      const baseUrlKey = `AI_${providerName.toUpperCase()}_BASE_URL` as const
      if (providerUpdate.baseUrl !== undefined) {
        overrides[baseUrlKey] = providerUpdate.baseUrl ?? null
      }
    }
  }

  if (update.ai?.defaultProvider) {
    overrides.AI_DEFAULT_PROVIDER = update.ai.defaultProvider
  }

  if (update.musicdl?.sources) {
    overrides.MUSICDL_SOURCES = update.musicdl.sources.join(',')
  }
  if (update.musicdl?.urlSources) {
    overrides.MUSICDL_URL_SOURCES = update.musicdl.urlSources.join(',')
  }
  if (update.musicdl?.searchTimeoutMs) {
    overrides.MUSICDL_SEARCH_TIMEOUT_MS = String(update.musicdl.searchTimeoutMs)
  }
  if (update.musicdl?.downloadTimeoutMs) {
    overrides.MUSICDL_DOWNLOAD_TIMEOUT_MS = String(update.musicdl.downloadTimeoutMs)
  }

  if (update.imports?.candidateTtlMs) {
    overrides.IMPORT_CANDIDATE_TTL_MS = String(update.imports.candidateTtlMs)
  }
  if (update.imports?.workerPollMs) {
    overrides.IMPORT_WORKER_POLL_MS = String(update.imports.workerPollMs)
  }

  return overrides
}

function requiresRestart(overrides: ConfigOverrides): boolean {
  return Object.keys(overrides).some(key =>
    key === 'DB_PATH'
    || key === 'PORT'
    || key.startsWith('STORAGE_')
    || key.startsWith('S3_'),
  )
}

function applyLiveConfig(nextConfig: typeof config): void {
  config.ai = nextConfig.ai
  config.musicdl = nextConfig.musicdl
  config.importCandidateTtlMs = nextConfig.importCandidateTtlMs
  config.importWorkerPollMs = nextConfig.importWorkerPollMs
}

// Initialize database (SQLite for local mode)

const api = new OpenAPIHono()

// ── Desktop guard (AUTH_MODE=desktop, see AuthConfig) ──

const loopbackHostnames = new Set(['127.0.0.1', 'localhost', '[::1]'])

function tokensMatch(presented: string, expected: string): boolean {
  const presentedBuf = Buffer.from(presented)
  const expectedBuf = Buffer.from(expected)
  return presentedBuf.length === expectedBuf.length && timingSafeEqual(presentedBuf, expectedBuf)
}

api.use('*', async (c, next) => {
  const { mode, launchToken } = config.auth
  if (mode !== 'desktop') {
    return next()
  }
  // The request URL is built from the Host header, so a page that reached this
  // port through a rebound DNS name still names its own host here.
  if (!loopbackHostnames.has(new URL(c.req.url).hostname)) {
    return c.json({ message: 'Forbidden' }, 403)
  }
  const presented = c.req.header('X-Audoria-Launch')
  if (!presented || !launchToken || !tokensMatch(presented, launchToken)) {
    return c.json({ message: 'Unauthorized' }, 401)
  }
  return next()
})

// On the desktop every request is forwarded by the app's main process, never
// sent cross-origin by a page, so no page is granted CORS access at all.
const corsMiddleware = cors({
  origin: origin => origin,
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
})
api.use('*', async (c, next) => config.auth.mode === 'desktop' ? next() : corsMiddleware(c, next))

// ── Session token helpers ──

const SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000 // 30 days

function createSessionToken(secretKey: string): string {
  const iat = Date.now()
  const exp = iat + SESSION_DURATION_MS
  const payload = JSON.stringify({ sub: 'user', iat, exp })
  const encoded = Buffer.from(payload).toString('base64url')
  const sig = createHmac('sha256', secretKey).update(encoded).digest('base64url')
  return `${encoded}.${sig}`
}

function verifySessionToken(token: string, secretKey: string): boolean {
  const parts = token.split('.')
  if (parts.length !== 2) {
    return false
  }
  const [encoded, sig] = parts
  const expectedSig = createHmac('sha256', secretKey).update(encoded).digest('base64url')
  const sigBuf = Buffer.from(sig)
  const expectedBuf = Buffer.from(expectedSig)
  if (sigBuf.length !== expectedBuf.length) {
    return false
  }
  try {
    if (!timingSafeEqual(sigBuf, expectedBuf)) {
      return false
    }
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString()) as { exp: number }
    if (payload.exp < Date.now()) {
      return false
    }
    return true
  }
  catch {
    return false
  }
}

function setSessionCookie(c: Context, token: string): void {
  setCookie(c, 'token', token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_DURATION_MS / 1000,
  })
}

// ── Auth middleware (protects API routes only) ──

// Paths where GET (read) requests are allowed without auth
const apiReadAuthPaths = ['/music/*', '/playlists/*', '/stats/*', '/app/*', '/openapi.json', '/docs']
// Paths that always require full authentication
const apiWriteAuthPaths = ['/auth/check', '/sync/*', '/sync-client/*']

/**
 * A device that syncs sends its own token as `Authorization: Bearer` (see
 * sync/devices.ts). One that was revoked is turned away even where a guest
 * may read, so the device learns it has to sign in again.
 */
async function checkBearer(c: Context): Promise<'none' | 'valid' | 'invalid'> {
  const header = c.req.header('authorization')
  if (!header?.startsWith('Bearer ')) {
    return 'none'
  }
  return await findDeviceByToken(header.slice('Bearer '.length).trim()) ? 'valid' : 'invalid'
}

async function readAuthMiddleware(c: any, next: any) {
  const secretKey = config.secretKey
  if (!secretKey) {
    return next()
  }

  const bearer = await checkBearer(c)
  if (bearer !== 'none') {
    return bearer === 'valid' ? next() : c.json({ message: 'Unauthorized' }, 401)
  }

  // Allow GET (read) requests without authentication (guest mode)
  if (c.req.method === 'GET') {
    return next()
  }

  // Non-GET requests require authentication
  const token = getCookie(c, 'token')
  if (!token || !verifySessionToken(token, secretKey)) {
    return c.json({ message: 'Unauthorized' }, 401)
  }

  // Sliding session: refresh cookie on each request
  const newToken = createSessionToken(secretKey)
  setSessionCookie(c, newToken)

  return next()
}

async function strictAuthMiddleware(c: any, next: any) {
  const secretKey = config.secretKey
  if (!secretKey) {
    return next()
  }

  const bearer = await checkBearer(c)
  if (bearer !== 'none') {
    return bearer === 'valid' ? next() : c.json({ message: 'Unauthorized' }, 401)
  }

  const token = getCookie(c, 'token')
  if (!token || !verifySessionToken(token, secretKey)) {
    return c.json({ message: 'Unauthorized' }, 401)
  }

  // Sliding session: refresh cookie on each request
  const newToken = createSessionToken(secretKey)
  setSessionCookie(c, newToken)

  return next()
}

// Explore and Parse (every musicdl route lives under /music/imports) answer as
// if they did not exist where the deployment leaves them out.
for (const p of ['/music/imports', '/music/imports/*']) {
  api.use(p, async (c, next) => {
    if (!config.features.explore) {
      return c.json({ message: 'Not Found' }, 404)
    }
    return next()
  })
}

for (const p of apiReadAuthPaths) {
  api.use(p, readAuthMiddleware)
}
for (const p of apiWriteAuthPaths) {
  api.use(p, strictAuthMiddleware)
}
// Signing a device in is how it gets a token; the rest of /auth/devices
// manages the signed-in devices.
// (`/auth/devices/*` matches `/auth/devices` itself too.)
api.use('/auth/devices/*', async (c, next) =>
  c.req.method === 'POST' && c.req.path.endsWith('/auth/devices') ? next() : strictAuthMiddleware(c, next))

// ── Auth routes ──

const loginSchema = z.object({
  token: z.string().min(1),
})

api.post('/auth/login', async (c) => {
  const secretKey = config.secretKey
  if (!secretKey) {
    return c.json({ message: 'Authentication is not configured on this server' }, 503)
  }

  const body = await c.req.json().catch(() => ({})) as { token?: unknown }
  const parsed = loginSchema.safeParse(body)
  if (!parsed.success) {
    return c.json({ message: 'Token is required' }, 400)
  }

  if (parsed.data.token !== secretKey) {
    return c.json({ message: 'Invalid token' }, 401)
  }

  const sessionToken = createSessionToken(secretKey)
  setSessionCookie(c, sessionToken)

  return c.json({
    message: 'Authenticated',
    expiresAt: new Date(Date.now() + SESSION_DURATION_MS).toISOString(),
  }, 200)
})

api.get('/auth/check', (c) => {
  return c.json({ authenticated: true }, 200)
})

function secretMatches(given: string, secretKey: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(secretKey)
  return a.length === b.length && timingSafeEqual(a, b)
}

const createDeviceSchema = z.object({
  token: z.string().optional(),
  name: z.string().trim().min(1).max(100),
})

// A device trades the server's SECRET_KEY for a token of its own.
api.post('/auth/devices', async (c) => {
  const parsed = createDeviceSchema.safeParse(await c.req.json().catch(() => ({})))
  if (!parsed.success) {
    return c.json({ message: 'A device name is required' }, 400)
  }
  const secretKey = config.secretKey
  if (secretKey && !secretMatches(parsed.data.token ?? '', secretKey)) {
    return c.json({ message: 'Invalid token' }, 401)
  }
  const device = await createDevice(parsed.data.name)
  return c.json({ deviceId: device.id, deviceToken: device.token }, 201)
})

api.get('/auth/devices', async (c) => {
  return c.json({ devices: await listDevices() }, 200)
})

api.delete('/auth/devices/:id', async (c) => {
  return await revokeDevice(c.req.param('id'))
    ? c.body(null, 204)
    : c.json({ message: 'No such device' }, 404)
})

const uploadMusicRoute = createRoute({
  method: 'post',
  path: '/music',
  summary: 'Upload a music file',
  request: {
    body: {
      content: {
        'multipart/form-data': {
          schema: z.object({
            file: z.any().openapi({
              type: 'string',
              format: 'binary',
              description: 'Audio file to store',
            }),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Created',
      content: {
        'application/json': {
          schema: MusicSchema,
        },
      },
    },
    400: {
      description: 'Invalid request',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(uploadMusicRoute, async (c) => {
  const formData = await c.req.formData()
  const filePart = formData.get('file')

  if (!(filePart instanceof File)) {
    return c.json({ message: 'File part is required' }, 400)
  }

  const record = await storeTrack({
    filename: filePart.name || 'audio',
    contentType: filePart.type || null,
    size: Number(filePart.size),
    body: Readable.fromWeb(filePart.stream() as unknown as ReadableStream),
  })

  return c.json(toMusicResponse(record), 201)
})

const uploadSessionParamsSchema = z.object({
  id: z.string().min(1),
})

const createUploadSessionRoute = createRoute({
  method: 'post',
  path: '/music/uploads',
  summary: 'Start a chunked music upload',
  request: {
    body: {
      content: {
        'application/json': {
          schema: z.object({
            filename: z.string(),
            contentType: z.string().nullable().optional(),
            size: z.number().int().positive(),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Upload session',
      content: {
        'application/json': {
          schema: z.object({
            id: z.string(),
            chunkSize: z.number().int(),
            chunkCount: z.number().int(),
          }),
        },
      },
    },
    400: {
      description: 'Invalid request',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    413: {
      description: 'File too large',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(createUploadSessionRoute, async (c) => {
  const { filename, contentType, size } = c.req.valid('json')
  try {
    const session = await createUploadSession({ filename, contentType: contentType ?? null, size })
    return c.json(session, 201)
  }
  catch (error) {
    if (error instanceof UploadSessionError) {
      return c.json({ message: error.message }, error.status as 400 | 413)
    }
    throw error
  }
})

const uploadChunkRoute = createRoute({
  method: 'put',
  path: '/music/uploads/{id}/chunks/{index}',
  summary: 'Upload one chunk of a chunked music upload',
  request: {
    params: uploadSessionParamsSchema.extend({
      index: z.coerce.number().int().nonnegative(),
    }),
    body: {
      content: {
        'application/octet-stream': {
          schema: z.string().openapi({ format: 'binary' }),
        },
      },
    },
  },
  responses: {
    204: {
      description: 'Chunk stored',
    },
    400: {
      description: 'Invalid chunk',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    404: {
      description: 'Upload session not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(uploadChunkRoute, async (c) => {
  const { id, index } = c.req.valid('param')
  const body = c.req.raw.body
  if (!body) {
    return c.json({ message: 'Chunk body is required' }, 400)
  }
  try {
    await writeUploadChunk(id, index, Readable.fromWeb(body as unknown as ReadableStream))
    return c.body(null, 204)
  }
  catch (error) {
    if (error instanceof UploadSessionError) {
      return c.json({ message: error.message }, error.status as 400 | 404)
    }
    throw error
  }
})

const completeUploadSessionRoute = createRoute({
  method: 'post',
  path: '/music/uploads/{id}/complete',
  summary: 'Finish a chunked music upload and store the track',
  request: {
    params: uploadSessionParamsSchema,
  },
  responses: {
    201: {
      description: 'Created',
      content: {
        'application/json': {
          schema: MusicSchema,
        },
      },
    },
    404: {
      description: 'Upload session not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    409: {
      description: 'Chunks are missing',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(completeUploadSessionRoute, async (c) => {
  const { id } = c.req.valid('param')
  try {
    const record = await completeUploadSession(id)
    return c.json(toMusicResponse(record), 201)
  }
  catch (error) {
    if (error instanceof UploadSessionError) {
      return c.json({ message: error.message }, error.status as 404 | 409)
    }
    throw error
  }
})

const abortUploadSessionRoute = createRoute({
  method: 'delete',
  path: '/music/uploads/{id}',
  summary: 'Abort a chunked music upload',
  request: {
    params: uploadSessionParamsSchema,
  },
  responses: {
    204: {
      description: 'Aborted',
    },
  },
})

api.openapi(abortUploadSessionRoute, async (c) => {
  const { id } = c.req.valid('param')
  await abortUploadSession(id)
  return c.body(null, 204)
})

const searchImportRoute = createRoute({
  method: 'post',
  path: '/music/imports/search',
  summary: 'Search tracks through musicdl',
  request: {
    body: {
      content: {
        'application/json': {
          schema: MusicDlSearchRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Search results',
      content: {
        'application/json': {
          schema: z.array(MusicDlSearchResultSchema),
        },
      },
    },
    400: {
      description: 'Invalid request',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    502: {
      description: 'musicdl failed',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    503: {
      description: 'musicdl unavailable',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(searchImportRoute, async (c) => {
  try {
    pruneExpiredMusicImportCandidates()
    const { keyword, source, limitPerSource } = c.req.valid('json')
    const results = await searchMusicDl(keyword, source, config.musicdl, limitPerSource)

    const candidateRecords = await insertMusicImportCandidates(results.map(item => ({
      source: item.display.source || source || 'UnknownSource',
      songName: item.display.songName || 'Unknown Track',
      singers: item.display.singers || 'Unknown Artist',
      album: item.display.album || 'Unknown Album',
      ext: item.display.ext || 'audio',
      fileSize: item.display.fileSize || '-',
      duration: item.display.duration || '-',
      coverUrl: item.display.coverUrl,
      downloadable: item.display.downloadable ? 1 : 0,
      songInfoJson: JSON.stringify(item.songInfo),
    })))

    return c.json(candidateRecords.map(record => ({
      id: record.id,
      songName: record.songName,
      singers: record.singers,
      album: record.album,
      source: record.source,
      sourceIdentifier: toSourceIdentifier(JSON.parse(record.songInfoJson).identifier),
      ext: record.ext,
      fileSize: record.fileSize,
      duration: record.duration,
      coverUrl: record.coverUrl,
      downloadable: Boolean(record.downloadable),
    })), 200)
  }
  catch (error) {
    if (error instanceof MusicDlUnavailableError) {
      return c.json({ message: error.message }, 503)
    }
    if (error instanceof MusicDlBridgeError) {
      return c.json({ message: error.message }, 502)
    }
    throw error
  }
})

const parseUrlImportRoute = createRoute({
  method: 'post',
  path: '/music/imports/parse-url',
  summary: 'Resolve a Bilibili or Youtube URL into an importable candidate',
  request: {
    body: {
      content: {
        'application/json': {
          schema: MusicDlParseUrlRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Parsed result',
      content: {
        'application/json': {
          schema: MusicDlSearchResultSchema,
        },
      },
    },
    400: {
      description: 'Invalid URL',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    502: {
      description: 'musicdl failed',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    503: {
      description: 'musicdl unavailable',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(parseUrlImportRoute, async (c) => {
  try {
    pruneExpiredMusicImportCandidates()
    const { url } = c.req.valid('json')
    const item = await resolveMusicUrl(url, config.musicdl)

    const [record] = await insertMusicImportCandidates([{
      source: item.display.source || 'UnknownSource',
      songName: item.display.songName || 'Unknown Track',
      singers: item.display.singers || 'Unknown Artist',
      album: item.display.album || 'Unknown Album',
      ext: item.display.ext || 'audio',
      fileSize: item.display.fileSize || '-',
      duration: item.display.duration || '-',
      coverUrl: item.display.coverUrl,
      downloadable: item.display.downloadable ? 1 : 0,
      songInfoJson: JSON.stringify(item.songInfo),
    }])

    return c.json({
      id: record.id,
      songName: record.songName,
      singers: record.singers,
      album: record.album,
      source: record.source,
      sourceIdentifier: toSourceIdentifier(JSON.parse(record.songInfoJson).identifier),
      ext: record.ext,
      fileSize: record.fileSize,
      duration: record.duration,
      coverUrl: record.coverUrl,
      downloadable: Boolean(record.downloadable),
    }, 200)
  }
  catch (error) {
    if (error instanceof MusicDlUnavailableError) {
      return c.json({ message: error.message }, 503)
    }
    if (error instanceof MusicDlBridgeError) {
      return c.json({ message: error.message }, 400)
    }
    throw error
  }
})

const createImportJobRoute = createRoute({
  method: 'post',
  path: '/music/imports',
  summary: 'Create an asynchronous import job through musicdl',
  request: {
    body: {
      content: {
        'application/json': {
          schema: MusicDlImportRequestSchema,
        },
      },
    },
  },
  responses: {
    202: {
      description: 'Accepted',
      content: {
        'application/json': {
          schema: MusicImportJobSchema,
        },
      },
    },
    400: {
      description: 'Invalid request',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    404: {
      description: 'Search result not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    502: {
      description: 'musicdl failed',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    503: {
      description: 'musicdl unavailable',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(createImportJobRoute, async (c) => {
  try {
    pruneExpiredMusicImportCandidates()
    const { resultId } = c.req.valid('json')
    const candidate = await getMusicImportCandidateById(resultId)

    if (!candidate) {
      return c.json({ message: 'Import result expired. Please search again.' }, 404)
    }

    if (!candidate.downloadable) {
      return c.json({ message: 'This track is not downloadable.' }, 400)
    }

    const resolvedSongInfo = await resolveMusicDlSongInfo(JSON.parse(candidate.songInfoJson), config.musicdl)
    const job = await createMusicImportJobFromCandidate(candidate, {
      source: resolvedSongInfo.source ?? candidate.source,
      songName: resolvedSongInfo.song_name ?? candidate.songName,
      singers: resolvedSongInfo.singers ?? candidate.singers,
      songInfoJson: JSON.stringify(resolvedSongInfo),
    })
    return c.json(toMusicImportJobResponse(job), 202)
  }
  catch (error) {
    if (error instanceof MusicDlUnavailableError) {
      return c.json({ message: error.message }, 503)
    }
    if (error instanceof MusicDlBridgeError) {
      return c.json({ message: error.message }, 502)
    }
    throw error
  }
})

const getImportJobRoute = createRoute({
  method: 'get',
  path: '/music/imports/{id}',
  summary: 'Get an import job status',
  request: {
    params: z.object({
      id: z.string().min(1),
    }),
  },
  responses: {
    200: {
      description: 'Job status',
      content: {
        'application/json': {
          schema: MusicImportJobSchema,
        },
      },
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(getImportJobRoute, async (c) => {
  const { id } = c.req.valid('param')
  const job = await getMusicImportJobById(id)

  if (!job) {
    return c.json({ message: 'Import job not found' }, 404)
  }

  return c.json(toMusicImportJobResponse(job), 200)
})

const listMusicRoute = createRoute({
  method: 'get',
  path: '/music',
  summary: 'List uploaded music metadata',
  request: {
    query: z.object({
      order: z.enum(['default', 'manual']).optional(),
    }),
  },
  responses: {
    200: {
      description: 'List of music files',
      content: {
        'application/json': {
          schema: z.array(MusicSchema),
        },
      },
    },
  },
})

api.openapi(listMusicRoute, async (c) => {
  const order = c.req.valid('query').order
  const items = await listTracks(order)
  const playlistMap = await listAllTrackPlaylistPairs()
  return c.json(items.map(item => toMusicResponse(item, playlistMap.get(item.id) ?? [])))
})

const playlistParamsSchema = z.object({
  id: z.string().min(1),
})

const playlistTrackParamsSchema = z.object({
  id: z.string().min(1),
  trackId: z.string().min(1),
})

const listPlaylistsRoute = createRoute({
  method: 'get',
  path: '/playlists',
  summary: 'List playlists',
  responses: {
    200: {
      description: 'List of playlists',
      content: {
        'application/json': {
          schema: z.array(PlaylistSchema),
        },
      },
    },
  },
})

api.openapi(listPlaylistsRoute, async (c) => {
  const playlists = await listPlaylists()
  return c.json(playlists.map(item => toPlaylistSummaryResponse(item)), 200)
})

const createPlaylistRoute = createRoute({
  method: 'post',
  path: '/playlists',
  summary: 'Create a playlist',
  request: {
    body: {
      content: {
        'application/json': {
          schema: PlaylistInputSchema,
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Created',
      content: {
        'application/json': {
          schema: PlaylistDetailSchema,
        },
      },
    },
  },
})

api.openapi(createPlaylistRoute, async (c) => {
  const body = c.req.valid('json')
  const playlist = await createPlaylist({
    name: body.name,
    description: body.description?.trim() || null,
  })
  return c.json(await toPlaylistDetailResponse(playlist, []), 201)
})

const getPlaylistRoute = createRoute({
  method: 'get',
  path: '/playlists/{id}',
  summary: 'Get a playlist',
  request: {
    params: playlistParamsSchema,
  },
  responses: {
    200: {
      description: 'Playlist detail',
      content: {
        'application/json': {
          schema: PlaylistDetailSchema,
        },
      },
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(getPlaylistRoute, async (c) => {
  const { id } = c.req.valid('param')
  const playlist = await getPlaylistById(id)

  if (!playlist) {
    return c.json({ message: 'Playlist not found' }, 404)
  }

  return c.json(await toPlaylistDetailResponse(playlist, await getPlaylistTracks(id)), 200)
})

const updatePlaylistRoute = createRoute({
  method: 'patch',
  path: '/playlists/{id}',
  summary: 'Update a playlist',
  request: {
    params: playlistParamsSchema,
    body: {
      content: {
        'application/json': {
          schema: PlaylistInputSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Updated',
      content: {
        'application/json': {
          schema: PlaylistDetailSchema,
        },
      },
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(updatePlaylistRoute, async (c) => {
  const { id } = c.req.valid('param')
  const body = c.req.valid('json')
  const playlist = await getPlaylistById(id)

  if (!playlist) {
    return c.json({ message: 'Playlist not found' }, 404)
  }

  await updatePlaylist(id, {
    name: body.name,
    description: body.description?.trim() || null,
  })

  const updated = await getPlaylistById(id)
  if (!updated) {
    return c.json({ message: 'Playlist not found' }, 404)
  }

  return c.json(await toPlaylistDetailResponse(updated, await getPlaylistTracks(id)), 200)
})

const deletePlaylistRoute = createRoute({
  method: 'delete',
  path: '/playlists/{id}',
  summary: 'Delete a playlist',
  request: {
    params: playlistParamsSchema,
  },
  responses: {
    204: {
      description: 'Deleted',
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(deletePlaylistRoute, async (c) => {
  const { id } = c.req.valid('param')
  const playlist = await getPlaylistById(id)

  if (!playlist) {
    return c.json({ message: 'Playlist not found' }, 404)
  }

  deletePlaylist(id)
  return c.newResponse(null, 204)
})

const addPlaylistTrackRoute = createRoute({
  method: 'post',
  path: '/playlists/{id}/tracks',
  summary: 'Add a track to a playlist',
  request: {
    params: playlistParamsSchema,
    body: {
      content: {
        'application/json': {
          schema: PlaylistTrackInputSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Updated playlist',
      content: {
        'application/json': {
          schema: PlaylistDetailSchema,
        },
      },
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    409: {
      description: 'Track already exists in playlist',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(addPlaylistTrackRoute, async (c) => {
  const { id } = c.req.valid('param')
  const { trackId } = c.req.valid('json')
  const playlist = await getPlaylistById(id)

  if (!playlist) {
    return c.json({ message: 'Playlist not found' }, 404)
  }

  const track = await getTrackById(trackId)
  if (!track) {
    return c.json({ message: 'Music not found' }, 404)
  }

  try {
    await addTrackToPlaylist(id, trackId)
  }
  catch (error) {
    if (error instanceof Error && error.message === 'Track already exists in playlist') {
      return c.json({ message: error.message }, 409)
    }
    throw error
  }

  const updated = await getPlaylistById(id)
  if (!updated) {
    return c.json({ message: 'Playlist not found' }, 404)
  }

  return c.json(await toPlaylistDetailResponse(updated, await getPlaylistTracks(id)), 200)
})

const reorderPlaylistTracksRoute = createRoute({
  method: 'patch',
  path: '/playlists/{id}/tracks/reorder',
  summary: 'Reorder playlist tracks',
  request: {
    params: playlistParamsSchema,
    body: {
      content: {
        'application/json': {
          schema: PlaylistReorderRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Updated playlist',
      content: {
        'application/json': {
          schema: PlaylistDetailSchema,
        },
      },
    },
    400: {
      description: 'Invalid order',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(reorderPlaylistTracksRoute, async (c) => {
  const { id } = c.req.valid('param')
  const { trackIds } = c.req.valid('json')
  const playlist = await getPlaylistById(id)

  if (!playlist) {
    return c.json({ message: 'Playlist not found' }, 404)
  }

  const normalizedTrackIds = [...new Set(trackIds)]
  const currentTrackIds = await getPlaylistTrackIds(id)

  if (normalizedTrackIds.length !== trackIds.length) {
    return c.json({ message: 'Track order contains duplicate ids' }, 400)
  }

  if (normalizedTrackIds.length !== currentTrackIds.length) {
    return c.json({ message: 'Track order does not match playlist contents' }, 400)
  }

  const currentTrackIdSet = new Set(currentTrackIds)
  if (normalizedTrackIds.some(trackId => !currentTrackIdSet.has(trackId))) {
    return c.json({ message: 'Track order does not match playlist contents' }, 400)
  }

  await reorderPlaylistTracks(id, normalizedTrackIds)

  const updated = await getPlaylistById(id)
  if (!updated) {
    return c.json({ message: 'Playlist not found' }, 404)
  }

  return c.json(await toPlaylistDetailResponse(updated, await getPlaylistTracks(id)), 200)
})

const removePlaylistTrackRoute = createRoute({
  method: 'delete',
  path: '/playlists/{id}/tracks/{trackId}',
  summary: 'Remove a track from a playlist',
  request: {
    params: playlistTrackParamsSchema,
  },
  responses: {
    200: {
      description: 'Updated playlist',
      content: {
        'application/json': {
          schema: PlaylistDetailSchema,
        },
      },
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(removePlaylistTrackRoute, async (c) => {
  const { id, trackId } = c.req.valid('param')
  const playlist = await getPlaylistById(id)

  if (!playlist) {
    return c.json({ message: 'Playlist not found' }, 404)
  }

  const removed = await removeTrackFromPlaylist(id, trackId)
  if (!removed) {
    return c.json({ message: 'Track not found in playlist' }, 404)
  }

  const updated = await getPlaylistById(id)
  if (!updated) {
    return c.json({ message: 'Playlist not found' }, 404)
  }

  return c.json(await toPlaylistDetailResponse(updated, await getPlaylistTracks(id)), 200)
})

const downloadRoute = createRoute({
  method: 'get',
  path: '/music/{id}/download',
  summary: 'Download a music file by id',
  request: {
    params: z.object({
      id: z.string().min(1),
    }),
  },
  responses: {
    200: {
      description: 'Audio stream',
      content: {
        'application/octet-stream': {
          schema: z.string().openapi({ format: 'binary' }),
        },
      },
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

const coverRoute = createRoute({
  method: 'get',
  path: '/music/{id}/cover',
  summary: 'Get a track cover by id',
  request: {
    params: z.object({
      id: z.string().min(1),
    }),
  },
  responses: {
    200: {
      description: 'Cover image',
      content: {
        'image/*': {
          schema: z.string().openapi({ format: 'binary' }),
        },
      },
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

const coverThumbRoute = createRoute({
  method: 'get',
  path: '/music/{id}/cover/thumb',
  summary: 'Get a track cover thumbnail by id',
  request: {
    params: z.object({
      id: z.string().min(1),
    }),
  },
  responses: {
    200: {
      description: 'Cover thumbnail image',
      content: {
        'image/*': {
          schema: z.string().openapi({ format: 'binary' }),
        },
      },
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

const coverMaskRoute = createRoute({
  method: 'get',
  path: '/music/{id}/cover/mask',
  summary: 'Get a generated foreground mask for a track cover',
  request: {
    params: z.object({
      id: z.string().min(1),
    }),
  },
  responses: {
    200: {
      description: 'Cover mask image',
      content: {
        'image/png': {
          schema: z.string().openapi({ format: 'binary' }),
        },
      },
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

function buildContentDisposition(filename: string): string {
  const fallback = filename
    .replaceAll(/[^\u0020-\u007E]/g, '_')
    .replaceAll(/["\\]/g, '_')
    .trim() || 'download'
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`
}

function toSourceIdentifier(identifier: unknown): string | null {
  if (identifier === null || identifier === undefined) {
    return null
  }
  const value = String(identifier).trim()
  return value || null
}

api.openapi(coverRoute, async (c) => {
  const { id } = c.req.valid('param')
  const record = await getTrackById(id)

  if (!record || !record.coverStorageKey || !record.coverStorageBackend) {
    return c.json({ message: 'Cover not found' }, 404)
  }

  const object = await getStoredTrackCover(record)
  const webStream = Readable.toWeb(object.body) as unknown as globalThis.ReadableStream

  return new Response(webStream, {
    status: 200,
    headers: {
      'Content-Type': object.contentType ?? record.coverContentType ?? 'image/jpeg',
      'Cache-Control': 'public, max-age=3600',
    },
  })
})

api.openapi(coverThumbRoute, async (c) => {
  const { id } = c.req.valid('param')
  const record = await getTrackById(id)

  if (!record || !record.coverStorageKey || !record.coverStorageBackend) {
    return c.json({ message: 'Cover not found' }, 404)
  }

  const object = await getStoredTrackCover(record, 'thumb')
  const webStream = Readable.toWeb(object.body) as unknown as globalThis.ReadableStream

  return new Response(webStream, {
    status: 200,
    headers: {
      'Content-Type': object.contentType ?? record.coverThumbContentType ?? record.coverContentType ?? 'image/webp',
      'Cache-Control': 'public, max-age=3600',
    },
  })
})

api.openapi(coverMaskRoute, async (c) => {
  const { id } = c.req.valid('param')
  const record = await getTrackById(id)

  if (!record || !record.coverStorageKey || !record.coverStorageBackend) {
    return c.json({ message: 'Cover not found' }, 404)
  }

  try {
    const buffer = await readStoredTrackCoverMaskBuffer(record)
    const body = new Blob([
      new Uint8Array(buffer),
    ], { type: 'image/png' })

    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'image/png',
        'Cache-Control': 'public, max-age=3600',
      },
    })
  }
  catch (error) {
    if (isStorageObjectMissingError(error)) {
      return c.json({ message: 'Cover mask not found' }, 404)
    }
    throw error
  }
})

const RubySegmentSchema = z.object({
  text: z.string(),
  ruby: z.string().optional(),
  explicit: z.boolean().optional().openapi({ description: 'The reading was set by hand rather than analyzed' }),
}).openapi('RubySegment')

const LyricsFuriganaSchema = z.object({
  lines: z.record(z.string(), z.array(RubySegmentSchema)).openapi({
    description: 'Furigana segments keyed by cue id',
    example: { c0: [{ text: '外', ruby: 'そと' }, { text: 'を' }, { text: '見', ruby: 'み' }, { text: 'る' }] },
  }),
}).openapi('LyricsFurigana')

const trackParamsSchema = z.object({
  id: z.string().min(1),
})

const trackNotFoundResponse = {
  description: 'Not found',
  content: {
    'application/json': {
      schema: ErrorSchema,
    },
  },
}

const lyricsFuriganaRoute = createRoute({
  method: 'get',
  path: '/music/{id}/lyrics/furigana',
  summary: 'Annotate the Japanese lines of a track\'s lyrics with furigana',
  request: {
    params: trackParamsSchema,
  },
  responses: {
    200: {
      description: 'Furigana for each Japanese lyric line',
      content: {
        'application/json': {
          schema: LyricsFuriganaSchema,
        },
      },
    },
    404: trackNotFoundResponse,
  },
})

api.openapi(lyricsFuriganaRoute, async (c) => {
  const { id } = c.req.valid('param')
  const record = await getTrackById(id)
  if (!record) {
    return c.json({ message: 'Music not found' }, 404)
  }
  const doc = readLyricsDoc(record)
  return c.json({ lines: doc ? await annotateLyricsFurigana(doc) : {} }, 200)
})

const LyricsSchema = z.object({
  doc: z.union([LyricsDocSchema, z.null()]),
}).openapi('Lyrics')

const getLyricsRoute = createRoute({
  method: 'get',
  path: '/music/{id}/lyrics',
  summary: 'Get a track\'s lyrics as a structured document',
  request: {
    params: trackParamsSchema,
  },
  responses: {
    200: {
      description: 'The lyrics document, or null when the track has no lyrics',
      content: {
        'application/json': {
          schema: LyricsSchema,
        },
      },
    },
    404: trackNotFoundResponse,
  },
})

api.openapi(getLyricsRoute, async (c) => {
  const { id } = c.req.valid('param')
  const record = await getTrackById(id)
  if (!record) {
    return c.json({ message: 'Music not found' }, 404)
  }
  return c.json({ doc: readLyricsDoc(record) }, 200)
})

const exportLyricsTtmlRoute = createRoute({
  method: 'get',
  path: '/music/{id}/lyrics/ttml',
  summary: 'Download a track\'s lyrics as Apple Music / AMLL style TTML',
  request: {
    params: trackParamsSchema,
  },
  responses: {
    200: {
      description: 'TTML document',
      content: {
        'application/ttml+xml': {
          schema: z.string(),
        },
      },
    },
    404: {
      description: 'Not found, or the track has no lyrics',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(exportLyricsTtmlRoute, async (c) => {
  const { id } = c.req.valid('param')
  const record = await getTrackById(id)
  if (!record) {
    return c.json({ message: 'Music not found' }, 404)
  }
  const doc = readLyricsDoc(record)
  if (!doc) {
    return c.json({ message: 'Lyrics not found' }, 404)
  }
  const name = (record.title || record.filename.replace(/\.[^.]+$/, '')).trim() || 'lyrics'
  return c.body(lyricsDocToTtml(doc, record), 200, {
    'Content-Type': 'application/ttml+xml; charset=utf-8',
    'Content-Disposition': buildContentDisposition(`${name}.ttml`),
  })
})

const putLyricsRoute = createRoute({
  method: 'put',
  path: '/music/{id}/lyrics',
  summary: 'Replace a track\'s lyrics document',
  description: 'The track\'s `lyrics` text becomes the document\'s LRC rendering.',
  request: {
    params: trackParamsSchema,
    body: {
      content: {
        'application/json': {
          schema: LyricsSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Updated',
      content: {
        'application/json': {
          schema: MusicSchema,
        },
      },
    },
    400: {
      description: 'Invalid lyrics document',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    404: trackNotFoundResponse,
  },
})

api.openapi(putLyricsRoute, async (c) => {
  const { id } = c.req.valid('param')
  const { doc } = c.req.valid('json')
  const problem = doc ? validateLyricsDoc(doc) : null
  if (problem) {
    return c.json({ message: problem }, 400)
  }
  if (!await getTrackById(id)) {
    return c.json({ message: 'Music not found' }, 404)
  }
  await updateTrackLyrics(id, lyricsColumnsFromDoc(doc))
  const updated = await loadMusicResponse(id)
  if (!updated) {
    return c.json({ message: 'Music not found' }, 404)
  }
  return c.json(updated, 200)
})

// Analyses are ~100 KB to 1 MB; the cap only keeps a bad client from filling storage.
const MAX_VOCALS_BYTES = 8 * 1024 * 1024

/** Reads a request body into memory, or returns null once it passes `maxBytes`. */
async function readBodyUpTo(request: Request, maxBytes: number): Promise<Buffer | null> {
  const declared = Number(request.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    return null
  }
  if (!request.body) {
    return Buffer.alloc(0)
  }
  // Content-Length can be absent (chunked) or wrong, so the bytes are counted as they arrive.
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of request.body as unknown as AsyncIterable<Uint8Array>) {
    total += chunk.byteLength
    if (total > maxBytes) {
      return null
    }
    chunks.push(Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

const vocalsTooLargeResponse = {
  description: `Larger than ${MAX_VOCALS_BYTES} bytes`,
  content: {
    'application/json': {
      schema: ErrorSchema,
    },
  },
}

const getVocalsRoute = createRoute({
  method: 'get',
  path: '/music/{id}/vocals',
  summary: 'Get a track\'s stored vocal analysis',
  description: 'An opaque blob written by the client; the server does not read it.',
  request: {
    params: trackParamsSchema,
  },
  responses: {
    200: {
      description: 'Vocal analysis',
      content: {
        'application/octet-stream': {
          schema: z.string().openapi({ format: 'binary' }),
        },
      },
    },
    304: {
      description: 'Unchanged since the ETag in If-None-Match',
    },
    404: {
      description: 'Not found, or the track has no vocal analysis',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(getVocalsRoute, async (c) => {
  const { id } = c.req.valid('param')
  const record = await getTrackById(id)
  if (!record) {
    return c.json({ message: 'Music not found' }, 404)
  }
  if (!record.vocalsStorageKey) {
    return c.json({ message: 'Vocals not found' }, 404)
  }

  const etag = `"${record.vocalsUpdatedAt ?? 0}"`
  // The blob can be replaced under the same URL, so caches must revalidate each time.
  const cacheHeaders = { 'ETag': etag, 'Cache-Control': 'no-cache' }
  if (c.req.header('if-none-match') === etag) {
    return new Response(null, { status: 304, headers: cacheHeaders })
  }

  try {
    const buffer = await readStoredTrackVocalsBuffer(record)
    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        ...cacheHeaders,
        'Content-Type': 'application/octet-stream',
        'Content-Length': `${buffer.byteLength}`,
      },
    })
  }
  catch (error) {
    if (isStorageObjectMissingError(error)) {
      return c.json({ message: 'Vocals not found' }, 404)
    }
    throw error
  }
})

const getWaveformRoute = createRoute({
  method: 'get',
  path: '/music/{id}/waveform',
  summary: 'Get a track\'s waveform',
  description: `The track's loudness along its length for drawing a progress bar: one byte per level (currently ${WAVEFORM_BUCKETS} of them), each from 0 (silent) to 255 (the track's loud passages), evenly spaced in time. The levels of a track only change when the way they are measured does, which the version counts: a response to \`v=${WAVEFORM_VERSION}\` may be cached for good, any other is to be revalidated.`,
  request: {
    params: trackParamsSchema,
    query: z.object({
      v: z.coerce.number().int().optional().openapi({
        example: WAVEFORM_VERSION,
        description: 'The measurement version the client expects. It does not select the levels; it only makes the response cacheable when it is the current one.',
      }),
    }),
  },
  responses: {
    200: {
      description: 'Waveform levels',
      content: {
        'application/octet-stream': {
          schema: z.string().openapi({ format: 'binary' }),
        },
      },
    },
    404: {
      description: 'Not found, or the track has no waveform',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(getWaveformRoute, async (c) => {
  const { id } = c.req.valid('param')
  const { v } = c.req.valid('query')
  const stored = await getTrackWaveform(id)
  const levels = decodeWaveform(stored ?? null)
  if (!levels) {
    // A waveform can still be added later (backfill:waveforms), so its absence must not be cached.
    return c.json({ message: stored === undefined ? 'Music not found' : 'Waveform not found' }, 404, { 'Cache-Control': 'no-store' })
  }
  return new Response(levels, {
    status: 200,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': `${levels.byteLength}`,
      // A track's audio is never replaced, so its levels stay as they are until
      // the measurement changes, and then clients ask under the next version.
      // A URL without the current version would outlive that change in a
      // cache, so it is not to be reused without asking.
      'Cache-Control': v === WAVEFORM_VERSION ? 'public, max-age=31536000, immutable' : 'no-cache',
    },
  })
})

const putVocalsRoute = createRoute({
  method: 'put',
  path: '/music/{id}/vocals',
  summary: 'Store a track\'s vocal analysis, replacing any previous one',
  request: {
    params: trackParamsSchema,
    body: {
      content: {
        'application/octet-stream': {
          schema: z.string().openapi({ format: 'binary' }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Stored',
      content: {
        'application/json': {
          schema: MusicSchema,
        },
      },
    },
    400: {
      description: 'Empty body',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    404: trackNotFoundResponse,
    413: vocalsTooLargeResponse,
  },
})

api.openapi(putVocalsRoute, async (c) => {
  const { id } = c.req.valid('param')
  const record = await getTrackById(id)
  if (!record) {
    return c.json({ message: 'Music not found' }, 404)
  }
  const body = await readBodyUpTo(c.req.raw, MAX_VOCALS_BYTES)
  if (!body) {
    return c.json({ message: `Vocal analysis must be at most ${MAX_VOCALS_BYTES} bytes` }, 413)
  }
  if (body.byteLength === 0) {
    return c.json({ message: 'Vocal analysis body is required' }, 400)
  }

  const stored = await storeTrackVocals({ trackId: id, body })
  await updateTrackVocals(id, stored)
  // Only differs from the new object when the storage backend changed since the last upload.
  await deleteTrackVocals(record, stored)

  const updated = await loadMusicResponse(id)
  if (!updated) {
    return c.json({ message: 'Music not found' }, 404)
  }
  return c.json(updated, 200)
})

const deleteVocalsRoute = createRoute({
  method: 'delete',
  path: '/music/{id}/vocals',
  summary: 'Remove a track\'s vocal analysis',
  request: {
    params: trackParamsSchema,
  },
  responses: {
    204: {
      description: 'Deleted, or there was none',
    },
    404: trackNotFoundResponse,
  },
})

api.openapi(deleteVocalsRoute, async (c) => {
  const { id } = c.req.valid('param')
  const record = await getTrackById(id)
  if (!record) {
    return c.json({ message: 'Music not found' }, 404)
  }
  if (record.vocalsStorageKey) {
    await updateTrackVocals(id, { backend: null, key: null, sha256: null })
    await deleteTrackVocals(record)
  }
  return c.body(null, 204)
})

api.openapi(downloadRoute, async (c) => {
  const { id } = c.req.valid('param')
  const record = await getTrackById(id)

  if (!record) {
    return c.json({ message: 'Music not found' }, 404)
  }

  const rangeHeader = c.req.header('range') ?? null
  const range = parseRangeHeader(rangeHeader, record.size)
  if (rangeHeader && !range) {
    return new Response('Requested Range Not Satisfiable', {
      status: 416,
      headers: {
        'Content-Range': `bytes */${record.size}`,
        'Accept-Ranges': 'bytes',
      },
    })
  }

  const object = await getStoredTrack(record, range ?? undefined)
  const webStream = Readable.toWeb(object.body) as unknown as globalThis.ReadableStream
  noteTrackPlayed(record)

  const headers: Record<string, string> = {
    'Content-Type': record.contentType ?? 'application/octet-stream',
    'Content-Disposition': buildContentDisposition(record.filename),
    'Accept-Ranges': 'bytes',
  }

  if (range) {
    headers['Content-Range'] = `bytes ${range.start}-${range.end}/${record.size}`
    headers['Content-Length'] = `${object.contentLength}`
    return new Response(webStream, {
      status: 206,
      headers,
    })
  }

  headers['Content-Length'] = record.size.toString()

  return new Response(webStream, {
    status: 200,
    headers,
  })
})

const deleteRoute = createRoute({
  method: 'delete',
  path: '/music/{id}',
  summary: 'Delete a music file',
  request: {
    params: z.object({
      id: z.string().min(1),
    }),
  },
  responses: {
    204: {
      description: 'Deleted',
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(deleteRoute, async (c) => {
  const { id } = c.req.valid('param')
  const record = await getTrackById(id)

  if (!record) {
    return c.json({ message: 'Music not found' }, 404)
  }

  await deleteStoredTrack(record)
  await removeTrackFromAllPlaylists(id)
  await deletePlayEventsForTrack(id)
  await deleteTrackRecord(id)

  return c.newResponse(null, 204)
})

const updateMusicRoute = createRoute({
  method: 'patch',
  path: '/music/{id}',
  summary: 'Update editable track metadata (title/artists/album/source/lyrics)',
  request: {
    params: z.object({
      id: z.string().min(1),
    }),
    body: {
      content: {
        'application/json': {
          schema: UpdateMusicRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Updated',
      content: {
        'application/json': {
          schema: MusicSchema,
        },
      },
    },
    400: {
      description: 'Invalid TTML lyrics',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(updateMusicRoute, async (c) => {
  const { id } = c.req.valid('param')
  const record = await getTrackById(id)
  if (!record) {
    return c.json({ message: 'Music not found' }, 404)
  }
  const patch = c.req.valid('json')
  // Text unchanged from what is stored, as when the editor resaves other fields, keeps the document.
  let lyrics: LyricsColumns = { lyrics: record.lyrics, lyricsDoc: record.lyricsDoc }
  if (patch.lyrics !== undefined && patch.lyrics !== record.lyrics) {
    try {
      lyrics = lyricsColumnsFromEdit(patch.lyrics, record)
    }
    catch (error) {
      if (error instanceof TtmlParseError) {
        return c.json({ message: `Invalid TTML: ${error.message}` }, 400)
      }
      throw error
    }
  }
  await updateTrackEditableMetadata(id, {
    title: patch.title === undefined ? record.title : patch.title,
    artists: patch.artists === undefined ? record.artists : patch.artists,
    album: patch.album === undefined ? record.album : patch.album,
    source: patch.source === undefined ? record.source : patch.source,
    ...lyrics,
  })
  const updated = await loadMusicResponse(id)
  if (!updated) {
    return c.json({ message: 'Music not found' }, 404)
  }
  return c.json(updated, 200)
})

const MusicReorderRequestSchema = z.object({
  orderedIds: z.array(z.string().min(1)).max(20_000),
}).openapi('MusicReorderRequest')

const reorderMusicRoute = createRoute({
  method: 'patch',
  path: '/music/reorder',
  summary: 'Reorder tracks in the library (manual sort order)',
  request: {
    body: {
      content: {
        'application/json': {
          schema: MusicReorderRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Order updated',
      content: {
        'application/json': {
          schema: z.array(MusicSchema),
        },
      },
    },
    400: {
      description: 'Invalid order',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(reorderMusicRoute, async (c) => {
  const { orderedIds } = c.req.valid('json')

  const existingTracks = await listTracks('manual')
  const existingIds = new Set(existingTracks.map(t => t.id))

  if (orderedIds.length !== existingIds.size || orderedIds.some(id => !existingIds.has(id))) {
    return c.json({ message: 'Track order does not match library contents' }, 400)
  }

  await reorderTracks(orderedIds)
  const playlistMap = await listAllTrackPlaylistPairs()
  return c.json(existingTracks.map(item => toMusicResponse(item, playlistMap.get(item.id) ?? [])), 200)
})

const updateCoverRoute = createRoute({
  method: 'post',
  path: '/music/{id}/cover',
  summary: 'Upload a new cover image for a track',
  request: {
    params: z.object({
      id: z.string().min(1),
    }),
    body: {
      content: {
        'multipart/form-data': {
          schema: z.object({
            file: z.any().openapi({
              type: 'string',
              format: 'binary',
              description: 'Cover image file',
            }),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Updated',
      content: {
        'application/json': {
          schema: MusicSchema,
        },
      },
    },
    400: {
      description: 'Invalid request',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(updateCoverRoute, async (c) => {
  const { id } = c.req.valid('param')
  const record = await getTrackById(id)
  if (!record) {
    return c.json({ message: 'Music not found' }, 404)
  }
  const formData = await c.req.formData()
  const filePart = formData.get('file')
  if (!(filePart instanceof File)) {
    return c.json({ message: 'File part is required' }, 400)
  }
  const buffer = new Uint8Array(await filePart.arrayBuffer())
  const storedCover = await storeTrackCover({
    trackId: id,
    body: buffer,
  })
  await updateTrackCover(id, {
    backend: storedCover.cover.backend,
    key: storedCover.cover.key,
    contentType: storedCover.cover.contentType,
    sha256: storedCover.cover.sha256,
    thumbBackend: storedCover.thumb.backend,
    thumbKey: storedCover.thumb.key,
    thumbContentType: storedCover.thumb.contentType,
    thumbSha256: storedCover.thumb.sha256,
    thumbhash: storedCover.thumbhash,
  })
  // The old mask matched the old cover; the worker generates a new one.
  await deleteTrackCoverExcept(record, [
    storedCover.cover,
    storedCover.thumb,
  ])
  const updated = await loadMusicResponse(id)
  if (!updated) {
    return c.json({ message: 'Music not found' }, 404)
  }
  return c.json(updated, 200)
})

const deleteCoverRoute = createRoute({
  method: 'delete',
  path: '/music/{id}/cover',
  summary: 'Remove a track cover',
  request: {
    params: z.object({
      id: z.string().min(1),
    }),
  },
  responses: {
    200: {
      description: 'Updated',
      content: {
        'application/json': {
          schema: MusicSchema,
        },
      },
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(deleteCoverRoute, async (c) => {
  const { id } = c.req.valid('param')
  const record = await getTrackById(id)
  if (!record) {
    return c.json({ message: 'Music not found' }, 404)
  }
  if (record.coverStorageKey && record.coverStorageBackend) {
    await deleteTrackCover(record)
    await updateTrackCover(id, {
      backend: null,
      key: null,
      contentType: null,
      sha256: null,
      thumbBackend: null,
      thumbKey: null,
      thumbContentType: null,
      thumbSha256: null,
      thumbhash: null,
    })
  }
  const updated = await loadMusicResponse(id)
  if (!updated) {
    return c.json({ message: 'Music not found' }, 404)
  }
  return c.json(updated, 200)
})

const getAppConfigRoute = createRoute({
  method: 'get',
  path: '/app/config',
  summary: 'Get non-sensitive runtime configuration',
  responses: {
    200: {
      description: 'Runtime configuration',
      content: {
        'application/json': {
          schema: AppConfigSchema,
        },
      },
    },
  },
})

api.openapi(getAppConfigRoute, (c) => {
  return c.json(toAppConfigResponse(), 200)
})

const updateAppConfigRoute = createRoute({
  method: 'patch',
  path: '/app/config',
  summary: 'Update project environment overrides',
  request: {
    body: {
      content: {
        'application/json': {
          schema: AppConfigUpdateSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Updated runtime configuration',
      content: {
        'application/json': {
          schema: AppConfigUpdateResponseSchema,
        },
      },
    },
    400: {
      description: 'Invalid configuration',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(updateAppConfigRoute, async (c) => {
  const update = c.req.valid('json')
  const overrides = toConfigOverrides(update)
  const candidatePersistedSource = readPersistedConfigSource()
  applyConfigOverrides(candidatePersistedSource, overrides)
  const candidateSource = mergeConfigSources(env, candidatePersistedSource, pickSecretConfigSource(env))

  let nextConfig: typeof config
  try {
    nextConfig = loadConfig(candidateSource)
  }
  catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid configuration'
    return c.json({ message }, 400)
  }

  await writePersistedConfigOverrides(overrides)
  applyLiveConfig(nextConfig)

  return c.json({
    config: toAppConfigResponse(nextConfig),
    restartRequired: requiresRestart(overrides),
  }, 200)
})

// ── Listening statistics ──

const PlayEventRequestSchema = z.object({
  sessionId: z.string().uuid().openapi({ description: 'Client-generated id of this listening session; repeated reports update the same session' }),
  startedAt: z.string().datetime().openapi({ example: '2024-01-03T21:15:00.000Z' }),
  listenedSeconds: z.number().nonnegative().max(86_400).openapi({ example: 95.4, description: 'Seconds actually heard in this session (paused time and seeked-over ranges excluded)' }),
  durationSeconds: z.number().nonnegative().max(86_400).nullable().optional(),
  status: z.enum(['playing', 'ended', 'skipped', 'stopped']).openapi({
    description: '`playing` is a progress checkpoint; `ended` (played to the end), `skipped` (user moved on) and `stopped` (page closed) finalize the session',
  }),
}).openapi('PlayEventRequest')

const PlayEventResponseSchema = z.object({
  counted: z.boolean().openapi({ description: 'Whether this session counts as a play' }),
  finalized: z.boolean(),
}).openapi('PlayEventResponse')

const recordPlayRoute = createRoute({
  method: 'post',
  path: '/music/{id}/plays',
  summary: 'Report listening progress for a track',
  description: 'A session counts as a play once min(240s, max(30s, 50% of duration), 80% of duration) has actually been heard. Requires a session when auth is enabled; guest listening is not recorded.',
  request: {
    params: z.object({
      id: z.string().min(1),
    }),
    body: {
      content: {
        'application/json': {
          schema: PlayEventRequestSchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Recorded',
      content: {
        'application/json': {
          schema: PlayEventResponseSchema,
        },
      },
    },
    404: {
      description: 'Not found',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
    409: {
      description: 'Session belongs to another track',
      content: {
        'application/json': {
          schema: ErrorSchema,
        },
      },
    },
  },
})

api.openapi(recordPlayRoute, async (c) => {
  const { id } = c.req.valid('param')
  const body = c.req.valid('json')
  const track = await getTrackById(id)
  if (!track) {
    return c.json({ message: 'Music not found' }, 404)
  }

  try {
    const result = await recordPlayEvent({
      sessionId: body.sessionId,
      track,
      startedAt: Date.parse(body.startedAt),
      listenedSeconds: body.listenedSeconds,
      durationSeconds: body.durationSeconds ?? null,
      status: body.status,
    })
    return c.json(result, 200)
  }
  catch (error) {
    if (error instanceof PlaySessionConflictError) {
      return c.json({ message: error.message }, 409)
    }
    throw error
  }
})

const ListeningStatsSchema = z.object({
  totals: z.object({
    playCount: z.number().int().nonnegative(),
    skipCount: z.number().int().nonnegative(),
    listenedSeconds: z.number().int().nonnegative(),
    playedTrackCount: z.number().int().nonnegative(),
    trackCount: z.number().int().nonnegative(),
  }),
  period: z.object({
    days: z.number().int().positive(),
    playCount: z.number().int().nonnegative(),
    listenedSeconds: z.number().int().nonnegative(),
  }),
  daily: z.array(z.object({
    date: z.string().openapi({ example: '2024-01-03', description: 'Local calendar day (per tzOffsetMinutes)' }),
    playCount: z.number().int().nonnegative(),
    listenedSeconds: z.number().int().nonnegative(),
  })),
  topTracks: z.array(z.object({
    track: MusicSchema,
    playCount: z.number().int().nonnegative(),
    listenedSeconds: z.number().int().nonnegative(),
  })),
  recentPlays: z.array(z.object({
    track: MusicSchema,
    playedAt: z.string().datetime(),
    listenedSeconds: z.number().int().nonnegative(),
    completed: z.boolean(),
  })),
}).openapi('ListeningStats')

const listeningStatsRoute = createRoute({
  method: 'get',
  path: '/stats',
  summary: 'Listening statistics: totals, per-day history, top and recent tracks',
  request: {
    query: z.object({
      days: z.coerce.number().int().min(1).max(365).optional().openapi({ example: 30 }),
      tzOffsetMinutes: z.coerce.number().int().min(-840).max(840).optional().openapi({ example: -540, description: 'Client Date#getTimezoneOffset()' }),
      limit: z.coerce.number().int().min(1).max(50).optional().openapi({ example: 10 }),
    }),
  },
  responses: {
    200: {
      description: 'Listening statistics',
      content: {
        'application/json': {
          schema: ListeningStatsSchema,
        },
      },
    },
  },
})

api.openapi(listeningStatsRoute, async (c) => {
  const query = c.req.valid('query')
  const stats = await getListeningStats({
    days: query.days ?? 30,
    tzOffsetMinutes: query.tzOffsetMinutes ?? 0,
    limit: query.limit ?? 10,
  })
  const trackIds = [...new Set([...stats.topTracks, ...stats.recentPlays].map(item => item.track.id))]
  const playlistMap = await getPlaylistIdsForTracks(trackIds)

  return c.json({
    totals: stats.totals,
    period: stats.period,
    daily: stats.daily,
    topTracks: stats.topTracks.map(item => ({
      track: toMusicResponse(item.track, playlistMap.get(item.track.id) ?? []),
      playCount: item.playCount,
      listenedSeconds: item.listenedSeconds,
    })),
    recentPlays: stats.recentPlays.map(item => ({
      track: toMusicResponse(item.track, playlistMap.get(item.track.id) ?? []),
      playedAt: new Date(item.playedAt).toISOString(),
      listenedSeconds: item.listenedSeconds,
      completed: item.completed,
    })),
  }, 200)
})

// ── OpenAPI document and reference page ──
// Part of `api` itself, so they are served wherever it is mounted, under the
// same access rules as its other routes.

// Sync between a server and the devices that keep a copy of its library.
api.route('/sync', syncApi)
api.route('/sync-client', syncClientApi)

api.doc31('/openapi.json', {
  openapi: '3.1.0',
  info: {
    title: 'Audoria API',
    version: '1.0.0',
  },
})

api.get('/docs', Scalar({
  // Relative to the page, and so to wherever the API is mounted.
  url: 'openapi.json',
  pageTitle: 'Audoria API Reference',
}))

export { api }

export { config } from './config.js'
