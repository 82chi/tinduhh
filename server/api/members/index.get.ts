export default defineEventHandler(async event => {
  requireMultiUser()
  return withStudyAccount(event, async sql => {
    const invitations = await sql.query(`SELECT token_hash AS id,email,created_at AS "createdAt",expires_at AS "expiresAt",
      CASE WHEN consumed_at IS NOT NULL THEN 'Accepted' WHEN revoked_at IS NOT NULL THEN 'Revoked'
           WHEN expires_at <= now() THEN 'Expired' ELSE 'Pending' END AS status
      FROM tinduh.invitations ORDER BY created_at DESC LIMIT 200`)
    const members = await sql.query('SELECT id,email,joined_at AS "joinedAt",suspended FROM tinduh.owner_member_directory()')
    return { invitations: invitations.rows, members: members.rows }
  }, 'owner')
})
