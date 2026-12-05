import { z } from 'zod'

const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('issue'), email: z.string().trim().email().max(254) }).strict(),
  z.object({ action: z.literal('revoke'), invitationId: z.string().regex(/^[0-9a-f]{64}$/u) }).strict(),
])

export default defineEventHandler(async (event) => {
  requireMultiUser()
  sameOrigin(event)
  return withStudyAccount(event, async (sql, account) => {
    const request = await readValidatedBody(event, input.parse)
    if (request.action === 'revoke') {
      const result = await sql.query('UPDATE tinduh.invitations SET revoked_at = now() WHERE token_hash = $1 AND consumed_at IS NULL AND revoked_at IS NULL', [request.invitationId])
      return { revoked: result.rowCount === 1 }
    }
    requireInvitations()
    await throttleAuth('invite-issue', account!.userId, 20, sql)
    const token = accountToken()
    const invitationId = accountHash(token)
    const email = normalizeAddress(request.email)
    await sql.query("SELECT pg_advisory_xact_lock(hashtext('tinduh-invite-provision'), hashtext($1))", [email])
    const { rows: [previous] } = await sql.query<{ token_hash: string }>(`SELECT token_hash FROM tinduh.invitations
      WHERE email=$1 AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1`, [email])
    await sql.query('UPDATE tinduh.invitations SET revoked_at=now() WHERE email=$1 AND consumed_at IS NULL AND revoked_at IS NULL', [email])
    const { rows: [invite] } = await sql.query<{ expires_at: Date }>(
      'INSERT INTO tinduh.invitations (token_hash,email,issued_by) VALUES ($1,$2,tinduh.actor_id()) RETURNING expires_at',
      [invitationId, email],
    )
    if (previous) await sql.query('SELECT tinduh.carry_invite_identity($1,$2)', [previous.token_hash, invitationId])
    return { invitationId, url: new URL('/join#' + token, appOrigin()).href, expiresAt: invite!.expires_at }
  }, 'owner')
})
