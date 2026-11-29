import { z } from 'zod'

const input = z.object({ raw: importText })

export default defineEventHandler(async (event) => {
  await requireOwner(event)
  sameOrigin(event)
  const { raw } = await readValidatedBody(event, input.parse)
  const { added, updated, duplicates, errors } = await importPlan(database(), raw)
  return { added, updated, duplicates, errors }
})
