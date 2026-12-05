import { z } from 'zod'

const input = z.object({ ids: z.array(z.string().min(1).max(1024).refine(id => !id.includes('\0'))).max(50) })

export default defineEventHandler(async (event) => {
  sameOrigin(event)
  return withStudyAccount(event, async (sql) => {
    const { ids } = await readValidatedBody(event, input.parse)
    return vocabularyRows(sql, ids)
  })
})
