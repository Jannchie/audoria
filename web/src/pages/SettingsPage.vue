<script setup lang="ts">
import type { MusicDlSource } from '../api/types.gen'
import type { AppConfigUpdate, MusicDlUrlSource } from '../composables/useAppConfig'
import type { LocalePreference } from '../i18n/locales'
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { aiToolLinks, useAiToolsAvailableQuery } from '../composables/useAiTools'
import { useAppConfigQuery, useUpdateAppConfig } from '../composables/useAppConfig'
import { useAppScroll } from '../composables/useAppScroll'
import { useAuth } from '../composables/useAuth'
import { useDesktopLibrary } from '../composables/useDesktopLibrary'
import { useSettings } from '../composables/useSettings'
import { isLocalDesktop, useCacheQuery, useRevokeDevice, useRunSync, useServerDevicesQuery, useSetCacheLimit, useSyncStatusQuery } from '../composables/useSync'
import { useToast } from '../composables/useToast'
import { coverEffectDefinitions } from '../constants/coverEffects'
import { localeLabels } from '../i18n/locales'
import { formatBytes } from '../utils/audio'
import { formatRelativeTime } from '../utils/listeningFormat'
import { getSourceDisplay } from '../utils/source'

interface ProviderFormEntry {
  apiKey: string
  removeApiKey: boolean
  defaultModel: string
  baseUrl: string
}

interface RuntimeForm {
  dbPath: string
  storageBackend: 'fs' | 's3'
  fsRootDir: string
  s3Bucket: string
  s3Endpoint: string
  s3Region: string
  s3AccessKeyId: string
  s3SecretAccessKey: string
  defaultProvider: string
  providers: Record<string, ProviderFormEntry>
  sources: MusicDlSource[]
  urlSources: MusicDlUrlSource[]
  searchTimeoutMs: number
  downloadTimeoutMs: number
  candidateTtlMs: number
  workerPollMs: number
}

type SettingsSection = 'runtime' | 'appearance'
type ExpandedProvider = string | null

const allMusicSources: MusicDlSource[] = [
  'NeteaseMusicClient',
  'QQMusicClient',
  'KuwoMusicClient',
  'MiguMusicClient',
  'JamendoMusicClient',
]

const allUrlSources: MusicDlUrlSource[] = ['Bilibili', 'Youtube']

const knownProviders: Array<{ key: string, label: string, defaultModel: string, defaultBaseUrl: string }> = [
  { key: 'openai', label: 'OpenAI', defaultModel: 'gpt-5.4-mini', defaultBaseUrl: 'https://api.openai.com/v1' },
  { key: 'anthropic', label: 'Anthropic', defaultModel: 'claude-sonnet-4-20250514', defaultBaseUrl: 'https://api.anthropic.com/v1' },
  { key: 'google', label: 'Google (Gemini)', defaultModel: 'gemini-2.5-flash', defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta' },
  { key: 'groq', label: 'Groq', defaultModel: 'llama-3.3-70b-versatile', defaultBaseUrl: 'https://api.groq.com/openai/v1' },
  { key: 'openrouter', label: 'OpenRouter', defaultModel: 'openai/gpt-4o', defaultBaseUrl: 'https://openrouter.ai/api/v1' },
  { key: 'together', label: 'Together AI', defaultModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', defaultBaseUrl: 'https://api.together.xyz/v1' },
  { key: 'deepseek', label: 'DeepSeek', defaultModel: 'deepseek-v4-flash', defaultBaseUrl: 'https://api.deepseek.com/v1' },
]

const { t, locale } = useI18n()
const {
  localePreference,
  effectiveLocale,
  coverEffect,
  coverEffectEnabled,
  setLocalePreference,
  setCoverEffect,
  setCoverEffectEnabled,
} = useSettings()
const { isGuest } = useAuth()
const { scrollToTop } = useAppScroll()

const languageOptions = computed<Array<{ value: LocalePreference, label: string, hint?: string }>>(() => [
  {
    value: 'system',
    label: t('settings.language.followSystem'),
    hint: t('settings.language.currentValue', { language: localeLabels[effectiveLocale.value] }),
  },
  {
    value: 'en-US',
    label: localeLabels['en-US'],
  },
  {
    value: 'zh-CN',
    label: localeLabels['zh-CN'],
  },
])

const coverEffectOptions = computed(() => coverEffectDefinitions.map(definition => ({
  value: definition.value,
  label: t(`settings.coverEffect.options.${definition.value}`),
})))

const appConfigQuery = useAppConfigQuery()
const updateAppConfig = useUpdateAppConfig()

const appConfig = computed(() => appConfigQuery.data.value)
const appConfigLoading = computed(() => appConfigQuery.isPending.value)
const appConfigFailed = computed(() => appConfigQuery.isError.value)

function createDefaultProviders(): Record<string, ProviderFormEntry> {
  const entries: Record<string, ProviderFormEntry> = {}
  for (const p of knownProviders) {
    entries[p.key] = {
      apiKey: '',
      removeApiKey: false,
      defaultModel: p.defaultModel,
      baseUrl: p.defaultBaseUrl,
    }
  }
  return entries
}

const runtimeForm = reactive<RuntimeForm>({
  dbPath: '',
  storageBackend: 's3',
  fsRootDir: '',
  s3Bucket: '',
  s3Endpoint: '',
  s3Region: 'us-east-1',
  s3AccessKeyId: '',
  s3SecretAccessKey: '',
  defaultProvider: 'openai',
  providers: createDefaultProviders(),
  sources: [...allMusicSources],
  urlSources: [...allUrlSources],
  searchTimeoutMs: 30_000,
  downloadTimeoutMs: 180_000,
  candidateTtlMs: 1_800_000,
  workerPollMs: 3000,
})

const runtimeSaveError = ref('')
const runtimeSaveSucceeded = ref(false)
const runtimeRestartRequired = ref(false)
// The runtime settings configure a server. The desktop app's own library
// service is configured by the app itself, so there they are left out (and,
// as for a guest, so is the switch between sections).
const desktopLibrary = useDesktopLibrary()
const showsRuntime = computed(() => !isGuest.value && !isLocalDesktop)
const activeSection = ref<SettingsSection>(showsRuntime.value ? 'runtime' : 'appearance')

// ── Sync: the desktop app's side, and a server's signed-in devices ──
const GB = 1024 ** 3
const cacheLimitOptions = [2, 5, 10, 20, 50]
const syncStatusQuery = useSyncStatusQuery()
const cacheQuery = useCacheQuery()
const runSync = useRunSync()
const setCacheLimit = useSetCacheLimit()
const syncStatus = computed(() => syncStatusQuery.data.value ?? null)
const syncNeedsAttention = computed(() => syncStatus.value?.phase === 'unauthorized' || syncStatus.value?.phase === 'error')
const syncStatusText = computed(() => {
  const status = syncStatus.value
  if (!status) {
    return ''
  }
  const parts = [t(`desktop.sync.phases.${status.phase}`)]
  if (status.lastSyncedAt && status.phase !== 'syncing') {
    parts.push(t('desktop.sync.lastSynced', { time: formatRelativeTime(new Date(status.lastSyncedAt).toISOString(), locale.value) }))
  }
  if (status.pending > 0) {
    parts.push(t('desktop.sync.pending', { n: status.pending }))
  }
  return parts.join(' · ')
})
const cacheLimitGb = computed(() => Math.round((cacheQuery.data.value?.limitBytes ?? 10 * GB) / GB))
const cacheUsageText = computed(() => {
  const cache = cacheQuery.data.value
  return cache ? t('desktop.sync.cacheUsage', { cached: formatBytes(cache.cachedBytes), pinned: formatBytes(cache.pinnedBytes) }) : ''
})
// A signed-in visitor of a server's own pages sees the devices syncing with it.
const devicesQuery = useServerDevicesQuery(() => !isLocalDesktop && !isGuest.value)
const devices = computed(() => devicesQuery.data.value ?? [])
const revokeDevice = useRevokeDevice()

// ── AI tools: a server's MCP endpoint, offered to the signed-in owner ──
const aiToolsQuery = useAiToolsAvailableQuery(() => !isLocalDesktop && !isGuest.value)
const aiTools = computed(() => aiToolsQuery.data.value ? aiToolLinks(globalThis.location.origin) : null)
const toast = useToast()

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    toast.show({ message: t('common.actions.copied'), icon: 'i-jannchie-copy-check', tone: 'success' })
  }
  catch {
    toast.show({ message: t('common.actions.failed'), icon: 'i-jannchie-alert-circle', tone: 'danger' })
  }
}

function deviceLastSeen(lastSeenAt: number | null): string {
  return lastSeenAt
    ? t('desktop.sync.lastSeen', { time: formatRelativeTime(new Date(lastSeenAt).toISOString(), locale.value) })
    : t('desktop.sync.neverSeen')
}
const expandedProvider = ref<ExpandedProvider>(null)

// Switch to runtime section if user authenticates while on this page
watch(showsRuntime, (now) => {
  if (now && activeSection.value !== 'runtime') {
    activeSection.value = 'runtime'
  }
})

// A section is a view of its own: it opens at its top. Done before the DOM
// changes, so the header's scroll-driven hairline is reset while the panel can
// still scroll (a short section leaves nothing to scroll back from).
watch(activeSection, () => scrollToTop(), { flush: 'sync' })

watch(appConfig, (config) => {
  if (!config) {
    return
  }

  runtimeForm.dbPath = config.metadata.dbPath
  runtimeForm.sources = [...config.musicdl.sources]
  runtimeForm.urlSources = [...config.musicdl.urlSources]
  runtimeForm.searchTimeoutMs = config.musicdl.searchTimeoutMs
  runtimeForm.downloadTimeoutMs = config.musicdl.downloadTimeoutMs
  runtimeForm.candidateTtlMs = config.imports.candidateTtlMs
  runtimeForm.workerPollMs = config.imports.workerPollMs

  runtimeForm.storageBackend = config.storage.backend
  if (config.storage.backend === 'fs') {
    runtimeForm.fsRootDir = config.storage.rootDir
  }
  else {
    runtimeForm.s3Bucket = config.storage.bucket
    runtimeForm.s3Endpoint = config.storage.endpoint ?? ''
    runtimeForm.s3Region = config.storage.region
  }

  runtimeForm.s3AccessKeyId = ''
  runtimeForm.s3SecretAccessKey = ''

  runtimeForm.defaultProvider = config.ai.defaultProvider
  for (const p of knownProviders) {
    const providerConfig = config.ai.providers[p.key]
    if (providerConfig && runtimeForm.providers[p.key]) {
      runtimeForm.providers[p.key].apiKey = ''
      runtimeForm.providers[p.key].removeApiKey = false
      runtimeForm.providers[p.key].defaultModel = providerConfig.defaultModel ?? p.defaultModel
      runtimeForm.providers[p.key].baseUrl = providerConfig.baseUrl ?? p.defaultBaseUrl
    }
  }
}, { immediate: true })

const credentialStatus = computed(() => {
  const storage = appConfig.value?.storage
  if (!storage || storage.backend !== 's3') {
    return ''
  }
  return storage.accessKeyConfigured && storage.secretKeyConfigured
    ? t('settings.runtime.credentials.configured')
    : t('settings.runtime.credentials.missing')
})

function getProviderStatus(providerKey: string): { configured: boolean, source: 'environment' | 'settings' | null, removePending: boolean } {
  const config = appConfig.value?.ai.providers[providerKey]
  if (!config) {
    return { configured: false, source: null, removePending: false }
  }
  const entry = runtimeForm.providers[providerKey]
  return {
    configured: config.apiKeyConfigured,
    source: config.apiKeySource,
    removePending: entry?.removeApiKey ?? false,
  }
}

const providerEnvNames: Record<string, string> = {
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  google: 'GOOGLE_API_KEY',
  groq: 'GROQ_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  together: 'TOGETHER_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
}

function getProviderEnvName(providerKey: string): string {
  return providerEnvNames[providerKey] ?? `${providerKey.toUpperCase()}_API_KEY`
}

const runtimeSaveDisabled = computed(() => {
  return updateAppConfig.isPending.value
    || runtimeForm.sources.length === 0
    || runtimeForm.urlSources.length === 0
})
const runtimeSaving = computed(() => updateAppConfig.isPending.value)

function isMusicSourceSelected(source: MusicDlSource): boolean {
  return runtimeForm.sources.includes(source)
}

function isUrlSourceSelected(source: MusicDlUrlSource): boolean {
  return runtimeForm.urlSources.includes(source)
}

async function saveSourceConfig(previousSources: MusicDlSource[], previousUrlSources: MusicDlUrlSource[]): Promise<void> {
  runtimeSaveError.value = ''
  runtimeSaveSucceeded.value = false
  runtimeRestartRequired.value = false
  try {
    const result = await updateAppConfig.mutateAsync({
      musicdl: {
        sources: runtimeForm.sources,
        urlSources: runtimeForm.urlSources,
      },
    })
    runtimeSaveSucceeded.value = true
    runtimeRestartRequired.value = result.restartRequired
  }
  catch (error) {
    runtimeForm.sources = previousSources
    runtimeForm.urlSources = previousUrlSources
    runtimeSaveError.value = error instanceof Error ? error.message : t('settings.runtime.save.failed')
  }
}

async function toggleMusicSource(source: MusicDlSource): Promise<void> {
  const previousSources = [...runtimeForm.sources]
  const previousUrlSources = [...runtimeForm.urlSources]
  if (runtimeForm.sources.includes(source)) {
    if (runtimeForm.sources.length > 1) {
      runtimeForm.sources = runtimeForm.sources.filter(item => item !== source)
      await saveSourceConfig(previousSources, previousUrlSources)
    }
    return
  }
  runtimeForm.sources = [...runtimeForm.sources, source]
  await saveSourceConfig(previousSources, previousUrlSources)
}

async function toggleUrlSource(source: MusicDlUrlSource): Promise<void> {
  const previousSources = [...runtimeForm.sources]
  const previousUrlSources = [...runtimeForm.urlSources]
  if (runtimeForm.urlSources.includes(source)) {
    if (runtimeForm.urlSources.length > 1) {
      runtimeForm.urlSources = runtimeForm.urlSources.filter(item => item !== source)
      await saveSourceConfig(previousSources, previousUrlSources)
    }
    return
  }
  runtimeForm.urlSources = [...runtimeForm.urlSources, source]
  await saveSourceConfig(previousSources, previousUrlSources)
}

function positiveInteger(value: number): number {
  return Math.max(1, Math.floor(Number(value) || 1))
}

function toggleProviderKeyRemoval(providerKey: string): void {
  const entry = runtimeForm.providers[providerKey]
  if (!entry) {
    return
  }
  entry.removeApiKey = !entry.removeApiKey
  if (entry.removeApiKey) {
    entry.apiKey = ''
  }
}

function buildRuntimeUpdate(): AppConfigUpdate {
  const providers: Record<string, { apiKey?: string, removeApiKey?: boolean, defaultModel?: string, baseUrl?: string | null }> = {}
  for (const p of knownProviders) {
    const entry = runtimeForm.providers[p.key]
    if (!entry) {
      continue
    }
    const update: { apiKey?: string, removeApiKey?: boolean, defaultModel?: string, baseUrl?: string | null } = {}
    if (entry.apiKey.trim()) {
      update.apiKey = entry.apiKey.trim()
    }
    if (entry.removeApiKey) {
      update.removeApiKey = true
    }
    if (entry.defaultModel !== p.defaultModel) {
      update.defaultModel = entry.defaultModel.trim()
    }
    if (entry.baseUrl !== p.defaultBaseUrl) {
      update.baseUrl = entry.baseUrl.trim() || null
    }
    if (Object.keys(update).length > 0) {
      providers[p.key] = update
    }
  }

  return {
    metadata: {
      dbPath: runtimeForm.dbPath.trim(),
    },
    storage: runtimeForm.storageBackend === 'fs'
      ? {
          backend: 'fs',
          rootDir: runtimeForm.fsRootDir.trim(),
        }
      : {
          backend: 's3',
          bucket: runtimeForm.s3Bucket.trim(),
          endpoint: runtimeForm.s3Endpoint.trim() || null,
          region: runtimeForm.s3Region.trim(),
          accessKeyId: runtimeForm.s3AccessKeyId.trim() || undefined,
          secretAccessKey: runtimeForm.s3SecretAccessKey.trim() || undefined,
        },
    ai: {
      defaultProvider: runtimeForm.defaultProvider === 'openai' ? undefined : runtimeForm.defaultProvider,
      providers: Object.keys(providers).length > 0 ? providers : undefined,
    },
    musicdl: {
      sources: runtimeForm.sources,
      urlSources: runtimeForm.urlSources,
      searchTimeoutMs: positiveInteger(runtimeForm.searchTimeoutMs),
      downloadTimeoutMs: positiveInteger(runtimeForm.downloadTimeoutMs),
    },
    imports: {
      candidateTtlMs: positiveInteger(runtimeForm.candidateTtlMs),
      workerPollMs: positiveInteger(runtimeForm.workerPollMs),
    },
  }
}

async function saveRuntimeConfig(): Promise<void> {
  runtimeSaveError.value = ''
  runtimeSaveSucceeded.value = false
  runtimeRestartRequired.value = false
  try {
    const result = await updateAppConfig.mutateAsync(buildRuntimeUpdate())
    runtimeSaveSucceeded.value = true
    runtimeRestartRequired.value = result.restartRequired
  }
  catch (error) {
    runtimeSaveError.value = error instanceof Error ? error.message : t('settings.runtime.save.failed')
  }
}

const activeLanguageHint = computed(() => {
  return languageOptions.value.find(option => option.value === localePreference.value)?.hint
    ?? `${t('settings.language.effectiveLocale')}: ${localeLabels[effectiveLocale.value]}`
})
</script>

<template>
  <div class="page page--narrow">
    <header class="page-header">
      <div class="page-header__title">
        <h1 class="page-title">
          {{ t('settings.title') }}
        </h1>
      </div>
      <!-- A guest has one section only, so there is nothing to switch. -->
      <div
        v-if="showsRuntime"
        class="page-header__actions"
      >
        <div
          class="segmented"
          role="group"
          :aria-label="t('settings.sections.label')"
        >
          <button
            type="button"
            class="segmented__option"
            :aria-pressed="activeSection === 'runtime'"
            @click="activeSection = 'runtime'"
          >
            {{ t('settings.groups.runtime') }}
          </button>
          <button
            type="button"
            class="segmented__option"
            :aria-pressed="activeSection === 'appearance'"
            @click="activeSection = 'appearance'"
          >
            {{ t('settings.groups.appearance') }}
          </button>
        </div>
      </div>
    </header>

    <div class="page-body">
      <template v-if="activeSection === 'runtime' && showsRuntime">
        <div
          v-if="appConfigLoading"
          class="panel settings-card"
        >
          <div class="settings-item">
            <div class="form-row">
              <div class="form-row__text">
                <p class="form-row__label">
                  {{ t('settings.runtime.loading.title') }}
                </p>
                <p class="form-row__hint">
                  {{ t('settings.runtime.loading.description') }}
                </p>
              </div>
              <div class="form-row__control">
                <span
                  class="i-jannchie-loading-spinner"
                  aria-hidden="true"
                />
              </div>
            </div>
          </div>
        </div>

        <div
          v-else-if="appConfigFailed || !appConfig"
          class="panel settings-card"
        >
          <div class="settings-item">
            <div class="form-row">
              <div class="form-row__text">
                <p class="form-row__label">
                  {{ t('settings.runtime.loadFailed.title') }}
                </p>
                <p class="form-row__hint">
                  {{ t('settings.runtime.loadFailed.description') }}
                </p>
              </div>
            </div>
          </div>
        </div>

        <form
          v-else
          class="settings-stack"
          @submit.prevent="saveRuntimeConfig"
        >
          <!-- Where music comes from. These two save on every toggle. -->
          <div class="panel settings-card">
            <div class="settings-item">
              <div class="form-row form-row--stack">
                <div class="form-row__text">
                  <p class="form-row__label">
                    {{ t('settings.runtime.sources.title') }}
                  </p>
                  <p class="form-row__hint">
                    {{ t('settings.runtime.sources.description') }}
                  </p>
                </div>
                <div class="settings-chips">
                  <button
                    v-for="source in allMusicSources"
                    :key="source"
                    type="button"
                    class="chip"
                    :disabled="runtimeSaving"
                    :aria-pressed="isMusicSourceSelected(source)"
                    @click="toggleMusicSource(source)"
                  >
                    <span
                      class="settings-chips__icon"
                      :class="getSourceDisplay(source).icon"
                      aria-hidden="true"
                    />
                    {{ getSourceDisplay(source).label }}
                  </button>
                </div>
              </div>
            </div>

            <div class="settings-item">
              <div class="form-row form-row--stack">
                <div class="form-row__text">
                  <p class="form-row__label">
                    {{ t('settings.runtime.urlSources.title') }}
                  </p>
                  <p class="form-row__hint">
                    {{ t('settings.runtime.urlSources.description') }}
                  </p>
                </div>
                <div class="settings-chips">
                  <button
                    v-for="source in allUrlSources"
                    :key="source"
                    type="button"
                    class="chip"
                    :disabled="runtimeSaving"
                    :aria-pressed="isUrlSourceSelected(source)"
                    @click="toggleUrlSource(source)"
                  >
                    <span
                      class="settings-chips__icon"
                      :class="getSourceDisplay(source).icon"
                      aria-hidden="true"
                    />
                    {{ getSourceDisplay(source).label }}
                  </button>
                </div>
              </div>
            </div>
          </div>

          <!-- Where the library is kept. -->
          <div class="panel settings-card">
            <div class="settings-item">
              <div class="form-row settings-row">
                <div class="form-row__text">
                  <p class="form-row__label">
                    {{ t('settings.runtime.metadata.title') }}
                  </p>
                  <p class="form-row__hint">
                    {{ t('settings.runtime.metadata.description') }}
                  </p>
                </div>
                <div class="form-row__control settings-row__field">
                  <input
                    v-model="runtimeForm.dbPath"
                    class="input"
                    type="text"
                    autocomplete="off"
                    aria-label="DB_PATH"
                  >
                </div>
              </div>
            </div>

            <div class="settings-item">
              <div class="form-row settings-row">
                <div class="form-row__text">
                  <p class="form-row__label">
                    {{ t('settings.runtime.storage.title') }}
                  </p>
                  <p class="form-row__hint">
                    {{ t('settings.runtime.storage.description') }}
                  </p>
                </div>
                <div class="form-row__control">
                  <div
                    class="segmented"
                    role="group"
                    :aria-label="t('settings.runtime.keys.backend')"
                  >
                    <button
                      type="button"
                      class="segmented__option"
                      :aria-pressed="runtimeForm.storageBackend === 'fs'"
                      @click="runtimeForm.storageBackend = 'fs'"
                    >
                      {{ t('settings.runtime.storage.backends.fs') }}
                    </button>
                    <button
                      type="button"
                      class="segmented__option"
                      :aria-pressed="runtimeForm.storageBackend === 's3'"
                      @click="runtimeForm.storageBackend = 's3'"
                    >
                      {{ t('settings.runtime.storage.backends.s3') }}
                    </button>
                  </div>
                </div>
              </div>

              <div class="settings-fields">
                <label
                  v-if="runtimeForm.storageBackend === 'fs'"
                  class="settings-field"
                >
                  <span class="settings-field__label">{{ t('settings.runtime.storage.fsRootLabel') }}</span>
                  <input
                    v-model="runtimeForm.fsRootDir"
                    class="input"
                    type="text"
                    autocomplete="off"
                  >
                </label>

                <template v-else>
                  <label class="settings-field">
                    <span class="settings-field__label">{{ t('settings.runtime.storage.bucketLabel') }}</span>
                    <input
                      v-model="runtimeForm.s3Bucket"
                      class="input"
                      type="text"
                      autocomplete="off"
                    >
                  </label>
                  <label class="settings-field">
                    <span class="settings-field__label">{{ t('settings.runtime.storage.endpointLabel') }}</span>
                    <input
                      v-model="runtimeForm.s3Endpoint"
                      class="input"
                      type="url"
                      autocomplete="off"
                    >
                  </label>
                  <label class="settings-field">
                    <span class="settings-field__label">{{ t('settings.runtime.storage.regionLabel') }}</span>
                    <input
                      v-model="runtimeForm.s3Region"
                      class="input"
                      type="text"
                      autocomplete="off"
                    >
                  </label>
                  <label class="settings-field">
                    <span class="settings-field__label">{{ t('settings.runtime.storage.accessKeyLabel') }}</span>
                    <input
                      v-model="runtimeForm.s3AccessKeyId"
                      class="input"
                      type="password"
                      autocomplete="new-password"
                      :placeholder="t('settings.runtime.credentials.keepExisting')"
                    >
                  </label>
                  <label class="settings-field">
                    <span class="settings-field__label">{{ t('settings.runtime.storage.secretKeyLabel') }}</span>
                    <input
                      v-model="runtimeForm.s3SecretAccessKey"
                      class="input"
                      type="password"
                      autocomplete="new-password"
                      :placeholder="t('settings.runtime.credentials.keepExisting')"
                    >
                  </label>
                  <p
                    v-if="credentialStatus"
                    class="field__hint settings-fields__note"
                  >
                    {{ credentialStatus }}
                  </p>
                </template>
              </div>
            </div>
          </div>

          <!-- Import worker timings, named by the variables they override. -->
          <div class="panel settings-card">
            <div class="settings-item">
              <div class="form-row">
                <div class="form-row__text">
                  <p class="form-row__label">
                    {{ t('settings.runtime.imports.title') }}
                  </p>
                  <p class="form-row__hint">
                    {{ t('settings.runtime.imports.description') }}
                  </p>
                </div>
              </div>

              <div class="settings-fields settings-fields--compact">
                <label class="settings-field">
                  <span class="settings-field__label settings-field__label--code">MUSICDL_SEARCH_TIMEOUT_MS</span>
                  <input
                    v-model.number="runtimeForm.searchTimeoutMs"
                    class="input"
                    type="number"
                    min="1"
                  >
                </label>
                <label class="settings-field">
                  <span class="settings-field__label settings-field__label--code">MUSICDL_DOWNLOAD_TIMEOUT_MS</span>
                  <input
                    v-model.number="runtimeForm.downloadTimeoutMs"
                    class="input"
                    type="number"
                    min="1"
                  >
                </label>
                <label class="settings-field">
                  <span class="settings-field__label settings-field__label--code">IMPORT_CANDIDATE_TTL_MS</span>
                  <input
                    v-model.number="runtimeForm.candidateTtlMs"
                    class="input"
                    type="number"
                    min="1"
                  >
                </label>
                <label class="settings-field">
                  <span class="settings-field__label settings-field__label--code">IMPORT_WORKER_POLL_MS</span>
                  <input
                    v-model.number="runtimeForm.workerPollMs"
                    class="input"
                    type="number"
                    min="1"
                  >
                </label>
              </div>
            </div>
          </div>

          <!-- AI providers: the default one, then each provider's key and model. -->
          <div class="panel settings-card">
            <div class="settings-item">
              <div class="form-row">
                <div class="form-row__text">
                  <p class="form-row__label">
                    {{ t('settings.runtime.ai.title') }}
                  </p>
                  <p class="form-row__hint">
                    {{ t('settings.runtime.ai.description') }}
                  </p>
                </div>
              </div>

              <div class="settings-fields">
                <label class="settings-field">
                  <span class="settings-field__label">{{ t('settings.runtime.ai.defaultProvider') }}</span>
                  <span class="select">
                    <select
                      v-model="runtimeForm.defaultProvider"
                      class="input select__control"
                    >
                      <option
                        v-for="p in knownProviders"
                        :key="p.key"
                        :value="p.key"
                      >
                        {{ p.label }}
                      </option>
                    </select>
                    <span
                      class="select__chevron i-jannchie-chevron-down"
                      aria-hidden="true"
                    />
                  </span>
                </label>
              </div>
            </div>

            <ul class="settings-item provider-list">
              <li
                v-for="p in knownProviders"
                :key="p.key"
              >
                <button
                  type="button"
                  class="provider__head"
                  :aria-expanded="expandedProvider === p.key"
                  @click="expandedProvider = expandedProvider === p.key ? null : p.key"
                >
                  <span class="provider__name">
                    <span class="provider__label">{{ p.label }}</span>
                    <span
                      v-if="runtimeForm.defaultProvider === p.key"
                      class="chip chip--sm"
                    >{{ t('settings.runtime.ai.defaultTag') }}</span>
                  </span>
                  <span
                    v-if="getProviderStatus(p.key).removePending"
                    class="chip chip--sm chip--danger"
                  >{{ t('settings.runtime.apiKeys.removePendingLabel') }}</span>
                  <span
                    v-else-if="getProviderStatus(p.key).source === 'environment'"
                    class="chip chip--sm chip--success"
                  >{{ t('settings.runtime.apiKeys.envBadge') }}</span>
                  <span
                    v-else-if="getProviderStatus(p.key).configured"
                    class="chip chip--sm chip--success"
                  >{{ t('settings.runtime.apiKeys.configuredBadge') }}</span>
                  <span
                    v-else
                    class="provider__missing"
                  >{{ t('settings.runtime.apiKeys.missingBadge') }}</span>
                  <span
                    class="provider__chevron i-jannchie-chevron-down"
                    aria-hidden="true"
                  />
                </button>
                <div
                  v-show="expandedProvider === p.key"
                  class="provider__body"
                >
                  <div class="settings-fields">
                    <label class="settings-field">
                      <span class="settings-field__label">API Key</span>
                      <input
                        v-model="runtimeForm.providers[p.key].apiKey"
                        class="input"
                        type="password"
                        autocomplete="new-password"
                        :disabled="runtimeForm.providers[p.key].removeApiKey || getProviderStatus(p.key).source === 'environment'"
                        :placeholder="getProviderStatus(p.key).configured ? t('settings.runtime.apiKeys.keepExisting') : ''"
                      >
                    </label>
                    <label class="settings-field">
                      <span class="settings-field__label">Model</span>
                      <input
                        v-model="runtimeForm.providers[p.key].defaultModel"
                        class="input"
                        type="text"
                        autocomplete="off"
                        :placeholder="p.defaultModel"
                      >
                    </label>
                    <label class="settings-field">
                      <span class="settings-field__label">Base URL</span>
                      <input
                        v-model="runtimeForm.providers[p.key].baseUrl"
                        class="input"
                        type="url"
                        autocomplete="off"
                        :placeholder="p.defaultBaseUrl"
                      >
                    </label>
                    <p
                      v-if="getProviderStatus(p.key).source === 'environment'"
                      class="field__hint settings-fields__note"
                    >
                      {{ t('settings.runtime.apiKeys.configuredByProvider', { env: getProviderEnvName(p.key) }) }}
                    </p>
                    <div
                      v-if="getProviderStatus(p.key).configured && getProviderStatus(p.key).source !== 'environment'"
                      class="settings-fields__note"
                    >
                      <button
                        type="button"
                        class="btn btn--sm"
                        :class="{ 'btn--danger': !runtimeForm.providers[p.key].removeApiKey }"
                        @click="toggleProviderKeyRemoval(p.key)"
                      >
                        {{ runtimeForm.providers[p.key].removeApiKey ? t('settings.runtime.apiKeys.keep') : t('settings.runtime.apiKeys.remove') }}
                      </button>
                    </div>
                  </div>
                </div>
              </li>
            </ul>
          </div>

          <!-- Stays at the bottom of the panel while the form scrolls under it. -->
          <div class="settings-save">
            <p
              v-if="runtimeSaveError"
              class="settings-save__status settings-save__status--error"
              role="alert"
            >
              {{ runtimeSaveError }}
            </p>
            <p
              v-else-if="runtimeSaveSucceeded"
              class="settings-save__status"
              role="status"
            >
              {{ runtimeRestartRequired ? t('settings.runtime.save.savedRestart') : t('settings.runtime.save.saved') }}
            </p>
            <button
              type="submit"
              class="btn btn--primary"
              :disabled="runtimeSaveDisabled"
            >
              {{ runtimeSaving ? t('settings.runtime.save.saving') : t('settings.runtime.save.action') }}
            </button>
          </div>
        </form>
      </template>

      <div
        v-else
        class="settings-stack"
      >
        <!-- The desktop app only: which library the window shows. -->
        <section
          v-if="desktopLibrary.isDesktop.value"
          class="settings-group"
        >
          <h2 class="group-label settings-group__label">
            {{ t('desktop.library.title') }}
          </h2>
          <div class="panel settings-card">
            <!-- Synced with a server -->
            <template v-if="desktopLibrary.mode.value === 'sync'">
              <div class="settings-item">
                <div class="form-row">
                  <div class="form-row__text">
                    <p class="form-row__label">
                      {{ t('desktop.library.server') }}
                    </p>
                    <p class="form-row__hint">
                      {{ desktopLibrary.serverOrigin.value }}
                    </p>
                  </div>
                  <div class="form-row__control">
                    <button
                      type="button"
                      class="btn"
                      :disabled="desktopLibrary.busy.value"
                      @click="desktopLibrary.useLocalLibrary"
                    >
                      {{ t('desktop.library.disconnect') }}
                    </button>
                  </div>
                </div>
              </div>
              <div class="settings-item">
                <div class="form-row">
                  <div class="form-row__text">
                    <p class="form-row__label">
                      {{ t('desktop.sync.status') }}
                    </p>
                    <p
                      class="form-row__hint sync-status"
                      :class="{ 'field__hint--danger': syncNeedsAttention }"
                    >
                      {{ syncStatusText }}
                    </p>
                  </div>
                  <div class="form-row__control">
                    <button
                      type="button"
                      class="btn"
                      :disabled="syncStatus?.phase === 'syncing' || runSync.isPending.value"
                      @click="runSync.mutate()"
                    >
                      <span
                        :class="syncStatus?.phase === 'syncing' ? 'i-jannchie-loading-spinner' : 'i-jannchie-cloud-sync'"
                        aria-hidden="true"
                      />
                      {{ t('desktop.sync.syncNow') }}
                    </button>
                  </div>
                </div>
              </div>
              <div class="settings-item">
                <div class="form-row settings-row">
                  <div class="form-row__text">
                    <p class="form-row__label">
                      {{ t('desktop.sync.cacheLimit') }}
                    </p>
                    <p class="form-row__hint sync-status">
                      {{ cacheUsageText }}
                    </p>
                  </div>
                  <div class="form-row__control settings-row__choice">
                    <div
                      class="segmented"
                      role="group"
                      :aria-label="t('desktop.sync.cacheLimit')"
                    >
                      <button
                        v-for="gb in cacheLimitOptions"
                        :key="gb"
                        type="button"
                        class="segmented__option sync-status"
                        :aria-pressed="cacheLimitGb === gb"
                        @click="setCacheLimit.mutate(gb * GB)"
                      >
                        {{ gb }} GB
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </template>

            <!-- Showing a server's own pages -->
            <div
              v-else-if="desktopLibrary.mode.value === 'remote'"
              class="settings-item"
            >
              <div class="form-row">
                <div class="form-row__text">
                  <p class="form-row__label">
                    {{ t('desktop.library.server') }}
                  </p>
                  <p class="form-row__hint">
                    {{ desktopLibrary.serverOrigin.value }}
                  </p>
                </div>
                <div class="form-row__control">
                  <button
                    type="button"
                    class="btn"
                    :disabled="desktopLibrary.busy.value"
                    @click="desktopLibrary.useLocalLibrary"
                  >
                    {{ t('desktop.library.useLocal') }}
                  </button>
                </div>
              </div>
            </div>

            <!-- On this computer only -->
            <form
              v-else
              class="settings-item"
              @submit.prevent="desktopLibrary.connect"
            >
              <div class="form-row settings-row">
                <div class="form-row__text">
                  <label
                    class="form-row__label"
                    for="desktop-server-address"
                  >
                    {{ t('desktop.library.connectServer') }}
                  </label>
                </div>
                <div class="form-row__control settings-row__choice server-connect">
                  <div
                    class="segmented"
                    role="group"
                    :aria-label="t('desktop.library.connectServer')"
                  >
                    <button
                      type="button"
                      class="segmented__option"
                      :aria-pressed="desktopLibrary.sync.value"
                      @click="desktopLibrary.sync.value = true"
                    >
                      {{ t('desktop.library.modeSync') }}
                    </button>
                    <button
                      type="button"
                      class="segmented__option"
                      :aria-pressed="!desktopLibrary.sync.value"
                      @click="desktopLibrary.sync.value = false"
                    >
                      {{ t('desktop.library.modeRemote') }}
                    </button>
                  </div>
                  <input
                    id="desktop-server-address"
                    v-model="desktopLibrary.address.value"
                    class="input"
                    type="text"
                    inputmode="url"
                    autocomplete="url"
                    spellcheck="false"
                    placeholder="https://music.example.com"
                    :aria-invalid="desktopLibrary.error.value && desktopLibrary.error.value !== 'wrong-key' ? 'true' : undefined"
                    :disabled="desktopLibrary.busy.value"
                  >
                  <div class="server-address">
                    <input
                      v-if="desktopLibrary.sync.value"
                      v-model="desktopLibrary.secretKey.value"
                      class="input"
                      type="password"
                      autocomplete="current-password"
                      :placeholder="t('desktop.library.secretKey')"
                      :aria-label="t('desktop.library.secretKey')"
                      :aria-invalid="desktopLibrary.error.value === 'wrong-key' ? 'true' : undefined"
                      :disabled="desktopLibrary.busy.value"
                    >
                    <button
                      type="submit"
                      class="btn"
                      :disabled="desktopLibrary.busy.value || !desktopLibrary.address.value.trim()"
                    >
                      <span
                        v-if="desktopLibrary.busy.value"
                        class="i-jannchie-loading-spinner"
                        aria-hidden="true"
                      />
                      {{ t('desktop.library.connect') }}
                    </button>
                  </div>
                  <p
                    v-if="desktopLibrary.error.value"
                    class="field__hint field__hint--danger"
                    role="alert"
                  >
                    {{ t(`desktop.library.errors.${desktopLibrary.error.value}`) }}
                  </p>
                </div>
              </div>
            </form>
          </div>
        </section>

        <!-- A server's own pages: the devices that sync with it. -->
        <section
          v-if="devices.length > 0"
          class="settings-group"
        >
          <h2 class="group-label settings-group__label">
            {{ t('desktop.sync.devices') }}
          </h2>
          <div class="panel settings-card">
            <div
              v-for="device in devices"
              :key="device.id"
              class="settings-item"
            >
              <div class="form-row">
                <div class="form-row__text">
                  <p class="form-row__label">
                    {{ device.name }}
                  </p>
                  <p class="form-row__hint">
                    {{ deviceLastSeen(device.lastSeenAt) }}
                  </p>
                </div>
                <div class="form-row__control">
                  <button
                    type="button"
                    class="btn btn--danger"
                    :disabled="revokeDevice.isPending.value"
                    @click="revokeDevice.mutate(device.id)"
                  >
                    {{ t('desktop.sync.revoke') }}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        <!-- A server's own pages: connecting AI tools to its MCP endpoint. -->
        <section
          v-if="aiTools"
          class="settings-group"
        >
          <h2 class="group-label settings-group__label">
            {{ t('aiTools.title') }}
          </h2>
          <div class="panel settings-card">
            <div class="settings-item">
              <div class="form-row">
                <div class="form-row__text">
                  <p class="form-row__label">
                    {{ t('aiTools.address') }}
                  </p>
                  <p class="form-row__hint ai-tools__code">
                    {{ aiTools.address }}
                  </p>
                </div>
                <div class="form-row__control">
                  <button
                    type="button"
                    class="btn"
                    @click="copyText(aiTools.address)"
                  >
                    <span
                      class="i-jannchie-copy"
                      aria-hidden="true"
                    />
                    {{ t('common.actions.copy') }}
                  </button>
                </div>
              </div>
            </div>
            <div class="settings-item">
              <div class="form-row">
                <div class="form-row__text">
                  <p class="form-row__label">
                    Claude Code
                  </p>
                  <p class="form-row__hint ai-tools__code">
                    {{ aiTools.claudeCodeCommand }}
                  </p>
                </div>
                <div class="form-row__control">
                  <button
                    type="button"
                    class="btn"
                    @click="copyText(aiTools.claudeCodeCommand)"
                  >
                    <span
                      class="i-jannchie-copy"
                      aria-hidden="true"
                    />
                    {{ t('common.actions.copy') }}
                  </button>
                </div>
              </div>
            </div>
            <div class="settings-item">
              <div class="form-row">
                <div class="form-row__text">
                  <p class="form-row__label">
                    Cursor
                  </p>
                </div>
                <div class="form-row__control">
                  <a
                    class="btn"
                    :href="aiTools.cursorLink"
                  >
                    <span
                      class="i-jannchie-external-link"
                      aria-hidden="true"
                    />
                    {{ t('aiTools.add') }}
                  </a>
                </div>
              </div>
            </div>
            <div class="settings-item">
              <div class="form-row">
                <div class="form-row__text">
                  <p class="form-row__label">
                    VS Code
                  </p>
                </div>
                <div class="form-row__control">
                  <a
                    class="btn"
                    :href="aiTools.vscodeLink"
                  >
                    <span
                      class="i-jannchie-external-link"
                      aria-hidden="true"
                    />
                    {{ t('aiTools.add') }}
                  </a>
                </div>
              </div>
            </div>
            <div class="settings-item">
              <div class="form-row">
                <div class="form-row__text">
                  <p class="form-row__label">
                    Claude
                  </p>
                  <p class="form-row__hint">
                    {{ t('aiTools.claudeHint') }}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section class="settings-group">
          <!-- Where the header has the section switch, it already says this. -->
          <h2
            v-if="!showsRuntime"
            class="group-label settings-group__label"
          >
            {{ t('settings.groups.appearance') }}
          </h2>
          <div class="panel settings-card">
            <div class="settings-item">
              <div class="form-row settings-row">
                <div class="form-row__text">
                  <p class="form-row__label">
                    {{ t('settings.language.title') }}
                  </p>
                  <p class="form-row__hint">
                    {{ t('settings.language.description') }}
                  </p>
                </div>
                <div class="form-row__control settings-row__choice">
                  <div
                    class="segmented"
                    role="group"
                    :aria-label="t('settings.language.title')"
                  >
                    <button
                      v-for="option in languageOptions"
                      :key="option.value"
                      type="button"
                      class="segmented__option"
                      :aria-pressed="localePreference === option.value"
                      @click="setLocalePreference(option.value)"
                    >
                      {{ option.label }}
                    </button>
                  </div>
                  <p class="field__hint">
                    {{ activeLanguageHint }}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section class="settings-group">
          <h2 class="group-label settings-group__label">
            {{ t('settings.groups.playback') }}
          </h2>
          <div class="panel settings-card">
            <div class="settings-item">
              <div class="form-row">
                <div class="form-row__text">
                  <p class="form-row__label">
                    {{ t('settings.coverEffectEnabled.title') }}
                  </p>
                  <p class="form-row__hint">
                    {{ t('settings.coverEffectEnabled.description') }}
                  </p>
                </div>
                <div class="form-row__control">
                  <button
                    type="button"
                    class="switch"
                    :aria-checked="coverEffectEnabled"
                    :aria-label="t('settings.coverEffectEnabled.title')"
                    role="switch"
                    @click="setCoverEffectEnabled(!coverEffectEnabled)"
                  >
                    <span class="switch__thumb" />
                  </button>
                </div>
              </div>
            </div>

            <div
              class="settings-item"
              :class="{ 'settings-item--disabled': !coverEffectEnabled }"
            >
              <div class="form-row settings-row">
                <div class="form-row__text">
                  <p class="form-row__label">
                    {{ t('settings.coverEffect.title') }}
                  </p>
                  <p class="form-row__hint">
                    {{ t('settings.coverEffect.description') }}
                  </p>
                </div>
                <div class="form-row__control settings-row__choice">
                  <div
                    class="segmented segmented--grid"
                    role="group"
                    :aria-label="t('settings.coverEffect.title')"
                  >
                    <button
                      v-for="option in coverEffectOptions"
                      :key="option.value"
                      type="button"
                      class="segmented__option"
                      :disabled="!coverEffectEnabled"
                      :aria-pressed="coverEffect === option.value"
                      @click="setCoverEffect(option.value)"
                    >
                      {{ option.label }}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* An address or a command, read and copied character for character. */
.ai-tools__code {
  font-family: var(--font-mono);
  overflow-wrap: anywhere;
}

/* Cards one under another, a step apart. */
.settings-stack {
  display: grid;
  gap: 1rem;
  min-width: 0;
}

.settings-group {
  display: grid;
  gap: 0.375rem;
  min-width: 0;
}

/* Lines up with the text inside the card under it. */
.settings-group__label {
  padding-inline: 1rem;
}

/* A group of settings. Its rows lay themselves out by the width of the card,
   not of the viewport. */
.settings-card {
  min-width: 0;
  padding: 0.25rem 1rem;
  container-type: inline-size;
}

/* One setting of the group: its row, then whatever belongs to it. A faint
   line keeps it apart from the next one. */
.settings-item {
  min-width: 0;
}

.settings-item + .settings-item {
  border-top: 1px solid color-mix(in srgb, var(--line-2) 55%, transparent);
}

.settings-item .form-row__text {
  transition: opacity var(--duration-base) var(--ease);
}

.settings-item--disabled .form-row__text {
  opacity: 0.5;
}

/* The values are mostly numbers: keep their digits the same width. */
.settings-card .input {
  font-variant-numeric: tabular-nums;
}

/* A field as the control of a row. */
.settings-row__field {
  flex: 0 1 20rem;
  min-width: 0;
}

/* Options with a note under them. */
.settings-row__choice {
  flex-direction: column;
  align-items: flex-end;
  gap: 0.375rem;
  min-width: 0;
}

.settings-row__choice > .field__hint {
  text-align: right;
}

.settings-row .segmented__option {
  overflow: hidden;
  text-overflow: ellipsis;
}

/* In a narrow card a wide control goes under the text and takes the width. */
@container (max-width: 30rem) {
  .settings-row {
    flex-direction: column;
    align-items: stretch;
  }

  .settings-row__field {
    flex-basis: auto;
  }

  .settings-row__choice {
    align-items: stretch;
  }

  .settings-row__choice > .field__hint {
    text-align: left;
  }

  .settings-row .segmented {
    display: flex;
    width: 100%;
  }

  .settings-row .segmented__option {
    flex: 1;
    min-width: 0;
    padding-inline: 0.375rem;
  }

  /* Four options do not fit one line, so there they form a 2x2 block. */
  .settings-row .segmented--grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

.settings-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;
  padding-bottom: 0.25rem;
}

.settings-chips__icon {
  width: 0.875rem;
  height: 0.875rem;
}

/* The fields under a setting's row: name on the left, field on the right. */
.settings-fields {
  --settings-field-w: 20rem;
  display: grid;
  gap: 0.5rem;
  padding-bottom: 0.875rem;
}

/* Short values, long names. */
.settings-fields--compact {
  --settings-field-w: 9rem;
}

.settings-field {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, var(--settings-field-w));
  align-items: center;
  gap: 0.375rem 1.5rem;
  min-width: 0;
}

.settings-field__label {
  min-width: 0;
  font-size: 0.8125rem;
  font-weight: 500;
  color: var(--text-2);
}

/* Environment variable names are identifiers, so they are set as code. */
.settings-field__label--code {
  font-family: var(--font-mono);
  font-size: 0.75rem;
  font-weight: 400;
  letter-spacing: 0;
  overflow-wrap: anywhere;
}

/* A note or an action under the fields, in their column. */
.settings-fields__note {
  justify-self: end;
  width: min(100%, var(--settings-field-w));
}

@container (max-width: 30rem) {
  .settings-field {
    grid-template-columns: minmax(0, 1fr);
  }

  .settings-fields__note {
    width: 100%;
  }

  /* Numbers stay beside their names: both are short enough. */
  .settings-fields--compact {
    --settings-field-w: 6.5rem;
  }

  .settings-fields--compact .settings-field {
    grid-template-columns: minmax(0, 1fr) minmax(0, var(--settings-field-w));
    gap: 0.375rem 0.75rem;
  }
}

.select {
  position: relative;
  display: block;
}

.select__control {
  padding-right: 2rem;
  appearance: none;
  cursor: pointer;
}

.select__chevron {
  position: absolute;
  top: 50%;
  right: 0.625rem;
  width: 1rem;
  height: 1rem;
  color: var(--text-3);
  transform: translateY(-50%);
  pointer-events: none;
}

/* Providers are rows of the card, each opening onto its own fields. */
.provider-list {
  margin: 0;
  padding: 0.375rem 0;
  list-style: none;
}

/* The row's fill reaches past the text column, like a list row. */
.provider__head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  width: calc(100% + 1rem);
  min-height: 2.5rem;
  margin-inline: -0.5rem;
  padding: 0.25rem 0.5rem;
  border-radius: var(--radius-md);
  text-align: left;
  cursor: pointer;
  transition: background-color var(--duration-fast) var(--ease);
}

/* A row of the card rather than a control on it: one step above the card's
   own grey. */
.provider__head:hover {
  background: var(--surface-3);
}

.provider__name {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
}

.provider__label {
  overflow: hidden;
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.provider__missing {
  flex-shrink: 0;
  font-size: 0.75rem;
  color: var(--text-3);
  white-space: nowrap;
}

.provider__chevron {
  flex-shrink: 0;
  width: 1rem;
  height: 1rem;
  color: var(--text-3);
  transition: transform var(--duration-base) var(--ease);
}

.provider__head[aria-expanded='true'] .provider__chevron {
  transform: rotate(180deg);
}

.provider__body {
  padding-top: 0.375rem;
}

@media (pointer: coarse) {
  .provider__head {
    min-height: 2.75rem;
  }
}

/* The save action stays in reach: stuck to the bottom of the panel, over the
   page's own bottom padding. */
.settings-save {
  position: sticky;
  bottom: 0;
  z-index: 5;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 0.5rem 1rem;
  margin-bottom: -2rem;
  padding: 0.75rem 0 1rem;
  background: var(--surface);
  box-shadow: 0 -1px 0 var(--line);
}

.settings-save__status {
  flex: 1 1 12rem;
  margin: 0;
  font-size: 0.8125rem;
  color: var(--text-2);
}

.settings-save__status--error {
  color: var(--danger);
}

/* The desktop app's server address and its Connect button share a line. */
.server-address {
  display: flex;
  gap: 0.5rem;
  width: 100%;
}

.server-address .input {
  flex: 1;
  min-width: 0;
}

/* Connecting the desktop app to a server: mode, address, key and button stacked. */
.server-connect {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.5rem;
}

/* Counts and sizes that change while the page is open. */
.sync-status {
  font-variant-numeric: tabular-nums;
}
</style>
