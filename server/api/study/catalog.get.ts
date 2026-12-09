import { z } from 'zod'

const query = z.object({ generation: z.coerce.number().int().min(0), after: z.string().min(1).max(1024).optional() })

export default defineEventHandler(async event => {
  requireMultiUser()
  return withStudyAccount(event, async sql => {
    const { generation, after } = await getValidatedQuery(event, query.parse)
    await checkCatalogGeneration(sql, generation)
    return catalogPage(sql, generation, after)
  }, undefined, undefined, true)
})
