import { send } from 'h3'
import { z } from 'zod'

const integer = z.string().regex(/^(?:0|[1-9][0-9]*)$/u).transform(Number).pipe(z.number().int().nonnegative())
const query = z.object({
  revision: integer, index: integer, encoding: z.enum(['identity', 'gzip']),
  digest: z.string().regex(/^[0-9a-f]{64}$/u),
  scopeKey: z.string().regex(/^[0-9a-f]{64}$/u).optional(),
})

export default defineEventHandler(async (event) => {
  const bytes = await withStudyAccount(event, async (sql, account) => {
    if (!splitStudySyncEnabled()) throw createError({ statusCode: 404, statusMessage: 'Split study sync is disabled' })
    const { revision, index, encoding, digest, scopeKey } = await getValidatedQuery(event, query.parse)
    const result = await readStudyChunk(sql, revision, index, encoding, digest, scopeKey, account)
    setResponseHeader(event, 'X-Tinduh-Revision', String(revision))
    setResponseHeader(event, 'X-Tinduh-Chunk-Index', String(index))
    setResponseHeader(event, 'X-Tinduh-Snapshot', digest)
    return result
  }, undefined, undefined, true)
  return send(event, bytes, 'application/octet-stream')
})
