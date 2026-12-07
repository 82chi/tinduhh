import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { sampleWords } from '../app/data/sample'
import { StudySession } from '../app/utils/study'
import { decodeSnapshot, encodeSnapshot, SYNC_CHUNK_BYTES, type StudySyncStart } from '../app/utils/study-sync'
import { createStudySyncDeadline, fetchStudySync, receiveStudySync, requireStudyAck, studyRecoveryDelay,
  StudySyncResponseError, type StudySyncTransport } from '../app/utils/study-sync-client'
import { packStudySnapshot, serializeStudyStart } from '../server/utils/study-sync'

const header = { revision: 12, audioEnabled: false, total: 4, counts: { dope: 0, nope: 0, unseen: 4 },
  category: null, currentId: 'a', stampCount: 0 } as const

test('startup retry is bounded, respects Retry-After, and stops on authorization errors', () => {
  for (const statusCode of [408, 409, 425, 500, 502, 503, 504]) {
    assert.equal(studyRecoveryDelay({ statusCode }, 0, 0, 0.5), 750)
    assert.equal(studyRecoveryDelay({ statusCode }, 1, 0, 0.5), 1500)
    assert.equal(studyRecoveryDelay({ statusCode }, 2, 0, 0.5), undefined)
  }
  for (const statusCode of [400, 401, 403, 413, 422]) assert.equal(studyRecoveryDelay({ statusCode }, 0), undefined)
  assert.equal(studyRecoveryDelay({ name: 'AbortError' }, 0), undefined)
  assert.equal(studyRecoveryDelay({ name: 'FetchError' }, 0, 0, 0.5), 750)
  assert.equal(studyRecoveryDelay(new DOMException('', 'TimeoutError'), 0, 0, 0.5), 750)
  const rateLimit = (value: string) => ({ statusCode: 429, response: { headers: new Headers({ 'Retry-After': value }) } })
  assert.equal(studyRecoveryDelay(rateLimit('9'), 0), 9000)
  assert.equal(studyRecoveryDelay(rateLimit('Thu, 01 Jan 1970 00:00:09 GMT'), 0, 1000), 8000)
  assert.equal(studyRecoveryDelay(rateLimit('60'), 0), undefined)
})

test('only a receipt for the expected revision acknowledges an outbox operation', () => {
  requireStudyAck({ appliedRevision: 8, revision: 13 }, 8)
  for (const receipt of [null, '<html/>', {}, { appliedRevision: 3, revision: 8 },
    { appliedRevision: 8, revision: 7 }, { appliedRevision: 8, revision: Infinity }]) {
    assert.throws(() => requireStudyAck(receipt, 8), StudySyncResponseError)
  }
})

test('sync deadline settles even when the underlying task ignores abort', async () => {
  const deadline = createStudySyncDeadline(undefined, 30)
  let finish!: (value: string) => void
  const oldResponse = new Promise<string>(resolve => { finish = resolve })
  const result = deadline.run(() => oldResponse)
  await assert.rejects(result, { name: 'TimeoutError' })
  assert.equal(deadline.signal.aborted, true)
  finish('stale account')
  await assert.rejects(result, { name: 'TimeoutError' })
})

test('sync deadline preserves account cancellation and does not start if already cancelled', async () => {
  const account = new AbortController()
  const operation = createStudySyncDeadline(account.signal)
  const result = operation.run(() => new Promise<never>(() => {}))
  account.abort()
  await assert.rejects(result, { name: 'AbortError' })
  assert.equal(operation.signal.aborted, true)
  await assert.rejects(createStudySyncDeadline(account.signal).run(async () => assert.fail('Started after cancellation')), { name: 'AbortError' })
})

test('resuming before the wall-clock deadline leaves sync running; resuming after it expires the request', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 2_000 })
  const deadline = createStudySyncDeadline()
  const result = deadline.run(() => new Promise<never>(() => {}))
  t.mock.timers.setTime(16_999)
  assert.equal(deadline.expireIfOverdue(), false)
  assert.equal(deadline.signal.aborted, false)
  t.mock.timers.setTime(17_000)
  assert.equal(deadline.expireIfOverdue(), true)
  await assert.rejects(result, { name: 'TimeoutError' })
})

test('a small snapshot uses one response and includes the first card and original snapshot', async () => {
  const study = new StudySession(['a', 'b', 'c', 'd'], 20).snapshot()
  const firstCard = { ...sampleWords[0]!, id: 'a' }
  const body = await serializeStudyStart({ ...header, firstCard }, study, async () => assert.fail('Unneeded encoding'))
  assert.ok(Buffer.byteLength(body) < SYNC_CHUNK_BYTES)
  assert.deepEqual(JSON.parse(body), { ...header, firstCard, kind: 'inline', study })
})

test('legacy and selective snapshots preserve exact string IDs, answers, queue cursors and Rewind', () => {
  const ids = ['a', 'peña-日本', '\"\nfoo', '🗺️'.repeat(128)]
  const study = new StudySession(ids, 10)
  study.decide(study.turn, 'dope', 11)
  assert.deepEqual(decodeSnapshot(encodeSnapshot(study.snapshot())), study.snapshot())
  study.decide(study.turn, 'dope', 12)
  study.enableSelectiveState()
  study.select('dope', 13, () => 0.4)
  study.setPage(4)
  study.decide(study.turn, 'nope', 14)
  const restored = StudySession.restore(decodeSnapshot(encodeSnapshot(study.snapshot())))
  assert.deepEqual(restored.snapshot(), study.snapshot())
  assert.ok(restored.rewind())
  assert.equal(restored.category, 'dope')
  assert.equal(restored.page, 4)
})

async function fixture() {
  const ids = Array.from({ length: 1300 }, (_, i) => '字'.repeat(338) + String(i).padStart(5, '0'))
  const study = new StudySession(ids, 20).snapshot()
  const wire = await packStudySnapshot(study, 'identity')
  assert.ok(wire.plan.chunks > 1)
  const start: StudySyncStart = { ...header, kind: 'chunks', plan: wire.plan }
  const chunk: StudySyncTransport['chunk'] = async (revision, index, plan) => ({
    headers: new Headers({
      'x-tinduh-revision': String(revision), 'x-tinduh-chunk-index': String(index), 'x-tinduh-snapshot': plan.digest,
    }),
    bytes: new Uint8Array(wire.body.subarray(index * SYNC_CHUNK_BYTES, (index + 1) * SYNC_CHUNK_BYTES)),
  })
  const adapter: StudySyncTransport = {
    start: async () => start,
    legacy: async () => assert.fail('Unexpected legacy sync'),
    revision: async () => header.revision,
    chunk,
  }
  return { adapter, start, study, wire }
}

test('a bootstrap pins chunks and retries to the server-authenticated account', async () => {
  const { start } = await fixture()
  const account = { userId: 'first-account', email: 'first@example.invalid', role: 'member', legacyOwner: false }
  const original = Object.getOwnPropertyDescriptor(globalThis, '$fetch')
  const seen: (string | undefined)[] = []
  const forbidden = { statusCode: 403 }
  const get = Object.assign(async (path: string, request: { query: { bootstrap?: string }, headers?: Record<string, string> }) => {
    assert.equal(path, '/api/study/sync')
    assert.equal(request.query.bootstrap, '1')
    seen.push(request.headers?.['X-Tinduh-Account'])
    if (seen.length > 1) throw forbidden
    return { ...start, account }
  }, { async raw(path: string, request: { headers?: Record<string, string> }) {
    assert.equal(path, '/api/study/sync/chunk')
    assert.equal(request.headers?.['X-Tinduh-Account'], account.userId)
    throw { statusCode: 409 }
  } })
  Object.defineProperty(globalThis, '$fetch', { value: get, configurable: true })
  try {
    await assert.rejects(fetchStudySync(undefined, undefined, true), error => error === forbidden)
    assert.deepEqual(seen, [undefined, account.userId])
  } finally {
    if (original) Object.defineProperty(globalThis, '$fetch', original)
    else Reflect.deleteProperty(globalThis, '$fetch')
  }
})

test('a large UTF-8 snapshot is ordered by chunk index even when requests finish in reverse order', async () => {
  const { adapter, study, start } = await fixture()
  const arrivals: number[] = []
  const result = await receiveStudySync({ ...adapter, async chunk(...args) {
    const index = args[1]
    await delay((start.plan.chunks - index) * 5)
    const response = await adapter.chunk(...args)
    assert.ok(response.bytes.byteLength <= SYNC_CHUNK_BYTES)
    arrivals.push(index)
    return response
  } }, 'identity')
  assert.ok(arrivals[0]! > arrivals.at(-1)!)
  assert.deepEqual(result.study, study)
})

test('gzip and identity transports resolve to the same snapshot', async () => {
  const { adapter, study, start, wire } = await fixture()
  const compressed = await packStudySnapshot(study, 'gzip')
  assert.ok(compressed.body.length < wire.body.length)
  const result = await receiveStudySync({
    ...adapter,
    start: async () => ({ ...start, plan: compressed.plan }),
    chunk: async (rev, index, plan) => ({
      headers: new Headers({
        'x-tinduh-revision': String(rev), 'x-tinduh-chunk-index': String(index), 'x-tinduh-snapshot': plan.digest,
      }),
      bytes: compressed.body.subarray(index * SYNC_CHUNK_BYTES, (index + 1) * SYNC_CHUNK_BYTES),
    }),
  }, 'gzip')
  assert.deepEqual(result.study, study)
})

test('a complete gzip response avoids chunk and final revision requests', async () => {
  const { adapter, study } = await fixture()
  const packed = await packStudySnapshot(study, 'gzip')
  const start = JSON.parse(await serializeStudyStart(header, study, async () => packed)) as StudySyncStart
  assert.equal(start.kind, 'packed')
  const response = await receiveStudySync({
    ...adapter, start: async () => start,
    chunk: async () => assert.fail('Unneeded chunk request'),
    revision: async () => assert.fail('Unneeded revision request'),
  }, 'gzip')
  assert.deepEqual(response.study, study)
})

test('missing, duplicate, mislabeled and corrupted chunks cannot complete sync', async () => {
  const { adapter } = await fixture()
  for (const defect of ['missing', 'duplicate', 'different revision', 'corruption']) {
    await assert.rejects(receiveStudySync({ ...adapter, async chunk(...args) {
      const response = await adapter.chunk(...args)
      if (args[1] !== 1) return response
      if (defect === 'missing') return { ...response, bytes: new Uint8Array(0) }
      if (defect === 'duplicate') return adapter.chunk(args[0], 0, args[2], args[3])
      if (defect === 'different revision') response.headers.set('x-tinduh-revision', '999')
      if (defect === 'corruption') response.bytes[0] = response.bytes[0]! ^ 1
      return response
    } }, 'identity'), /Unexpected study sync chunk|checksum/)
  }
})

test('a 409 during download or a changed final revision restarts from an entirely new snapshot', async () => {
  const { adapter, start, study } = await fixture()
  let begins = 0
  const later = new StudySession(['new'], 25).snapshot()
  const result = await receiveStudySync({
    ...adapter,
    start: async () => ++begins < 3 ? start : { ...header, revision: 13, kind: 'inline', study: later },
    chunk: (...args) => begins === 1 ? Promise.reject({ statusCode: 409 }) : adapter.chunk(...args),
    revision: async () => 13,
  }, 'identity')
  assert.equal(begins, 3)
  assert.equal(result.revision, 13)
  assert.deepEqual(result.study, later)
  assert.notDeepEqual(result.study, study)
})

test('persistent revisions stop retrying and interruption cancels other chunks for a fresh Retry', async () => {
  const { adapter, study } = await fixture()
  await assert.rejects(receiveStudySync({ ...adapter, revision: async () => 13 }, 'identity'), /changed/)
  const signals: AbortSignal[] = []
  await assert.rejects(receiveStudySync({ ...adapter, async chunk(...args) {
    signals.push(args[3])
    if (args[1] === 1) throw Error('Disconnected')
    return adapter.chunk(...args)
  } }, 'identity'), /Disconnected/)
  assert.ok(signals.length > 1 && signals.every(signal => signal.aborted))
  assert.deepEqual((await receiveStudySync(adapter, 'identity')).study, study)
})

test('a changed catalog restarts split sync even when the study revision stayed the same', async () => {
  const { adapter, start, study } = await fixture()
  let begins = 0
  const result = await receiveStudySync({
    ...adapter,
    start: async () => ({ ...start, catalogRevision: ++begins === 1 ? 4 : 5 }),
    revision: async () => ({ revision: start.revision, catalogRevision: 5 }),
  }, 'identity')
  assert.equal(begins, 2)
  assert.deepEqual(result.study, study)
})

test('a legacy backend or disabled split flag falls back; a failed partial fetch never does', async () => {
  const { adapter, study } = await fixture()
  const legacy = { revision: 12, audioEnabled: false, study }
  const compatible = { ...adapter, legacy: async () => legacy }
  assert.equal(await receiveStudySync({
    ...compatible, start: async () => { throw { statusCode: 404 } },
  }, 'identity'), legacy)
  await assert.rejects(receiveStudySync({
    ...compatible, chunk: async () => { throw Error('Chunk not available') },
  }, 'identity'), /Chunk not available/)
})

test('a chunk manifest drops an oversized inline card while respecting its byte limit', async () => {
  const { study, wire } = await fixture()
  const firstCard = { ...sampleWords[0]!, word: '文'.repeat(SYNC_CHUNK_BYTES) }
  const body = await serializeStudyStart({ ...header, firstCard }, study, async () => wire)
  assert.ok(Buffer.byteLength(body) <= SYNC_CHUNK_BYTES)
  assert.equal(JSON.parse(body).firstCard, undefined)
})
