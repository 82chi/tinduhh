import { z } from 'zod'

const input = z.object({ generation: z.number().int().min(0),
  ids: z.array(z.string().min(1).max(1024).refine(id => !id.includes('\0'))).min(1).max(128) })

export default defineEventHandler(async event => {
  sameOrigin(event)
  requireMultiUser()
  return withStudyAccount(event, async sql => {
    const { generation, ids } = await readValidatedBody(event, input.parse)
    await checkCatalogGeneration(sql, generation)
    const body = await catalogWords(sql, ids)
    setResponseHeader(event, 'Content-Type', 'application/json; charset=utf-8')
    return body
  }, 'command', undefined, true)
})
