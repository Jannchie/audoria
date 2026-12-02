import type { ContextMenuItem } from './useContextMenu'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, watch } from 'vue'
import { resolveApiUrl } from './useMusic'

// Sync as the pages see it. On the desktop app's own library, the library
// service reports how its syncing with a server stands and keeps audio for
// offline use (`/sync-client`); on a server, the signed-in devices are listed
// and revoked (`/auth/devices`).

/** The desktop app showing its own library (not a server's pages). */
export const isLocalDesktop = 'audoriaDesktop' in globalThis && globalThis.location.protocol === 'audoria:'

export type SyncPhase = 'idle' | 'syncing' | 'offline' | 'unauthorized' | 'error'

export interface SyncStatus {
  syncing: boolean
  origin: string | null
  phase: SyncPhase
  lastSyncedAt: number | null
  pending: number
  lastError: string | null
  /** Goes up when the library changed behind the pages' back. */
  libraryRevision: number
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(resolveApiUrl(path), { credentials: 'include', ...init })
  if (!response.ok) {
    throw new Error(`${path} answered ${response.status}`)
  }
  return response.status === 204 || response.status === 202 ? undefined as T : await response.json() as T
}

export function useSyncStatusQuery() {
  return useQuery({
    queryKey: ['sync', 'status'],
    queryFn: () => request<SyncStatus>('/sync-client/status'),
    enabled: isLocalDesktop,
    // Asked once; kept up to date only where the library syncs.
    refetchInterval: query => query.state.data?.syncing ? 5000 : false,
  })
}

/** Whether this library syncs with a server (only ever on the desktop app). */
export function useIsSyncing() {
  const status = useSyncStatusQuery()
  return computed(() => status.data.value?.syncing === true)
}

export function useRunSync() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => request<void>('/sync-client/run', { method: 'POST' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['sync', 'status'] }),
  })
}

export interface Pins {
  tracks: string[]
  playlists: string[]
}

export function usePinsQuery() {
  const isSyncing = useIsSyncing()
  return useQuery({
    queryKey: ['sync', 'pins'],
    queryFn: () => request<Pins>('/sync-client/pins'),
    enabled: isSyncing,
  })
}

export function useSetPin() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (pin: { entity: 'track' | 'playlist', id: string, pinned: boolean }) => request<void>('/sync-client/pins', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pin),
    }),
    // Pinned audio is fetched in the background; the library revision
    // (useReloadOnLibraryChanges) brings it to the lists as it lands.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['sync', 'pins'] }),
  })
}

export interface CacheInfo {
  limitBytes: number
  pinnedBytes: number
  cachedBytes: number
}

export function useCacheQuery() {
  const isSyncing = useIsSyncing()
  return useQuery({
    queryKey: ['sync', 'cache'],
    queryFn: () => request<CacheInfo>('/sync-client/cache'),
    enabled: isSyncing,
    refetchInterval: 15_000,
  })
}

export function useSetCacheLimit() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (limitBytes: number) => request<void>('/sync-client/cache', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ limitBytes }),
    }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['sync', 'cache'] }),
  })
}

export interface ServerDevice {
  id: string
  name: string
  createdAt: number
  lastSeenAt: number | null
}

/** The devices signed in to this server, for a signed-in visitor of its pages. */
export function useServerDevicesQuery(enabled: () => boolean) {
  return useQuery({
    queryKey: ['auth', 'devices'],
    queryFn: async () => {
      const body = await request<{ devices: ServerDevice[] }>('/auth/devices')
      return body.devices
    },
    enabled: computed(enabled),
  })
}

export function useRevokeDevice() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => request<void>(`/auth/devices/${id}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['auth', 'devices'] }),
  })
}

/**
 * Reloads what the pages show whenever the library changed behind their back
 * (changes from the server, audio kept or given back). Used once, by the shell.
 */
export function useReloadOnLibraryChanges() {
  const queryClient = useQueryClient()
  const status = useSyncStatusQuery()
  watch(() => status.data.value?.libraryRevision, (now, before) => {
    if (now !== undefined && before !== undefined && now !== before) {
      void queryClient.invalidateQueries({ predicate: query => query.queryKey[0] !== 'sync' })
    }
  })
}

/** The menu item that keeps a track or playlist here for offline use, or stops. */
export function keepOfflineMenuItem(pinned: boolean, t: (key: string) => string, onSelect: () => Promise<unknown>): ContextMenuItem {
  return {
    id: 'keep-offline',
    label: pinned ? t('desktop.sync.stopKeepingOffline') : t('desktop.sync.keepOffline'),
    icon: pinned ? 'i-jannchie-pin-off' : 'i-jannchie-pin',
    onSelect: async () => {
      await onSelect()
    },
  }
}
