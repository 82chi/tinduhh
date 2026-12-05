import type { PoolClient } from 'pg'
import { StudySession } from '../../app/utils/study'
import { accountHash, neonAuthRequest, requireMultiUser, setAccountContext, throttleAuth, verifyAccountPassword } from './account'
import { database, transact } from './database'
import { appOrigin } from './owner'
import { catalogRevision, lockCatalog } from './study-db'
import { allVocabularyIds } from './vocabulary-db'

export function requireInvitations() {
  requireMultiUser()
  if (process.env.TINDUH_INVITES_ENABLED !== 'true') throw createError({ statusCode: 404, statusMessage: 'Invitations are disabled' })
}

export async function validateInvite(hash: string, email: string) {
  await throttleAuth('invite-global', 'all', 120)
  await throttleAuth('invite-email', email, 12)
  await throttleAuth('invite-token', hash, 12)
  const { rows: [row] } = await database().query<{ valid: boolean }>('SELECT tinduh.valid_invite($1,$2) AS valid', [hash, email])
  if (!row?.valid) throw createError({ statusCode: 403, statusMessage: 'Invitation is invalid or expired' })
}

export async function invitedEmail(hash: string) {
  const { rows: [row] } = await database().query<{ email: string | null }>('SELECT tinduh.invite_target($1) AS email', [hash])
  if (!row?.email) throw createError({ statusCode: 403, statusMessage: 'Invitation is invalid or expired' })
  return row.email
}

async function boundIdentity(hash: string, email: string) {
  const { rows: [row] } = await database().query<{ id: string | null }>('SELECT tinduh.bind_invite_identity($1,$2) AS id', [hash, email])
  return row?.id
}

async function createProviderIdentity(email: string, marker: string) {
  const serviceEmail = process.env.TINDUH_PROVISION_EMAIL
  const password = process.env.TINDUH_PROVISION_PASSWORD
  if (!serviceEmail || !password) throw createError({ statusCode: 503, statusMessage: 'Isolated identity provisioning is unavailable' })
  const login = await neonAuthRequest('sign-in/email', { email: serviceEmail, password })
  const cookie = login.headers.getSetCookie().map(value => value.split(';', 1)[0])
    .find(value => /^(?:__Secure-)?(?:better-auth|neon-auth)\.session_token=/u.test(value ?? ''))
  if (!cookie) throw createError({ statusCode: 503, statusMessage: 'Provisioning session is unavailable' })
  try {
    await neonAuthRequest('admin/create-user', { email, name: marker, role: 'user', password: accountToken() }, cookie)
  } finally {
    await neonAuthRequest('sign-out', {}, cookie).catch(() => undefined)
  }
}

async function provisionInvitedIdentity(hash: string, email: string) {
  // Commit the marker before calling the provider. A lost response can only be
  // reconciled to an identity carrying this invitation's server-generated marker.
  const { rows: [reservation] } = await database().query<{ marker: string }>(
    'SELECT marker FROM tinduh.reserve_invite_identity($1,$2)', [hash, email],
  )
  if (!reservation) throw createError({ statusCode: 409, statusMessage: 'This invitation cannot be attached to an existing account' })
  if (await boundIdentity(hash, email)) return
  try {
    await createProviderIdentity(email, reservation.marker)
  } catch (error) {
    if (await boundIdentity(hash, email)) return
    throw error
  }
  if (!await boundIdentity(hash, email)) {
    throw createError({ statusCode: 503, statusMessage: 'Account preparation is pending. Retry with the same invitation.' })
  }
}

export async function requireBoundInvite(hash: string, email: string) {
  const identity = await boundIdentity(hash, email)
  if (!identity) throw createError({ statusCode: 403, statusMessage: 'Prepare the invitation first' })
  return identity
}

export async function requestPasswordEmail(email: string) {
  await throttleAuth('reset-global', 'all', 60)
  await throttleAuth('reset-email', email, 4)
  await neonAuthRequest('request-password-reset', { email, redirectTo: new URL('/reset-password', appOrigin()).href })
}

export async function prepareInvite(hash: string, email: string) {
  await provisionInvitedIdentity(hash, email)
  await requestPasswordEmail(email)
}

export async function initializeMember(sql: PoolClient, userId: string) {
  await setAccountContext(sql, userId)
  await lockCatalog(sql)
  const catalog = await catalogRevision(sql)
  const study = new StudySession(await allVocabularyIds(sql), Date.now())
  await sql.query('INSERT INTO tinduh.user_study_state (user_id, checkpoint, catalog_revision) VALUES ($1, $2, $3)',
    [userId, JSON.stringify(study.snapshot()), catalog])
}

export async function completeInvite(token: string, email: string, password: string, otp?: string) {
  const hash = accountHash(token)
  await validateInvite(hash, email)
  const bound = await requireBoundInvite(hash, email)
  const identity = await verifyAccountPassword(email, password)
  if (identity.id !== bound) throw createError({ statusCode: 403, statusMessage: 'Invitation belongs to another identity' })
  if (!identity.verified && otp) await neonAuthRequest('email-otp/verify-email', { email, otp })
  await transact(async (sql) => {
    const { rows: [row] } = await sql.query<{ consumed: boolean }>('SELECT tinduh.consume_invite($1,$2,$3) AS consumed',
      [hash, email, identity.id])
    if (!row?.consumed) throw createError({ statusCode: 403, statusMessage: 'Invitation is invalid, used, or email is unverified' })
    await initializeMember(sql, identity.id)
  })
}
