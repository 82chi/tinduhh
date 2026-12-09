import type { PoolClient } from 'pg'
import { SYNC_CHUNK_BYTES } from '../../app/utils/study-sync'

interface CatalogEntry { id: string, version: string }
const versionSql = "(xmin::text || ':' || updated_at::text) AS version"
const pageSize = 256

export async function checkCatalogGeneration(sql: PoolClient, generation: number) {
  if (process.env.TINDUH_OFFLINE_FIRST === 'false') throw createError({ statusCode: 404, statusMessage: 'Offline catalog is disabled' })
  await lockCatalog(sql)
  if (await catalogRevision(sql) !== generation) throw createError({ statusCode: 409, statusMessage: 'Vocabulary changed' })
}

export async function catalogPage(sql: PoolClient, generation: number, after?: string) {
  const { rows } = await sql.query<CatalogEntry>(
    `SELECT id, ${versionSql} FROM tinduh.words WHERE ($1::text IS NULL OR id > $1) ORDER BY id LIMIT $2`, [after, pageSize + 1],
  )
  const entries = []
  let bytes = 8192 // Leave room for JSON framing and the longest supported cursor.
  for (const row of rows.slice(0, pageSize)) {
    bytes += Buffer.byteLength(JSON.stringify(row)) + 1
    if (bytes > SYNC_CHUNK_BYTES) break
    entries.push(row)
  }
  return { generation, entries, next: entries.length < rows.length ? entries.at(-1)!.id : null }
}

export async function catalogWords(sql: PoolClient, ids: string[]) {
  const { rows } = await sql.query<CatalogEntry>(`SELECT id, ${versionSql} FROM tinduh.words WHERE id = ANY($1::text[])`, [ids])
  const versions = new Map(rows.map(row => [row.id, row.version]))
  const words = new Map((await vocabularyRows(sql, ids)).map(word => [word.id, word]))
  const encoded: string[] = []
  let bytes = 2
  for (const id of ids) {
    if (!words.has(id)) throw createError({ statusCode: 409, statusMessage: 'Vocabulary changed' })
    const item = JSON.stringify({ version: versions.get(id), word: words.get(id) })
    bytes += Buffer.byteLength(item) + Number(encoded.length > 0)
    if (bytes > SYNC_CHUNK_BYTES) {
      if (!encoded.length) throw createError({ statusCode: 413, statusMessage: 'Card is too large to download' })
      break
    }
    encoded.push(item)
  }
  return '[' + encoded.join(',') + ']'
}
