import type { StudyBootstrap } from './study-contract'
import { decodeSnapshot, SYNC_CHUNK_BYTES, type StudySyncAccount, type StudySyncStart, type SyncEncoding, type SyncPlan } from './study-sync'
import type { VocabularyWord } from './vocabulary'

export type LoadedStudy = StudyBootstrap & {
  firstCard?: VocabularyWord, currentId?: string | null, catalogRevision?: number, account?: StudySyncAccount | null
}
export interface StudySyncTransport {
  start(encoding: SyncEncoding): Promise<StudySyncStart>
  legacy(): Promise<StudyBootstrap>
  chunk(revision: number, index: number, plan: SyncPlan, signal: AbortSignal):
    Promise<{ bytes: Uint8Array, headers: Headers }>
  revision(): Promise<number | { revision: number, catalogRevision?: number }>
}

const chunkConcurrency = 4
const statusOf = (error: unknown) => (error as { statusCode?: number } | null)?.statusCode

function verifyPlan(plan: SyncPlan, revision: number) {
  if (!Number.isSafeInteger(revision) || revision < 0 ||
    !Number.isSafeInteger(plan.bytes) || plan.bytes <= 0 ||
    plan.chunks !== Math.ceil(plan.bytes / SYNC_CHUNK_BYTES) ||
    !/^[0-9a-f]{64}$/u.test(plan.digest) ||
    (plan.encoding !== 'identity' && plan.encoding !== 'gzip')) {
    throw new Error('Invalid study sync manifest')
  }
}

async function decodePayload(payload: Uint8Array<ArrayBuffer>, plan: SyncPlan) {
  if (plan.bytes !== payload.byteLength) throw new Error('Incomplete study sync payload')
  const digest = await crypto.subtle.digest('SHA-256', payload)
  const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  if (actual !== plan.digest) throw new Error('Study sync checksum did not match')
  const bytes = plan.encoding === 'gzip'
    ? await new Response(new Blob([payload]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
    : payload
  return decodeSnapshot(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
}

async function readChunks(start: Extract<StudySyncStart, { kind: 'chunks' }>, transport: StudySyncTransport) {
  const { plan, revision } = start
  verifyPlan(plan, revision)
  const payload = new Uint8Array(plan.bytes)
  const controller = new AbortController()
  let next = 0
  async function collect() {
    while (!controller.signal.aborted && next < plan.chunks) {
      const index = next++
      const { bytes, headers } = await transport.chunk(revision, index, plan, controller.signal)
      const offset = index * SYNC_CHUNK_BYTES
      if (headers.get('x-tinduh-revision') !== String(revision) ||
        headers.get('x-tinduh-chunk-index') !== String(index) ||
        headers.get('x-tinduh-snapshot') !== plan.digest ||
        bytes.byteLength !== Math.min(SYNC_CHUNK_BYTES, plan.bytes - offset)) {
        throw new Error('Unexpected study sync chunk')
      }
      payload.set(bytes, offset)
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(chunkConcurrency, plan.chunks) }, collect))
  } catch (error) {
    controller.abort()
    throw error
  }
  return decodePayload(payload, plan)
}

export async function receiveStudySync(transport: StudySyncTransport, encoding: SyncEncoding): Promise<LoadedStudy> {
  for (let attempt = 0; attempt < 3; attempt++) {
    let start: StudySyncStart
    try {
      start = await transport.start(encoding)
    } catch (error) {
      if (statusOf(error) === 404) return transport.legacy()
      throw error
    }
    if (start.kind === 'inline') return start
    if (start.kind === 'packed') {
      const { payload, ...header } = start
      verifyPlan(header.plan, header.revision)
      if (header.plan.chunks !== 1 || typeof payload !== 'string' || payload.length > SYNC_CHUNK_BYTES) {
        throw new Error('Invalid inline study sync payload')
      }
      const bytes = Uint8Array.from(atob(payload), character => character.charCodeAt(0))
      return { ...header, study: await decodePayload(bytes, header.plan) }
    }
    if (start.kind !== 'chunks') throw new Error('Unsupported study sync response')
    try {
      const study = await readChunks(start, transport)
      const latest = await transport.revision()
      const revision = typeof latest === 'number' ? latest : latest.revision
      const catalog = typeof latest === 'number' ? undefined : latest.catalogRevision
      if (revision === start.revision && catalog === start.catalogRevision) return { ...start, study }
    } catch (error) {
      if (statusOf(error) !== 409) throw error
    }
  }
  throw new Error('Study changed during synchronization')
}

export function fetchStudySync(headers?: Record<string, string>, signal?: AbortSignal, bootstrap = false): Promise<LoadedStudy> {
  const options = { timeout: 15_000, retry: 0 as const, headers, signal }
  const encoding = typeof DecompressionStream === 'function' ? 'gzip' : 'identity'
  return receiveStudySync({
    async start(encoding) {
      const data = await $fetch<StudySyncStart>('/api/study/sync', { ...options, query: { encoding, bootstrap: bootstrap ? '1' : undefined } })
      if (bootstrap && data.account) options.headers = { 'X-Tinduh-Account': data.account.userId }
      return data
    },
    legacy: () => $fetch<StudyBootstrap>('/api/study', options),
    async chunk(revision, index, plan, signal) {
      const combined = new AbortController()
      const abort = () => combined.abort()
      const signals = options.signal ? [options.signal, signal] : [signal]
      for (const source of signals) {
        if (source.aborted) abort()
        else source.addEventListener('abort', abort, { once: true })
      }
      try {
        const response = await $fetch.raw<ArrayBuffer>('/api/study/sync/chunk', {
          ...options, signal: combined.signal, responseType: 'arrayBuffer',
          query: { revision, index, encoding: plan.encoding, digest: plan.digest, ...(plan.scopeKey ? { scopeKey: plan.scopeKey } : {}) },
        })
        if (!response._data) throw new Error('Missing study sync chunk')
        return { bytes: new Uint8Array(response._data), headers: response.headers }
      } finally {
        for (const source of signals) source.removeEventListener('abort', abort)
      }
    },
    revision: () => $fetch<{ revision: number, catalogRevision?: number }>('/api/study/revision', options),
  }, encoding)
}
