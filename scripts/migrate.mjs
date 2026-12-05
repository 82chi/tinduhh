import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { Pool } from 'pg'

const url = process.env.DATABASE_MIGRATION_URL
const production = process.argv.includes('--production-cutover')
if (!url || new URL(url).hostname.includes('-pooler.')) {
  throw new Error('Set DATABASE_MIGRATION_URL to the direct connection for the intended Tinduh branch.')
}
if (process.env.TINDUH_MULTI_USER === 'true') {
  const { hostname, pathname } = new URL(url)
  const prodHost = 'ep-soft-dew-bie03mcd.c-5.ap-southeast-1.aws.neon.tech'
  if (production ? hostname !== prodHost || pathname !== '/tinduh' || process.env.TINDUH_ORIGIN !== 'https://tinduh.vercel.app'
    : hostname !== process.env.TINDUH_ISOLATED_DB_HOST || hostname === prodHost) {
    throw new Error('The direct endpoint does not match the migration target.')
  }
} else if (production) {
  throw new Error('Multi-user mode is required for the production cutover.')
}
const pool = new Pool({ connectionString: url, connectionTimeoutMillis: 15_000, max: 1 })
const directory = new URL('../db/migrations/', import.meta.url)
try {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    if (production) await client.query("SET LOCAL lock_timeout = '10s'")
    await client.query("SELECT pg_advisory_xact_lock(hashtext('tinduh-schema-migration'))")
    await client.query('CREATE SCHEMA IF NOT EXISTS tinduh')
    await client.query(`CREATE TABLE IF NOT EXISTS tinduh.schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now()
    )`)
    for (const name of (await readdir(directory)).filter(name => /^\d+_.*\.sql$/u.test(name)).sort()) {
      if (name === '005_freeze_legacy_writes.sql' && !production) continue
      if (/^00[234]_multi_user/u.test(name)) {
        if (process.env.TINDUH_MULTI_USER !== 'true') continue
      }
      if (name === '002_multi_user.sql') {
        const ownerId = process.env.TINDUH_OWNER_ID?.trim()
        const ownerEmail = process.env.TINDUH_OWNER_EMAIL?.trim().toLowerCase()
        if (!ownerId || !ownerEmail) throw new Error('The existing Owner identity is required.')
        await client.query("SELECT set_config('tinduh.migrate_owner_id',$1,true), set_config('tinduh.migrate_owner_email',$2,true)", [ownerId, ownerEmail])
      }
      const sql = await readFile(new URL(name, directory), 'utf8')
      const checksum = createHash('sha256').update(sql.replace(/\r\n/gu, '\n')).digest('hex')
      const { rows } = await client.query('SELECT checksum FROM tinduh.schema_migrations WHERE name = $1', [name])
      if (rows[0]) {
        if (rows[0].checksum !== checksum) throw new Error('Applied migration checksum mismatch: ' + name)
        console.log('Already applied:', name)
        continue
      }
      if (production && name === '002_multi_user.sql') {
        // Drain legacy mutations before copying the state and hold the lock until the write fence takes effect.
        await client.query('LOCK TABLE tinduh.study_state, tinduh.word_progress, tinduh.prestige_stamps, tinduh.request_receipts, tinduh.owner_sessions IN SHARE ROW EXCLUSIVE MODE')
        const { rows: [state] } = await client.query('SELECT revision FROM tinduh.study_state WHERE singleton')
        if (!state || String(state.revision) !== process.env.TINDUH_BACKUP_REVISION) {
          throw new Error('Study changed after the backup. Take a new backup before cutting over.')
        }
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
