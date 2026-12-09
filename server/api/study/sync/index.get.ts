import { z } from 'zod'

const query = z.object({ encoding: z.enum(['identity', 'gzip']).default('identity'), bootstrap: z.literal('1').optional() })

export default defineEventHandler(async (event) => {
  const started = performance.now()
  const timings: string[] = []
  const reference = getRequestHeader(event, 'x-tinduh-sync-id')
  const syncId = reference && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(reference)
    ? reference : undefined
  const emitTiming = process.env.TINDUH_STARTUP_TIMING === 'true'
  const timing = (name: string, elapsed: number) => timings.push(`${name};dur=${elapsed.toFixed(1)}`)
  let status = 200
  if (syncId) setResponseHeader(event, 'X-Tinduh-Sync-Id', syncId)
  privateResponse(event)
  try {
    const body = await withStudyAccount(event, async (sql, account) => {
      if (!splitStudySyncEnabled()) throw createError({ statusCode: 404, statusMessage: 'Split study sync is disabled' })
      const { encoding, bootstrap } = await getValidatedQuery(event, query.parse)
      return startStudySync(sql, encoding, account, bootstrap ? (account ? describeAccount(account, event) : null) : undefined, timing)
    }, undefined, timing, true)
    setResponseHeader(event, 'Content-Type', 'application/json; charset=utf-8')
    return body
  } catch (error) {
    status = (error as { statusCode?: number } | null)?.statusCode ?? 500
    throw error
  } finally {
    const elapsed = performance.now() - started
    timing('handler', elapsed)
    if (emitTiming) setResponseHeader(event, 'Server-Timing', timings.join(', '))
    if ((status >= 500 || (status === 200 && elapsed >= 5000)) && (syncId || Math.random() < 0.02)) {
      console.warn(JSON.stringify({ event: 'study_bootstrap', syncId, status, timings, deployment: process.env.VERCEL_DEPLOYMENT_ID }))
    }
  }
})
