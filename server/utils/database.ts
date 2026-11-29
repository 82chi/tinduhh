import { Pool, type PoolClient } from 'pg'

let pool: Pool | undefined

export function database() {
  if (pool) return pool
  const url = process.env.DATABASE_URL
  if (!url) throw createError({ statusCode: 503, statusMessage: 'Database is not configured' })
  pool = new Pool({
    connectionString: url,
    max: 4,
    connectionTimeoutMillis: 12_000,
    idleTimeoutMillis: 30_000,
  })
  pool.on('error', () => console.error('Tinduh: idle database connection was closed.'))
  return pool
}

export async function transact<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await database().connect()
  try {
    await client.query('BEGIN')
    const result = await run(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}
