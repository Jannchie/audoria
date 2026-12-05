import type { MusicDlSource, MusicDlUrlSource } from './musicSources.js'
import path from 'node:path'
import { env } from 'node:process'
import { musicDlSources, musicDlUrlSources } from './musicSources.js'

let projectRootDir = '.'
let mkdirSync: ((path: string, options?: any) => void) | undefined
let readFileSync: ((path: string, encoding?: any) => string) | undefined
let loadEnv: ((options?: any) => any) | undefined
try {
  const { mkdirSync: fsMkdirSync, readFileSync: fsReadFileSync } = await import('node:fs')
  mkdirSync = fsMkdirSync
  readFileSync = fsReadFileSync
  if (typeof import.meta.url === 'string' && import.meta.url) {
    const { fileURLToPath } = await import('node:url')
    const __filename = fileURLToPath(import.meta.url)
    const __dirname = path.dirname(__filename)
    projectRootDir = path.resolve(__dirname, '../..')
  }
  const { config: dotenvConfig } = await import('dotenv')
  loadEnv = dotenvConfig
}
catch {
  // Node filesystem or dotenv bootstrap failed
}
export const projectRootEnvPath = path.resolve(projectRootDir, '.env')

// An embedding host (the desktop app) hands over its whole configuration in the
// environment and sets AUDORIA_LOAD_DOTENV=false, so a checkout's .env, which
// may point at a real bucket, never leaks into it. The .env is read before the
// paths below so it can set AUDORIA_DATA_DIR too.
if (env.AUDORIA_LOAD_DOTENV !== 'false') {
  try {
    loadEnv?.({ path: projectRootEnvPath })
  }
  catch {
    // dotenv bootstrap failed
  }
}

// Everything the server writes lives here unless configured otherwise: the
// database, fs storage, settings, secrets and downloaded models.
export const appDataDir = env.AUDORIA_DATA_DIR
  ? path.resolve(env.AUDORIA_DATA_DIR)
  : path.resolve(projectRootDir, 'api/data')
export const appConfigJsonPath = path.resolve(appDataDir, 'app-config.json')
export const secretsJsonPath = path.resolve(appDataDir, 'secrets.json')

export type ConfigSource = Record<string, string | undefined>

/**
 * Where a stored file lives. `remote`, on a device that syncs, is a file only
 * its server has, named by its hash; it is fetched from there when read.
 */
export type StorageBackend = 's3' | 'fs' | 'remote'

export const aiProviderDefinitions = {
  openai: { apiKeyEnvName: 'OPENAI_API_KEY', defaultModel: 'gpt-5.4-mini' },
  anthropic: { apiKeyEnvName: 'ANTHROPIC_API_KEY', defaultModel: 'claude-sonnet-4-20250514' },
  google: { apiKeyEnvName: 'GOOGLE_API_KEY', defaultModel: 'gemini-2.5-flash' },
  groq: { apiKeyEnvName: 'GROQ_API_KEY', defaultModel: 'llama-3.3-70b-versatile' },
  openrouter: { apiKeyEnvName: 'OPENROUTER_API_KEY', defaultModel: 'openai/gpt-4o' },
  together: { apiKeyEnvName: 'TOGETHER_API_KEY', defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
  deepseek: { apiKeyEnvName: 'DEEPSEEK_API_KEY', defaultModel: 'deepseek-v4-flash' },
} as const

export type AiProvider = keyof typeof aiProviderDefinitions

export const aiProviderApiKeyEnvNames = Object.fromEntries(
  Object.entries(aiProviderDefinitions).map(([key, def]) => [key, def.apiKeyEnvName]),
) as Record<AiProvider, string>

export const secretConfigKeys = new Set([
  'S3_ACCESS_KEY_ID',
  'S3_SECRET_ACCESS_KEY',
  'D1_API_TOKEN',
  ...Object.values(aiProviderDefinitions).map(def => def.apiKeyEnvName),
])

export interface S3Config {
  bucket: string
  endpoint?: string
  region: string
  accessKeyId: string
  secretAccessKey: string
  forcePathStyle: boolean
}

export interface FsStorageConfig {
  rootDir: string
}

export interface D1HttpConfig {
  accountId: string
  databaseId: string
  apiToken: string
  apiBaseUrl: string
}

export interface MusicDlRuntimeConfig {
  searchTimeoutMs: number
  downloadTimeoutMs: number
  sources: readonly MusicDlSource[]
  urlSources: readonly MusicDlUrlSource[]
}

export interface MusicDlConfig {
  searchTimeoutMs?: number
  downloadTimeoutMs?: number
  sources?: readonly MusicDlSource[]
  urlSources?: readonly MusicDlUrlSource[]
}

export interface AiProviderConfig {
  apiKeyEnvName: string
  apiKey?: string
  defaultModel?: string
  baseUrl?: string
}

export interface AiConfig {
  defaultProvider: AiProvider
  providers: Record<string, AiProviderConfig>
}

export interface AppConfig {
  port: number
  dbPath: string
  dbType: 'sqlite' | 'd1'
  d1?: D1HttpConfig
  storage: {
    backend: StorageBackend
    s3?: S3Config
    fs?: FsStorageConfig
  }
  ai: AiConfig
  musicdl: MusicDlRuntimeConfig
  importCandidateTtlMs: number
  importWorkerPollMs: number
  /** The token that signs in on a server (AUTH_MODE=secret). Always null on the desktop. */
  secretKey: string | null
  auth: AuthConfig
  features: AppFeatures
  /** The server this library syncs with, on a device that syncs; null elsewhere. */
  sync: SyncConfig | null
  /**
   * The address people reach the server at (PUBLIC_URL), such as
   * https://music.example.com. OAuth names it to AI tools that connect (see
   * mcp/oauth.ts); unset, it is read from the request's forwarded headers.
   */
  publicUrl: string | null
}

export interface SyncConfig {
  /** The server's origin, such as https://music.example.com. */
  origin: string
  /** This device's token on that server (see sync/devices.ts). */
  token: string
}

function loadSyncConfig(source: ConfigSource): SyncConfig | null {
  const origin = source.AUDORIA_SYNC_ORIGIN?.trim()
  const token = source.AUDORIA_SYNC_TOKEN?.trim()
  if (!origin || !token) {
    return null
  }
  return { origin: new URL(origin).origin, token }
}

/**
 * How requests prove who they are.
 *
 * - `secret`: a self-hosted server. Signing in with SECRET_KEY sets a session
 *   cookie that writes need; reads are open. Without SECRET_KEY nothing is
 *   checked.
 * - `desktop`: the API embedded in the desktop app, listening on loopback.
 *   Every request must carry the launch token, which only the app's main
 *   process knows, and be addressed to a loopback host, so neither another
 *   local program nor a web page (by DNS rebinding) can reach the library.
 */
export interface AuthConfig {
  mode: 'secret' | 'desktop'
  /** Expected in the X-Audoria-Launch header. Set only in `desktop` mode. */
  launchToken: string | null
}

const minLaunchTokenLength = 32

function loadAuthConfig(source: ConfigSource): AuthConfig {
  const mode = source.AUTH_MODE?.trim() || 'secret'
  if (mode === 'secret') {
    return { mode, launchToken: null }
  }
  if (mode !== 'desktop') {
    throw new Error(`Unsupported AUTH_MODE: ${mode}`)
  }
  const launchToken = source.AUDORIA_LAUNCH_TOKEN?.trim() ?? ''
  if (launchToken.length < minLaunchTokenLength) {
    throw new Error(`AUTH_MODE=desktop needs AUDORIA_LAUNCH_TOKEN of at least ${minLaunchTokenLength} characters`)
  }
  return { mode, launchToken }
}

/**
 * Parts of the server a deployment can leave out. Both default to on, which is
 * what a self-hosted server runs; the desktop app turns them off.
 */
export interface AppFeatures {
  /** Finding and importing music from third-party sources (musicdl): Explore and Parse. */
  explore: boolean
  /** The cover foreground mask, which needs the onnxruntime model. */
  coverMask: boolean
}

function readFlagEnv(source: ConfigSource, key: string, fallback: boolean): boolean {
  const raw = source[key]?.trim().toLowerCase()
  if (!raw) {
    return fallback
  }
  if (raw === 'true' || raw === '1') {
    return true
  }
  if (raw === 'false' || raw === '0') {
    return false
  }
  throw new Error(`${key} must be true or false`)
}

function requireEnv(source: ConfigSource, key: string): string {
  const value = source[key]
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`)
  }
  return value
}

function resolveProjectPath(value: string): string {
  return path.isAbsolute(value) ? value : path.resolve(projectRootDir, value)
}

function tryMkdirSync(targetPath: string): void {
  try {
    mkdirSync?.(targetPath, { recursive: true })
  }
  catch {
    // Ignore optional directory bootstrap failures
  }
}

function readCsvEnv<T extends string>(
  source: ConfigSource,
  key: string,
  availableValues: readonly T[],
  fallback: readonly T[],
): T[] {
  const raw = source[key]
  if (!raw) {
    return [...fallback]
  }

  const values = raw
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)

  if (values.length === 0) {
    throw new Error(`${key} must include at least one value`)
  }

  const invalidValues = values.filter(value => !availableValues.includes(value as T))
  if (invalidValues.length > 0) {
    throw new Error(`Unsupported ${key}: ${invalidValues.join(', ')}`)
  }

  return [...new Set(values)] as T[]
}

function detectS3ForcePathStyle(endpoint: string): boolean {
  try {
    const url = new URL(endpoint)
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)) {
      return true
    }
    if (url.port) {
      return true
    }
    return false
  }
  catch {
    return true
  }
}

function loadStorageConfig(source: ConfigSource): AppConfig['storage'] {
  const backendValue = source.STORAGE_BACKEND ?? 's3'
  if (backendValue !== 's3' && backendValue !== 'fs') {
    throw new Error(`Unsupported STORAGE_BACKEND: ${backendValue}`)
  }

  if (backendValue === 'fs') {
    const rootDir = source.STORAGE_FS_ROOT ? resolveProjectPath(source.STORAGE_FS_ROOT) : path.join(appDataDir, 'storage')
    tryMkdirSync(rootDir)
    return {
      backend: 'fs',
      fs: { rootDir },
    }
  }

  const s3Endpoint = source.S3_ENDPOINT
  const forcePathStyle = s3Endpoint ? detectS3ForcePathStyle(s3Endpoint) : true

  return {
    backend: 's3',
    s3: {
      bucket: requireEnv(source, 'S3_BUCKET'),
      endpoint: s3Endpoint,
      region: source.S3_REGION ?? 'us-east-1',
      accessKeyId: requireEnv(source, 'S3_ACCESS_KEY_ID'),
      secretAccessKey: requireEnv(source, 'S3_SECRET_ACCESS_KEY'),
      forcePathStyle,
    },
  }
}

function loadD1Config(source: ConfigSource): D1HttpConfig | undefined {
  if (source.DB_TYPE !== 'd1') {
    return undefined
  }

  return {
    accountId: requireEnv(source, 'D1_ACCOUNT_ID'),
    databaseId: requireEnv(source, 'D1_DATABASE_ID'),
    apiToken: requireEnv(source, 'D1_API_TOKEN'),
    apiBaseUrl: source.D1_API_BASE_URL?.trim() || 'https://api.cloudflare.com/client/v4',
  }
}

function loadMusicDlConfig(source: ConfigSource): MusicDlRuntimeConfig {
  return {
    searchTimeoutMs: Number(source.MUSICDL_SEARCH_TIMEOUT_MS ?? '30000'),
    downloadTimeoutMs: Number(source.MUSICDL_DOWNLOAD_TIMEOUT_MS ?? '180000'),
    sources: readCsvEnv(source, 'MUSICDL_SOURCES', musicDlSources, musicDlSources),
    urlSources: readCsvEnv(source, 'MUSICDL_URL_SOURCES', musicDlUrlSources, musicDlUrlSources),
  }
}

function loadAiConfig(source: ConfigSource): AiConfig {
  const defaultProvider = (source.AI_DEFAULT_PROVIDER?.trim() || 'openai') as AiProvider
  const providers: Record<string, AiProviderConfig> = {}

  for (const [provider, def] of Object.entries(aiProviderDefinitions)) {
    const key = source[def.apiKeyEnvName]?.trim()
    const modelKey = `AI_${provider.toUpperCase()}_DEFAULT_MODEL`
    const model = source[modelKey]?.trim() || def.defaultModel
    providers[provider] = {
      apiKeyEnvName: def.apiKeyEnvName,
      apiKey: key || undefined,
      defaultModel: model,
    }
  }

  return {
    defaultProvider,
    providers,
  }
}

function readJsonStringMap(filePath: string): ConfigSource {
  let raw = ''
  try {
    raw = readFileSync?.(filePath, 'utf8') ?? ''
  }
  catch {
    // readFileSync may be unavailable or file may not exist
    return {}
  }

  if (!raw.trim()) {
    return {}
  }

  const parsed = JSON.parse(raw) as unknown
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid config file: ${filePath}`)
  }

  const source: ConfigSource = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== 'string') {
      throw new TypeError(`Invalid config value for ${key} in ${filePath}`)
    }
    source[key] = value
  }
  return source
}

export function pickSecretConfigSource(source: ConfigSource): ConfigSource {
  const secrets: ConfigSource = {}
  for (const key of secretConfigKeys) {
    const value = source[key]
    if (value?.trim()) {
      secrets[key] = value
    }
  }
  return secrets
}

export function readPersistedConfigSource(): ConfigSource {
  return {
    ...readJsonStringMap(appConfigJsonPath),
    ...readJsonStringMap(secretsJsonPath),
  }
}

export function mergeConfigSources(...sources: ConfigSource[]): ConfigSource {
  const merged: ConfigSource = {}
  for (const source of sources) {
    for (const [key, value] of Object.entries(source)) {
      if (value?.trim()) {
        merged[key] = value
      }
    }
  }
  return merged
}

export function readEffectiveConfigSource(source: ConfigSource = env): ConfigSource {
  return mergeConfigSources(
    source,
    readPersistedConfigSource(),
    pickSecretConfigSource(source),
  )
}

export function loadConfig(source: ConfigSource = readEffectiveConfigSource()): AppConfig {
  const dbType = source.DB_TYPE === 'd1' ? 'd1' : 'sqlite'
  const dbPath = source.DB_PATH ? resolveProjectPath(source.DB_PATH) : path.join(appDataDir, 'audoria.sqlite')
  const d1 = loadD1Config(source)
  const auth = loadAuthConfig(source)
  if (dbType === 'sqlite') {
    tryMkdirSync(path.dirname(dbPath))
  }

  return {
    port: Number(source.PORT ?? '8787'),
    dbPath,
    dbType,
    d1,
    storage: loadStorageConfig(source),
    ai: loadAiConfig(source),
    musicdl: loadMusicDlConfig(source),
    importCandidateTtlMs: Number(source.IMPORT_CANDIDATE_TTL_MS ?? 30 * 60 * 1000),
    importWorkerPollMs: Number(source.IMPORT_WORKER_POLL_MS ?? 3000),
    secretKey: auth.mode === 'secret' ? source.SECRET_KEY?.trim() || null : null,
    auth,
    features: {
      explore: readFlagEnv(source, 'FEATURE_EXPLORE', true),
      coverMask: readFlagEnv(source, 'FEATURE_COVER_MASK', true),
    },
    sync: loadSyncConfig(source),
    publicUrl: source.PUBLIC_URL?.trim() ? new URL(source.PUBLIC_URL.trim()).origin : null,
  }
}

export const config = loadConfig()
