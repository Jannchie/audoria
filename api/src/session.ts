import type { Context } from 'hono'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { env } from 'node:process'
import { setCookie } from 'hono/cookie'

// The session a browser signs in to with the server's SECRET_KEY: a signed
// token in the `token` cookie, which writes need (see routes.ts) and which the
// OAuth consent page (mcp/oauth.ts) recognises too.

export const SESSION_DURATION_MS = 30 * 24 * 60 * 60 * 1000 // 30 days

export function createSessionToken(secretKey: string): string {
  const iat = Date.now()
  const exp = iat + SESSION_DURATION_MS
  const payload = JSON.stringify({ sub: 'user', iat, exp })
  const encoded = Buffer.from(payload).toString('base64url')
  const sig = createHmac('sha256', secretKey).update(encoded).digest('base64url')
  return `${encoded}.${sig}`
}

export function verifySessionToken(token: string, secretKey: string): boolean {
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

export function setSessionCookie(c: Context, token: string): void {
  setCookie(c, 'token', token, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_DURATION_MS / 1000,
  })
}

/** Compares a given secret with the server's in constant time. */
export function secretMatches(given: string, secretKey: string): boolean {
  const a = Buffer.from(given)
  const b = Buffer.from(secretKey)
  return a.length === b.length && timingSafeEqual(a, b)
}
