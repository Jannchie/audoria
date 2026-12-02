import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { app, safeStorage } from 'electron'

/**
 * Where the window's library lives:
 * - `local`: the API embedded in the app, with the library on this computer;
 * - `sync`: the same, kept in sync with a self-hosted server; the device's
 *   token on that server is stored encrypted by the operating system;
 * - `remote`: a self-hosted Audoria server, whose own web app the window opens
 *   (signing in, Explore and everything else as in a browser).
 */
export type DesktopMode
  = | { mode: 'local' }
    | { mode: 'sync', serverOrigin: string, deviceId: string, encryptedToken: string }
    | { mode: 'remote', serverOrigin: string }

function configPath(): string {
  // A development run keeps its own, as it keeps its own library.
  return path.join(app.getPath('userData'), app.isPackaged ? 'desktop-config.json' : 'desktop-config-dev.json')
}

export function readDesktopMode(): DesktopMode {
  try {
    const parsed = JSON.parse(readFileSync(configPath(), 'utf8')) as Partial<{ mode: string, serverOrigin: string, deviceId: string, encryptedToken: string }>
    const serverOrigin = typeof parsed.serverOrigin === 'string' ? toServerOrigin(parsed.serverOrigin) : null
    if (parsed.mode === 'remote' && serverOrigin) {
      return { mode: 'remote', serverOrigin }
    }
    if (parsed.mode === 'sync' && serverOrigin && typeof parsed.deviceId === 'string' && typeof parsed.encryptedToken === 'string') {
      return { mode: 'sync', serverOrigin, deviceId: parsed.deviceId, encryptedToken: parsed.encryptedToken }
    }
  }
  catch {
    // No file yet, or an unreadable one: the library on this computer.
  }
  return { mode: 'local' }
}

export function writeDesktopMode(mode: DesktopMode): void {
  writeFileSync(configPath(), `${JSON.stringify(mode, null, 2)}\n`)
}

/**
 * The origin of a server address as typed: `music.example.com` means https,
 * a path is dropped (the server's web app lives at its root), and anything
 * other than http(s) is refused.
 */
export function toServerOrigin(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed) {
    return null
  }
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : null
  }
  catch {
    return null
  }
}

/** Encrypts a device token with the operating system's key store (DPAPI on Windows). */
export function encryptToken(token: string): string {
  return safeStorage.encryptString(token).toString('base64')
}

export function decryptToken(encrypted: string): string {
  return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
}
