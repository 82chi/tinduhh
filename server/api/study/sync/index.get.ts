import { z } from 'zod'

const query = z.object({ encoding: z.enum(['identity', 'gzip']).default('identity'), bootstrap: z.literal('1').optional() })

export default defineEventHandler(async (event) => {
  const started = performance.now()
  const timings: string[] = []
  const timing = process.env.TINDUH_STARTUP_TIMING === 'true'
    ? (name: string, elapsed: number) => timings.push(`${name};dur=${elapsed.toFixed(1)}`)
    : undefined
  privateResponse(event)
  const body = await withStudyAccount(event, async (sql, account) => {
    if (!splitStudySyncEnabled()) throw createError({ statusCode: 404, statusMessage: 'Split study sync is disabled' })
    const { encoding, bootstrap } = await getValidatedQuery(event, query.parse)
    return startStudySync(sql, encoding, account, bootstrap ? (account ? describeAccount(account) : null) : undefined, timing)
  }, undefined, timing)
  if (timing) {
    timing('handler', performance.now() - started)
    setResponseHeader(event, 'Server-Timing', timings.join(', '))
  }
  setResponseHeader(event, 'Content-Type', 'application/json; charset=utf-8')
  return body
})
