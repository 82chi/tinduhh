import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { PoolClient } from 'pg'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { createError } from 'h3'
import type { StudySnapshot } from '../../app/utils/study'
import { encodeSnapshot, SYNC_CHUNK_BYTES, type StudySyncAccount, type StudySyncStart, type SyncEncoding, type SyncPlan } from '../../app/utils/study-sync'
import type { DatabaseTiming } from './database'
import { applyCatalog, catalogRevision, loadStudy, lockStudy, selectiveStudyEnabled, type StudyScope } from './study-db'
import { vocabularyRows } from './vocabulary-db'

const compress = promisify(gzip)
const staleSync = () => createError({ statusCode: 409, statusMessage: 'Study changed during synchronization' })

interface PackedStudy {
  plan: SyncPlan
  body: Buffer
}

let latest: { revision: number, encodings: Map<SyncEncoding, Promise<PackedStudy>> } | undefined
const scopedPacks = new Map<string, Promise<PackedStudy>>()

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

function scopeKey(scope: StudyScope, revision: number, catalog: number, encoding: SyncEncoding, digest: string) {
  const secret = process.env.TINDUH_AUTH_RATE_SECRET
  if (!secret || secret.length < 32) throw createError({ statusCode: 503, statusMessage: 'Study sync signing is not configured' })
  return createHmac('sha256', secret).update(JSON.stringify(['study-sync-v1', scope.userId, revision, catalog, encoding, digest])).digest('hex')
}

function scopedPack(scope: StudyScope, revision: number, catalog: number, encoding: SyncEncoding, read: () => Promise<StudySnapshot>) {
  const key = JSON.stringify(['study-sync-v1', scope.userId, revision, catalog, encoding])
  const existing = scopedPacks.get(key)
  if (existing) return existing
  const pending = read().then(study => packStudySnapshot(study, encoding)).then(({ plan, body }) => ({
    plan: { ...plan, scopeKey: scopeKey(scope, revision, catalog, encoding, plan.digest) }, body,
  })).catch((error: unknown) => {
    if (scopedPacks.get(key) === pending) scopedPacks.delete(key)
    throw error
  })
  scopedPacks.set(key, pending)
  if (scopedPacks.size > 4) {
    const oldest = scopedPacks.keys().next().value
    if (oldest !== undefined) scopedPacks.delete(oldest)
  }
  return pending
}

export async function startStudySync(sql: PoolClient, encoding: SyncEncoding, scope?: StudyScope, account?: StudySyncAccount | null, timing?: DatabaseTiming): Promise<string> {
  let start = performance.now()
  const mark = (name: string) => { const now = performance.now(); timing?.(name, now - start); start = now }
  const row = await lockStudy(sql, Boolean(scope), scope)
  mark('study_lock')
  const study = await loadStudy(sql, row, scope)
  mark('study_restore')
  await applyCatalog(sql, row, study, scope)
  mark('catalog')
  const id = study.currentId
  const firstCard = id ? (await vocabularyRows(sql, [id]))[0] : undefined
  mark('first_card')
  const header = {
    revision: row.revision, audioEnabled: row.audio_enabled, selectiveStudyEnabled: selectiveStudyEnabled(),
    total: study.total, counts: study.counts, category: study.category, currentId: id ?? null,
    stampCount: study.stamps.length, firstCard, catalogRevision: row.catalog_revision, account,
  }
  const snapshot = study.snapshot()
  const body = await serializeStudyStart(header, snapshot, () => scope
    ? scopedPack(scope, row.revision, row.catalog_revision ?? 0, encoding, async () => snapshot)
    : packedRevision(row.revision, encoding, async () => snapshot))
  mark('serialize')
  return body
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

export async function readStudyChunk(sql: PoolClient, revision: number, index: number, encoding: SyncEncoding, digest: string, key?: string, scope?: StudyScope) {
  const row = await lockStudy(sql, false, scope)
  if (row.revision !== revision) throw staleSync()
  const restore = async () => (await loadStudy(sql, row, scope)).snapshot()
  const catalog = row.catalog_revision ?? 0
  if (scope) {
    const expected = scopeKey(scope, revision, catalog, encoding, digest)
    if (!key || key.length !== expected.length || !timingSafeEqual(Buffer.from(key), Buffer.from(expected)) ||
      await catalogRevision(sql) !== catalog) throw staleSync()
  }
  const { plan, body } = await (scope ? scopedPack(scope, revision, catalog, encoding, restore) : packedRevision(revision, encoding, restore))
  if (plan.digest !== digest) throw staleSync()
  if (index >= plan.chunks) throw createError({ statusCode: 416, statusMessage: 'Study chunk is out of range' })
  return body.subarray(index * SYNC_CHUNK_BYTES, (index + 1) * SYNC_CHUNK_BYTES)
}
