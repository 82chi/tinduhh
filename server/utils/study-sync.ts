import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { createError } from 'h3'
import type { StudySnapshot } from '../../app/utils/study'
import { encodeSnapshot, SYNC_CHUNK_BYTES, type StudySyncStart, type SyncEncoding, type SyncPlan } from '../../app/utils/study-sync'
import { database, transact } from './database'
import { loadStudy, lockStudy, selectiveStudyEnabled } from './study-db'
import { vocabularyRows } from './vocabulary-db'

const compress = promisify(gzip)
const staleSync = () => createError({ statusCode: 409, statusMessage: 'Study changed during synchronization' })

interface PackedStudy {
  plan: SyncPlan
  body: Buffer
}

let latest: { revision: number, encodings: Map<SyncEncoding, Promise<PackedStudy>> } | undefined

export async function packStudySnapshot(study: StudySnapshot, encoding: SyncEncoding): Promise<PackedStudy> {
  const encoded = Buffer.from(encodeSnapshot(study))
  const body = encoding === 'gzip' ? await compress(encoded, { level: 3 }) : encoded
  const digest = createHash('sha256').update(body).digest('hex')
  return { plan: { encoding, bytes: body.length, chunks: Math.ceil(body.length / SYNC_CHUNK_BYTES), digest }, body }
}

function packedRevision(revision: number, encoding: SyncEncoding, read: () => Promise<StudySnapshot>) {
  if (!latest || latest.revision < revision) latest = { revision, encodings: new Map() }
  const cache = latest.revision === revision ? latest.encodings : undefined
  const existing = cache?.get(encoding)
  if (existing) return existing
  const packed = read().then(study => packStudySnapshot(study, encoding)).catch((error: unknown) => {
    if (cache?.get(encoding) === packed) cache?.delete(encoding)
    throw error
  })
  cache?.set(encoding, packed)
  return packed
}

export const splitStudySyncEnabled = () => process.env.TINDUH_SPLIT_SYNC !== 'false'

export async function startStudySync(encoding: SyncEncoding): Promise<string> {
  const { header, snapshot } = await transact(async (sql) => {
    const row = await lockStudy(sql, false)
    const study = await loadStudy(sql, row)
    const id = study.currentId
    const firstCard = id ? (await vocabularyRows(sql, [id]))[0] : undefined
    return {
      header: {
        revision: row.revision, audioEnabled: row.audio_enabled, selectiveStudyEnabled: selectiveStudyEnabled(),
        total: study.total, counts: study.counts, category: study.category, currentId: id ?? null,
        stampCount: study.stamps.length, firstCard,
      },
      snapshot: study.snapshot(),
    }
  })
  return serializeStudyStart(header, snapshot, () => packedRevision(header.revision, encoding, async () => snapshot))
}

type StartHeader = Omit<StudySyncStart, 'kind' | 'study' | 'plan' | 'payload'>

export async function serializeStudyStart(header: StartHeader, snapshot: StudySnapshot, pack: () => Promise<PackedStudy>) {
  // Avoid building a very large legacy JSON string only to throw it away.
  if (snapshot.knownWordCount <= 4096) {
    const inline = JSON.stringify({ ...header, kind: 'inline', study: snapshot } satisfies StudySyncStart)
    if (Buffer.byteLength(inline) <= SYNC_CHUNK_BYTES) return inline
  }
  const { plan, body } = await pack()
  // A complete compressed snapshot can avoid both chunk and revision requests.
  if (plan.encoding === 'gzip' && 4 * Math.ceil(plan.bytes / 3) < SYNC_CHUNK_BYTES) {
    const packed = JSON.stringify({ ...header, kind: 'packed', plan, payload: body.toString('base64') } satisfies StudySyncStart)
    if (Buffer.byteLength(packed) <= SYNC_CHUNK_BYTES) return packed
  }
  const chunked = JSON.stringify({ ...header, kind: 'chunks', plan } satisfies StudySyncStart)
  if (Buffer.byteLength(chunked) <= SYNC_CHUNK_BYTES) return chunked
  return JSON.stringify({ ...header, firstCard: undefined, kind: 'chunks', plan } satisfies StudySyncStart)
}

export async function readStudyChunk(revision: number, index: number, encoding: SyncEncoding, digest: string) {
  const { rows } = await database().query<{ revision: number }>('SELECT revision FROM tinduh.study_state WHERE singleton')
  if (rows[0]?.revision !== revision) throw staleSync()
  const { plan, body } = await packedRevision(revision, encoding, () => transact(async (sql) => {
    const row = await lockStudy(sql, false)
    if (row.revision !== revision) throw staleSync()
    return (await loadStudy(sql, row)).snapshot()
  }))
  if (plan.digest !== digest) throw staleSync()
  if (index >= plan.chunks) throw createError({ statusCode: 416, statusMessage: 'Study chunk is out of range' })
  return body.subarray(index * SYNC_CHUNK_BYTES, (index + 1) * SYNC_CHUNK_BYTES)
}
