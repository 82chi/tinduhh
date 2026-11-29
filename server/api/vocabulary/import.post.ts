import { z } from 'zod'

const input = z.object({ id: z.string().uuid(), raw: importText })

export default defineEventHandler(async (event) => {
  await requireOwner(event)
  sameOrigin(event)
  const { id, raw } = await readValidatedBody(event, input.parse)
  return transact(sql => recordImport(sql, id, raw))
})
