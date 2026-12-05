import { z } from 'zod'

const input = z.object({ memberId: z.string().uuid(), suspended: z.boolean() }).strict()

export default defineEventHandler(async (event) => {
  requireMultiUser()
  sameOrigin(event)
  return withStudyAccount(event, async (sql) => {
    const request = await readValidatedBody(event, input.parse)
    const { rows: [row] } = await sql.query<{ changed: boolean }>('SELECT tinduh.change_member_status($1,$2) AS changed',
      [request.memberId, request.suspended])
    if (!row?.changed) throw createError({ statusCode: 404, statusMessage: 'Member not found' })
    return { changed: true }
  }, 'owner')
})
