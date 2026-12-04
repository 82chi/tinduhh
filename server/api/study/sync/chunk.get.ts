import { send } from 'h3'
import { z } from 'zod'

const integer = z.string().regex(/^(?:0|[1-9][0-9]*)$/u).transform(Number).pipe(z.number().int().nonnegative())
const query = z.object({
  revision: integer, index: integer, encoding: z.enum(['identity', 'gzip']),
  digest: z.string().regex(/^[0-9a-f]{64}$/u),
})

export default defineEventHandler(async (event) => {
  await requireOwner(event)
  if (!splitStudySyncEnabled()) throw createError({ statusCode: 404, statusMessage: 'Split study sync is disabled' })
  const { revision, index, encoding, digest } = await getValidatedQuery(event, query.parse)
  const bytes = await readStudyChunk(revision, index, encoding, digest)
  setResponseHeader(event, 'X-Tinduh-Revision', String(revision))
  setResponseHeader(event, 'X-Tinduh-Chunk-Index', String(index))
  setResponseHeader(event, 'X-Tinduh-Snapshot', digest)
  return send(event, bytes, 'application/octet-stream')
})
