import { createHash, randomBytes } from 'node:crypto'
import type { H3Event } from 'h3'

const cookie = 'tinduh-owner'
const lifetime = 30 * 24 * 60 * 60

export function appOrigin(): URL {
  const url = new URL(process.env.TINDUH_ORIGIN ?? 'http://127.0.0.1:3000')
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw createError({ statusCode: 503, statusMessage: 'Tinduh requires HTTPS on network hosts' })
  }
  return url
}

export function sameOrigin(event: H3Event) {
  if (getRequestHeader(event, 'origin') !== appOrigin().origin) {
    throw createError({ statusCode: 403, statusMessage: 'Request origin is not allowed' })
  }
}

export function privateResponse(event: H3Event) {
  setResponseHeader(event, 'Cache-Control', 'private, no-store')
}

function ownerEmail(): string {
  const email = process.env.TINDUH_OWNER_EMAIL?.trim().toLowerCase()
  if (!email) throw createError({ statusCode: 503, statusMessage: 'Owner sign-in is not configured' })
  return email
}

function ownerId(): string {
  const id = process.env.TINDUH_OWNER_ID?.trim()
  if (!id) throw createError({ statusCode: 503, statusMessage: 'Enroll the Tinduh owner first' })
  return id
}

const hashToken = (value: string) => createHash('sha256').update(value).digest('hex')

export async function requireOwner(event: H3Event) {
  privateResponse(event)
  const token = getCookie(event, cookie)
  if (!token || !/^[a-zA-Z0-9_-]{43}$/u.test(token)) {
    throw createError({ statusCode: 401, statusMessage: 'Sign in to Tinduh' })
  }
  const { rowCount } = await database().query(
    'SELECT 1 FROM tinduh.owner_sessions WHERE token_hash = $1 AND owner_id = $2 AND expires_at > now()',
    [hashToken(token), ownerId()],
  )
  if (!rowCount) throw createError({ statusCode: 401, statusMessage: 'Sign in to Tinduh' })
}

export async function loginOwner(event: H3Event, email: string, password: string) {
  privateResponse(event)
  const owner = ownerEmail()
  const pinnedId = ownerId()
  if (email.trim().toLowerCase() !== owner) throw createError({ statusCode: 401, statusMessage: 'Email or password is incorrect' })
  const api = process.env.NEON_AUTH_BASE_URL
  if (!api || new URL(api).protocol !== 'https:') throw createError({ statusCode: 503, statusMessage: 'Neon Auth is not configured' })
  const response = await fetch(api.replace(/\/$/u, '') + '/sign-in/email', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: appOrigin().origin },
    body: JSON.stringify({ email: owner, password }),
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
  }).catch(() => { throw createError({ statusCode: 503, statusMessage: 'Sign-in service is temporarily unavailable' }) })
  if (response.status === 429) throw createError({ statusCode: 429, statusMessage: 'Wait before trying again' })
  if (response.status >= 500) throw createError({ statusCode: 503, statusMessage: 'Sign-in service is temporarily unavailable' })
  if (!response.ok) throw createError({ statusCode: 401, statusMessage: 'Email or password is incorrect' })
  const identity = await response.json() as { user?: { id?: string, email?: string } }
  if (identity.user?.id !== pinnedId || identity.user.email?.toLowerCase() !== owner) {
    throw createError({ statusCode: 401, statusMessage: 'Email or password is incorrect' })
  }
  const token = randomBytes(32).toString('base64url')
  await transact(async (client) => {
    await client.query('DELETE FROM tinduh.owner_sessions WHERE expires_at <= now()')
    const previous = getCookie(event, cookie)
    if (previous) await client.query('DELETE FROM tinduh.owner_sessions WHERE token_hash = $1', [hashToken(previous)])
    await client.query(
      "INSERT INTO tinduh.owner_sessions (token_hash, owner_id, expires_at) VALUES ($1, $2, now() + interval '30 days')",
      [hashToken(token), pinnedId],
    )
  })
  setCookie(event, cookie, token, { path: '/', httpOnly: true, sameSite: 'strict', secure: appOrigin().protocol === 'https:', maxAge: lifetime })
}

export async function logoutOwner(event: H3Event) {
  privateResponse(event)
  const token = getCookie(event, cookie)
  if (token) await database().query('DELETE FROM tinduh.owner_sessions WHERE token_hash = $1', [hashToken(token)])
  deleteCookie(event, cookie, { path: '/', httpOnly: true, sameSite: 'strict', secure: appOrigin().protocol === 'https:' })
}
