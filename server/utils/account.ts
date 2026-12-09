import { createHash, createHmac, randomBytes } from 'node:crypto'
import type { H3Event } from 'h3'
import type { PoolClient } from 'pg'
import { database, multiUserEnabled, multiUserHostAllowed, transact, type DatabaseTiming } from './database'
import { appOrigin, privateResponse, requireOwner } from './owner'
import { offlineCookie, offlineLifetime, signedOutCookie } from '../../app/utils/offline-study'

export interface Account { userId: string, email: string, role: 'owner' | 'member' }

export function describeAccount(account: Account, event?: H3Event) {
  return { ...account, legacyOwner: account.role === 'owner' && account.userId === process.env.TINDUH_OWNER_ID?.trim(),
    ...(event ? { offlineBinding: issueOfflineBinding(event) } : {}) }
}

const cookie = 'tinduh-owner'
const lifetime = 30 * 24 * 60 * 60
const cookieOptions = () => ({ path: '/', httpOnly: true, sameSite: 'strict' as const, secure: appOrigin().protocol === 'https:' })
const offlineOptions = () => ({ ...cookieOptions(), httpOnly: false })

export function issueOfflineBinding(event: H3Event) {
  if (process.env.TINDUH_OFFLINE_FIRST === 'false' || getRequestHeader(event, 'x-tinduh-offline') !== '1') return
  const session = getCookie(event, cookie)
  const secret = process.env.TINDUH_AUTH_RATE_SECRET
  if (!session || !secret || secret.length < 32) return
  // This binding is never accepted as a credential by any API.
  const binding = createHmac('sha256', secret).update('offline-device\0' + session).digest('hex')
  setCookie(event, offlineCookie, binding, { ...offlineOptions(), maxAge: offlineLifetime })
  return binding
}

export const normalizeAddress = (address: string) => address.trim().toLowerCase()
export const accountToken = () => randomBytes(32).toString('base64url')
export const accountHash = (value: string) => createHash('sha256').update(value).digest('hex')

export function requireMultiUser() {
  if (!multiUserEnabled()) throw createError({ statusCode: 404, statusMessage: 'Multi-user mode is unavailable' })
}

export async function setAccountContext(sql: PoolClient, userId: string) {
  await sql.query("SELECT set_config('tinduh.user_id', $1, true)", [userId])
}

export async function withStudyAccount<T>(event: H3Event, run: (sql: PoolClient, account?: Account) => Promise<T>,
  access?: 'owner' | 'command', timing?: DatabaseTiming, boundedStudyRead = false) {
  if (!multiUserEnabled()) {
    const started = performance.now()
    await requireOwner(event)
    timing?.('auth', performance.now() - started)
    return transact(sql => run(sql), timing, boundedStudyRead)
  }
  privateResponse(event)
  const token = getCookie(event, cookie)
  if (getCookie(event, signedOutCookie) === '1' || !token || !/^[a-zA-Z0-9_-]{43}$/u.test(token)) {
    throw createError({ statusCode: 401, statusMessage: 'Sign in to Tinduh' })
  }
  return transact(async (sql) => {
    const started = performance.now()
    const { rows: [account] } = await sql.query<Account>(
      `SELECT user_id AS "userId", role, email, set_config('tinduh.user_id', user_id::text, true)
        FROM tinduh.active_session($1)`, [accountHash(token)],
    )
    timing?.('auth_rls', performance.now() - started)
    if (!account) throw createError({ statusCode: 401, statusMessage: 'Sign in to Tinduh' })
    const expectedAccount = getRequestHeader(event, 'x-tinduh-account')
    if ((expectedAccount && expectedAccount !== account.userId) ||
      (access === 'owner' && account.role !== 'owner') ||
      (access === 'command' && account.role === 'member' && expectedAccount !== account.userId)) {
      throw createError({ statusCode: 403, statusMessage: 'Account is not authorized' })
    }
    return run(sql, { userId: account.userId, role: account.role, email: account.email })
  }, timing, boundedStudyRead)
}

export async function throttleAuth(bucket: string, subject: string, limit: number, sql?: PoolClient) {
  const secret = process.env.TINDUH_AUTH_RATE_SECRET
  if (!secret || secret.length < 32) throw createError({ statusCode: 503, statusMessage: 'Authentication rate limiting is not configured' })
  const fingerprint = createHmac('sha256', secret).update(subject).digest('hex')
  const { rows: [result] } = await (sql ?? database()).query<{ allowed: boolean }>('SELECT tinduh.auth_attempt($1,$2,$3) AS allowed', [bucket, fingerprint, limit])
  if (!result?.allowed) throw createError({ statusCode: 429, statusMessage: 'Wait before trying again' })
}

type AuthRoute = 'sign-in/email' | 'sign-out' | 'admin/create-user' | 'request-password-reset' | 'reset-password' | 'email-otp/send-verification-otp' | 'email-otp/verify-email'

export async function neonAuthRequest(route: AuthRoute, body: object, serviceCookie?: string) {
  const configured = process.env.NEON_AUTH_BASE_URL
  const url = configured ? new URL(configured) : undefined
  if (url?.protocol !== 'https:' || !multiUserHostAllowed(url.hostname, process.env.TINDUH_ISOLATED_AUTH_HOST)) {
    throw createError({ statusCode: 503, statusMessage: 'Neon Auth is not configured for this environment' })
  }
  const response = await fetch(url.href.replace(/\/$/u, '') + '/' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: appOrigin().origin,
      ...(serviceCookie ? { Cookie: serviceCookie } : {}) },
    body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(12_000),
  }).catch(() => { throw createError({ statusCode: 503, statusMessage: 'Sign-in service is temporarily unavailable' }) })
  if (response.status === 429) throw createError({ statusCode: 429, statusMessage: 'Wait before trying again' })
  if (response.status >= 500) throw createError({ statusCode: 503, statusMessage: 'Sign-in service is temporarily unavailable' })
  if (!response.ok) throw createError({ statusCode: 401, statusMessage: 'Authentication details are invalid or expired' })
  return response
}

export async function verifyAccountPassword(email: string, password: string) {
  const response = await neonAuthRequest('sign-in/email', { email, password })
  const { user } = await response.json() as { user?: { id?: string, email?: string, emailVerified?: boolean } }
  if (!user?.id || normalizeAddress(user.email ?? '') !== email) throw createError({ statusCode: 401, statusMessage: 'Sign in to Tinduh' })
  return { id: user.id, verified: user.emailVerified === true }
}

export async function loginAccount(event: H3Event, emailInput: string, password: string) {
  privateResponse(event)
  const email = normalizeAddress(emailInput)
  await throttleAuth('login-global', 'all', 120)
  await throttleAuth('login', email, 12)
  const { rows: [prior] } = await database().query<{ version: string | null }>('SELECT tinduh.login_version($1) AS version', [email])
  const identity = await verifyAccountPassword(email, password)
  if (!prior?.version) throw createError({ statusCode: 401, statusMessage: 'Sign in to Tinduh' })
  const token = accountToken()
  const previous = getCookie(event, cookie)
  await transact(async (sql) => {
    const { rows: [result] } = await sql.query<{ opened: boolean }>(
      'SELECT tinduh.open_proven_session($1,$2,$3,$4) AS opened', [identity.id, email, accountHash(token), prior.version],
    )
    if (!result?.opened) throw createError({ statusCode: 401, statusMessage: 'Sign in to Tinduh' })
    if (previous) await sql.query('SELECT tinduh.close_app_session($1)', [accountHash(previous)])
  })
  setCookie(event, cookie, token, { ...cookieOptions(), maxAge: lifetime })
  deleteCookie(event, offlineCookie, offlineOptions())
  deleteCookie(event, signedOutCookie, offlineOptions())
}

export async function logoutAccount(event: H3Event) {
  privateResponse(event)
  const token = getCookie(event, cookie)
  if (token && /^[a-zA-Z0-9_-]{43}$/u.test(token)) {
    await database().query('SELECT tinduh.close_app_session($1)', [accountHash(token)])
  }
  deleteCookie(event, cookie, cookieOptions())
  deleteCookie(event, offlineCookie, offlineOptions())
}
