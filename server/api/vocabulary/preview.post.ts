import { z } from 'zod'

const input = z.object({ raw: importText })

export default defineEventHandler(async (event) => {
  sameOrigin(event)
  return withStudyAccount(event, async (sql) => {
    const { raw } = await readValidatedBody(event, input.parse)
    const { added, updated, duplicates, errors } = await importPlan(sql, raw)
    return { added, updated, duplicates, errors }
  }, 'owner')
})
