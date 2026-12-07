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
export const statusOf = (error: unknown) => (error as { statusCode?: number } | null)?.statusCode

export class StudySyncResponseError extends Error {}

export function studyRecoveryDelay(error: unknown, retries: number, now = Date.now(), random = Math.random()): number | undefined {
  if (retries >= 2) return
  const failure = error as { name?: string, response?: { headers: Headers } } | null
  const status = statusOf(error)
  const transient = error instanceof StudySyncResponseError ||
    (status === undefined && (failure?.name === 'TimeoutError' || failure?.name === 'FetchError')) ||
    (status !== undefined && [408, 409, 425, 429, 500, 502, 503, 504].includes(status))
  if (!transient) return
  const retryAfter = failure?.response?.headers.get('retry-after')
  const wait = retryAfter && (/^\d+$/u.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - now)
  if (typeof wait === 'number' && wait > 30_000) return
  return Math.max(wait || (status === 429 ? 5000 : 0), (600 + 300 * random) * 2 ** retries)
}

export function requireStudyAck(ack: unknown, expectedRevision: number): asserts ack is { appliedRevision: number, revision: number } {
  const receipt = ack as { appliedRevision?: number, revision?: number } | null
  if (receipt?.appliedRevision !== expectedRevision || !Number.isSafeInteger(receipt.revision) ||
    receipt.revision! < expectedRevision) throw new StudySyncResponseError('Invalid study command receipt')
}

export function createStudySyncDeadline(parent?: AbortSignal, timeout = 15_000) {
  const controller = new AbortController()
  const { signal } = controller
  const expiresAt = Date.now() + timeout
  let error: DOMException | undefined

  function abort(reason: DOMException) {
    if (signal.aborted) return
    error = reason
    controller.abort()
  }
  const cancel = () => abort(new DOMException('Study synchronization cancelled', 'AbortError'))
  const timeOut = () => abort(new DOMException('Study synchronization timed out', 'TimeoutError'))

  function expireIfOverdue() {
    if (Date.now() >= expiresAt) timeOut()
    return error?.name === 'TimeoutError'
  }

  function check() {
    expireIfOverdue()
    if (error) throw error
  }

  async function run<T>(operation: () => Promise<T>) {
    if (parent?.aborted) cancel()
    check()
    parent?.addEventListener('abort', cancel, { once: true })
    const timer = setTimeout(timeOut, Math.max(0, expiresAt - Date.now()))
    let rejectOnAbort: (() => void) | undefined
    const interrupted = new Promise<never>((_, reject) => {
      rejectOnAbort = () => reject(error)
      signal.addEventListener('abort', rejectOnAbort, { once: true })
    })
    try {
      // A suspended stream or other task can settle late even after its signal is aborted.
      const result = await Promise.race([Promise.resolve().then(() => {
        check()
        return operation()
      }), interrupted])
      check()
      return result
    } finally {
      clearTimeout(timer)
      parent?.removeEventListener('abort', cancel)
      if (rejectOnAbort) signal.removeEventListener('abort', rejectOnAbort)
    }
  }

  return { signal, check, expireIfOverdue, run }
}

export type StudySyncDeadline = ReturnType<typeof createStudySyncDeadline>

function verifyPlan(plan: SyncPlan, revision: number) {
  if (!Number.isSafeInteger(revision) || revision < 0 ||
    !Number.isSafeInteger(plan.bytes) || plan.bytes <= 0 ||
    plan.chunks !== Math.ceil(plan.bytes / SYNC_CHUNK_BYTES) ||
    !/^[0-9a-f]{64}$/u.test(plan.digest) ||
    (plan.encoding !== 'identity' && plan.encoding !== 'gzip')) {
    throw new StudySyncResponseError('Invalid study sync manifest')
  }
}

async function decodePayload(payload: Uint8Array<ArrayBuffer>, plan: SyncPlan) {
  if (plan.bytes !== payload.byteLength) throw new StudySyncResponseError('Incomplete study sync payload')
  const digest = await crypto.subtle.digest('SHA-256', payload)
  const actual = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  if (actual !== plan.digest) throw new StudySyncResponseError('Study sync checksum did not match')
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
        throw new StudySyncResponseError('Unexpected study sync chunk')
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
    if (!start || !Number.isSafeInteger(start.revision) || start.revision < 0) {
      throw new StudySyncResponseError('Invalid study sync response')
    }
    if (start.kind === 'inline') return start
    if (start.kind === 'packed') {
      const { payload, ...header } = start
      verifyPlan(header.plan, header.revision)
      if (header.plan.chunks !== 1 || typeof payload !== 'string' || payload.length > SYNC_CHUNK_BYTES) {
        throw new StudySyncResponseError('Invalid inline study sync payload')
      }
      const bytes = Uint8Array.from(atob(payload), character => character.charCodeAt(0))
      return { ...header, study: await decodePayload(bytes, header.plan) }
    }
    if (start.kind !== 'chunks') throw new StudySyncResponseError('Unsupported study sync response')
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
  throw new StudySyncResponseError('Study changed during synchronization')
}

export function fetchStudySync(headers?: Record<string, string>, signal?: AbortSignal, bootstrap = false, syncId?: string): Promise<LoadedStudy> {
  const deadline = createStudySyncDeadline(signal)
  const options = { retry: 0 as const, headers: syncId ? { ...headers, 'X-Tinduh-Sync-Id': syncId } : headers, signal: deadline.signal }
  const encoding = typeof DecompressionStream === 'function' ? 'gzip' : 'identity'
  return deadline.run(() => receiveStudySync({
    async start(encoding) {
      deadline.check()
      const data = await $fetch<StudySyncStart>('/api/study/sync', { ...options, query: { encoding, bootstrap: bootstrap ? '1' : undefined } })
      if (bootstrap && data?.account) options.headers = { ...options.headers, 'X-Tinduh-Account': data.account.userId }
      return data
    },
    legacy: () => $fetch<StudyBootstrap>('/api/study', options),
    async chunk(revision, index, plan, signal) {
      const combined = new AbortController()
      const abort = () => combined.abort()
      const signals = [options.signal, signal]
      for (const source of signals) {
        if (source.aborted) abort()
        else source.addEventListener('abort', abort, { once: true })
      }
      try {
        const response = await $fetch.raw<ArrayBuffer>('/api/study/sync/chunk', {
          ...options, signal: combined.signal, responseType: 'arrayBuffer',
          query: { revision, index, encoding: plan.encoding, digest: plan.digest, ...(plan.scopeKey ? { scopeKey: plan.scopeKey } : {}) },
        })
        if (!response._data) throw new StudySyncResponseError('Missing study sync chunk')
        return { bytes: new Uint8Array(response._data), headers: response.headers }
      } finally {
        for (const source of signals) source.removeEventListener('abort', abort)
      }
    },
    revision: () => $fetch<{ revision: number, catalogRevision?: number }>('/api/study/revision', options),
  }, encoding))
}
