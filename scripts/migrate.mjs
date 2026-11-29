import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { Pool } from 'pg'

const url = process.env.DATABASE_MIGRATION_URL
if (!url || new URL(url).hostname.includes('-pooler.')) {
  throw new Error('Set DATABASE_MIGRATION_URL to the direct connection for the intended Tinduh branch.')
}
const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 15_000, max: 1 })
const directory = new URL('../db/migrations/', import.meta.url)
try {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query("SELECT pg_advisory_xact_lock(hashtext('tinduh-schema-migration'))")
    await client.query('CREATE SCHEMA IF NOT EXISTS tinduh')
    await client.query(`CREATE TABLE IF NOT EXISTS tinduh.schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
    )`)
    for (const name of (await readdir(directory)).filter(name => /^\d+_.*\.sql$/u.test(name)).sort()) {
      const sql = await readFile(new URL(name, directory), 'utf8')
      const checksum = createHash('sha256').update(sql.replace(/\r\n/gu, '\n')).digest('hex')
      const { rows } = await client.query('SELECT checksum FROM tinduh.schema_migrations WHERE name = $1', [name])
      if (rows[0]) {
        if (rows[0].checksum !== checksum) throw new Error('Applied migration checksum mismatch: ' + name)
        console.log('Already applied:', name)
        continue
      }
      await client.query(sql)
      await client.query('INSERT INTO tinduh.schema_migrations (name, checksum) VALUES ($1, $2)', [name, checksum])
      console.log('Applied:', name)
    }
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
} catch (error) {
  console.error('Tinduh migration failed.', error.code ?? error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
