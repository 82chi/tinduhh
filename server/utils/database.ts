import { Pool, type PoolClient } from 'pg'

let pool: Pool | undefined

export type DatabaseTiming = (name: string, elapsed: number) => void

export const multiUserEnabled = () => process.env.TINDUH_MULTI_USER === 'true'

const productionEndpoint = 'ep-soft-dew-bie03mcd.'
const productionHosts = new Set([
  `${productionEndpoint}c-5.ap-southeast-1.aws.neon.tech`,
  `${productionEndpoint}neonauth.c-5.ap-southeast-1.aws.neon.tech`,
])

const productionCutover = () => process.env.TINDUH_PRODUCTION_CUTOVER === 'true'

export function multiUserHostAllowed(host: string, isolatedHost: string | undefined) {
  if (host.startsWith(productionEndpoint)) {
    return productionHosts.has(host) && process.env.VERCEL_ENV === 'production' &&
      process.env.TINDUH_ORIGIN === 'https://tinduh.vercel.app' &&
      productionCutover()
  }
  return !productionCutover() && host === isolatedHost
}

export function database() {
  if (pool) return pool
  const url = multiUserEnabled() && productionCutover() ? process.env.TINDUH_RUNTIME_DATABASE_URL : process.env.DATABASE_URL
  if (!url) throw createError({ statusCode: 503, statusMessage: 'Database is not configured' })
  if (multiUserEnabled()) {
    const connection = new URL(url)
    const directHost = connection.hostname.replace('-pooler.', '.')
    if (!multiUserHostAllowed(directHost, process.env.TINDUH_ISOLATED_DB_HOST) ||
      connection.username !== 'tinduh_runtime' || (productionCutover() && connection.pathname !== '/tinduh')) {
      throw createError({ statusCode: 503, statusMessage: 'The configured database and restricted runtime role are required' })
    }
  }
  pool = new Pool({
    connectionString: url,
    max: 4,
    connectionTimeoutMillis: 12_000,
    idleTimeoutMillis: 30_000,
  })
  pool.on('error', () => console.error('Tinduh: idle database connection was closed.'))
  return pool
}

export async function transact<T>(run: (client: PoolClient) => Promise<T>, timing?: DatabaseTiming, boundedStudyRead = false): Promise<T> {
  const started = performance.now()
  const client = await database().connect()
  timing?.('db_connect', performance.now() - started)
  try {
    const begin = performance.now()
    await client.query('BEGIN')
    if (boundedStudyRead) await client.query("SET LOCAL lock_timeout = '3s'; SET LOCAL statement_timeout = '8s'")
    timing?.('db_begin', performance.now() - begin)
    const result = await run(client)
    const commit = performance.now()
    await client.query('COMMIT')
    timing?.('db_commit', performance.now() - commit)
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    const code = (error as { code?: string } | null)?.code
    if (boundedStudyRead && (code === '55P03' || code === '57014')) {
      throw createError({ statusCode: 503, statusMessage: 'Study database is temporarily busy' })
    }
    throw error
  } finally {
    client.release()
  }
}
