import { z } from 'zod'

const input = z.object({ id: z.string().uuid(), raw: importText })

export default defineEventHandler(async (event) => {
  sameOrigin(event)
  return withStudyAccount(event, async (sql, account) => {
    const { id, raw } = await readValidatedBody(event, input.parse)
    return recordImport(sql, id, raw, account)
  }, 'owner')
})
