import { z } from 'zod'

const query = z.object({ encoding: z.enum(['identity', 'gzip']).default('identity') })

export default defineEventHandler(async (event) => {
  await requireOwner(event)
  if (!splitStudySyncEnabled()) throw createError({ statusCode: 404, statusMessage: 'Split study sync is disabled' })
  const { encoding } = await getValidatedQuery(event, query.parse)
  const body = await startStudySync(encoding)
  setResponseHeader(event, 'Content-Type', 'application/json; charset=utf-8')
  return body
})
