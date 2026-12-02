import { config } from '../config.js'

// Requests from a device that syncs to its server, signed with the device's
// token (see sync/devices.ts).

/** The server no longer accepts this device's token: it was revoked. */
export class ServerUnauthorizedError extends Error {
  constructor() {
    super('The server no longer accepts this device. Sign in again.')
  }
}

const REQUEST_TIMEOUT_MS = 30_000

export function isSyncing(): boolean {
  return config.sync !== null
}

/**
 * Fetches a path of the server's API (`/sync/changes` and so on). Times out
 * when no response starts in time, so a dead connection does not hold a sync
 * round forever; a body still streaming is not cut off.
 */
export async function serverFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const sync = config.sync
  if (!sync) {
    throw new Error('This library does not sync with a server')
  }
  const headers = new Headers(init.headers)
  headers.set('Authorization', `Bearer ${sync.token}`)
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(), REQUEST_TIMEOUT_MS)
  try {
    const response = await fetch(`${sync.origin}/api/v1${path}`, {
      ...init,
      headers,
      signal: init.signal ? AbortSignal.any([init.signal, timeout.signal]) : timeout.signal,
    })
    if (response.status === 401) {
      throw new ServerUnauthorizedError()
    }
    return response
  }
  finally {
    clearTimeout(timer)
  }
}
