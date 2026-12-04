import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createError } from 'h3'
import type { PoolClient } from 'pg'
import { StudySession, type Decision, type StudyCategory } from '../app/utils/study'
import { applyStudyCommand, type StudyCommand, type StudyRequest } from '../app/utils/study-contract'
import { loadStudy, recordStudyRequest } from '../server/utils/study-db'

let timestamp = 1_800_000_000_000
function request(command: StudyCommand): StudyRequest {
  return { id: String(++timestamp), revision: 0, at: timestamp, command, version: 2 }
}

function apply(study: StudySession, command: StudyCommand, ids?: readonly string[]) {
  assert.equal(applyStudyCommand(study, request(command), ids), true)
  const { dope, nope, unseen } = study.counts
  assert.equal(dope + nope + unseen, study.total)
  assert.ok(Math.min(dope, nope, unseen) >= 0)
}

function choose(study: StudySession, category: StudyCategory | null) {
  apply(study, { type: 'mode', turn: study.turn, category })
}

function vote(study: StudySession, decision: Decision) {
  assert.ok(study.currentId)
  apply(study, { type: 'vote', turn: study.turn, wordId: study.currentId, decision })
}

const clone = (study: StudySession) => StudySession.restore(JSON.parse(JSON.stringify(study.snapshot())))

test('all six status transitions share exclusive counts and normal retry membership', () => {
  const study = new StudySession(['a', 'b', 'c', 'd'], 10)
  vote(study, 'dope')
  vote(study, 'nope')
  assert.deepEqual(study.counts, { dope: 1, nope: 1, unseen: 2 })
  choose(study, 'dope')
  assert.equal(study.currentId, 'a')
  vote(study, 'dope')
  assert.equal(study.category, null)
  assert.deepEqual(study.counts, { dope: 1, nope: 1, unseen: 2 })
  choose(study, 'nope')
  assert.equal(study.currentId, 'b')
  vote(study, 'nope')
  assert.deepEqual(study.counts, { dope: 1, nope: 1, unseen: 2 })
  choose(study, 'nope')
  vote(study, 'dope')
  assert.deepEqual(study.counts, { dope: 2, nope: 0, unseen: 2 })
  choose(study, 'dope')
  const reviewed = new Set()
  while (study.category) {
    assert.ok(study.currentId && !reviewed.has(study.currentId))
    reviewed.add(study.currentId)
    vote(study, study.currentId === 'a' ? 'nope' : 'dope')
  }
  assert.deepEqual(reviewed, new Set(['a', 'b']))
  assert.deepEqual(study.counts, { dope: 1, nope: 1, unseen: 2 })
  vote(study, 'dope')
  vote(study, 'dope')
  assert.equal(study.currentId, 'a')
  assert.equal(study.round, 2)
  assert.deepEqual(study.snapshot().retry, [])
})

test('switching categories preserves the normal card and page; passthrough counts remain stable', () => {
  let study = new StudySession(['a', 'b', 'c', 'd', 'e'], 10)
  vote(study, 'dope')
  vote(study, 'nope')
  study.setPage(4)
  const oldSeen = study.previousSeenAt
  choose(study, 'dope')
  choose(study, 'nope')
  assert.equal(study.currentId, 'b')
  choose(study, 'unseen')
  assert.ok(['c', 'd', 'e'].includes(study.currentId!))
  study = clone(study)
  assert.equal(study.category, 'unseen')
  choose(study, null)
  assert.equal(study.currentId, 'c')
  assert.equal(study.page, 4)
  assert.equal(study.previousSeenAt, oldSeen)
  assert.deepEqual(study.counts, { dope: 1, nope: 1, unseen: 3 })
})

test('an Unseen pass freezes membership, avoids an immediate repeat, and returns to the new normal card', () => {
  let study = new StudySession(['a', 'b', 'c'], 10)
  choose(study, 'unseen')
  assert.notEqual(study.currentId, 'a')
  study.addNewIds(['added', 'added', 'b'], ++timestamp)
  const reviewed = new Set()
  while (study.category) {
    assert.ok(study.currentId && !reviewed.has(study.currentId))
    reviewed.add(study.currentId)
    vote(study, 'dope')
    study = clone(study)
  }
  assert.deepEqual(reviewed, new Set(['a', 'b', 'c']))
  assert.equal(study.currentId, 'added')
  assert.deepEqual(study.counts, { dope: 3, nope: 0, unseen: 1 })
  choose(study, 'unseen')
  assert.equal(study.currentId, 'added')
})

test('empty categories, stale word IDs, stale turns and repeated votes are rejected', () => {
  const study = new StudySession(['a', 'b'], 10)
  const before = study.snapshot()
  for (const category of ['dope', 'nope'] as const) {
    assert.equal(applyStudyCommand(study, request({ type: 'mode', turn: study.turn, category })), false)
  }
  assert.equal(applyStudyCommand(study, request({ type: 'vote', turn: study.turn, wordId: 'b', decision: 'nope' })), false)
  assert.deepEqual(study.snapshot(), before)
  const first = request({ type: 'vote', turn: study.turn, wordId: 'a', decision: 'nope' })
  assert.ok(applyStudyCommand(study, first))
  assert.equal(applyStudyCommand(study, first), false)
  assert.deepEqual(study.counts, { dope: 0, nope: 1, unseen: 1 })
  const empty = new StudySession([], 10)
  assert.equal(applyStudyCommand(empty, request({ type: 'vote', turn: 0, wordId: 'a', decision: 'dope' })), false)
  assert.equal(empty.stamps.length, 0)
})

test('Rewind restores the prior page, scope and classification even after changing mode and importing', () => {
  let study = new StudySession(['a', 'b', 'c'], 10)
  vote(study, 'dope')
  choose(study, 'dope')
  study.setPage(3)
  vote(study, 'nope')
  assert.equal(study.category, null)
  choose(study, 'nope')
  study.addNewIds(['new'], ++timestamp)
  study = clone(study)
  apply(study, { type: 'rewind', turn: study.turn })
  assert.equal(study.category, 'dope')
  assert.equal(study.currentId, 'a')
  assert.equal(study.page, 3)
  assert.deepEqual(study.counts, { dope: 1, nope: 0, unseen: 3 })
  assert.deepEqual(study.snapshot().retry, [])
  choose(study, null)
  assert.equal(study.currentId, 'b')
  vote(study, 'dope')
  assert.equal(study.currentId, 'new')
})

test('Prestige is awarded only for all Dope; Rewind undoes only the newest award and survives reload', () => {
  let study = new StudySession(['only'], 10)
  for (let count = 1; count <= 10; count++) {
    vote(study, 'dope')
    assert.equal(study.stamps.length, count)
    apply(study, { type: 'start', turn: study.turn }, ['only'])
  }
  const old = [...study.stamps]
  assert.equal(study.progressFor('only').status, 'UNSEEN')
  vote(study, 'nope')
  assert.equal(study.stamps.length, 10)
  choose(study, 'nope')
  study.setPage(4)
  vote(study, 'dope')
  assert.equal(study.stamps.length, 11)
  assert.equal(study.category, null)
  assert.equal(study.currentId, undefined)
  study.addNewIds(['new'], ++timestamp)
  assert.equal(study.total, 1)
  study = clone(study)
  apply(study, { type: 'rewind', turn: study.turn })
  assert.deepEqual(study.stamps, old)
  assert.equal(study.category, 'nope')
  assert.equal(study.page, 4)
  assert.equal(study.currentId, 'only')
  assert.deepEqual(study.counts, { dope: 0, nope: 1, unseen: 1 })
  vote(study, 'dope')
  assert.equal(study.currentId, 'new')
  vote(study, 'dope')
  const seen = study.progressFor('only').lastSeenAt
  apply(study, { type: 'start', turn: study.turn }, ['only', 'new'])
  assert.deepEqual(study.counts, { dope: 0, nope: 0, unseen: 2 })
  assert.equal(study.stamps.length, 11)
  assert.ok(study.progressFor('only').lastSeenAt! >= seen!)
})

test('a legacy checkpoint replays queued legacy operations before its first v2 command', () => {
  const original = new StudySession(['a', 'b', 'c'], 10)
  assert.ok(original.decide(original.turn, 'dope', 11))
  const oldState = JSON.parse(JSON.stringify(original.snapshot()))
  assert.equal(oldState.version, undefined)
  const legacy: StudyRequest = { id: 'legacy', revision: 1, at: 12, command: { type: 'vote', turn: 1, decision: 'nope' } }
  const first = request({ type: 'mode', turn: 2, category: 'nope' })
  const second = request({ type: 'vote', turn: 3, wordId: 'b', decision: 'dope' })
  const load = () => {
    const study = StudySession.restore(oldState)
    assert.ok(applyStudyCommand(study, legacy))
    assert.equal(study.version, 1)
    assert.ok(applyStudyCommand(study, first))
    assert.ok(applyStudyCommand(study, second))
    return study
  }
  const migrated = load()
  assert.deepEqual(migrated.snapshot(), load().snapshot())
  assert.deepEqual(migrated.snapshot(), clone(migrated).snapshot())
  assert.equal(migrated.version, 2)
  assert.equal(migrated.currentId, 'c')
  assert.equal(applyStudyCommand(migrated, { ...legacy, command: { ...legacy.command, turn: migrated.turn } } as StudyRequest), false)
})

test('an unsupported or inconsistent checkpoint cannot become an empty replacement', () => {
  const study = new StudySession(['a', 'b'], 10)
  assert.throws(() => StudySession.restore({ ...study.snapshot(), version: 3 as 2 }), /Unsupported or invalid/)
  const bad = StudySession.restore({ ...study.snapshot(), matched: ['a'] })
  assert.throws(() => choose(bad, 'dope'), /Inconsistent/)
  assert.equal(bad.version, 1)
})

test('the server fails closed if an already written checkpoint is missing', async () => {
  Object.assign(globalThis, { createError })
  const inspected: string[] = []
  const client = {
    async query(statement: string) {
      inspected.push(statement)
      return { rows: [{ checkpoint: null }] }
    },
  } as unknown as PoolClient
  await assert.rejects(loadStudy(client, { revision: 51, checkpoint_revision: 51, audio_enabled: true }),
    { statusCode: 503, statusMessage: 'Study checkpoint format is incompatible' })
  assert.deepEqual(inspected, ['SELECT checkpoint FROM tinduh.study_state WHERE singleton'])
})

test('a shared selection queue is serialized once and still rewinds both v2 representations', () => {
  const study = new StudySession(['a', 'b', 'c'], 10)
  vote(study, 'dope')
  vote(study, 'dope')
  choose(study, 'dope')
  const before = study.currentId
  study.setPage(3)
  vote(study, 'nope')
  const compact = JSON.parse(JSON.stringify(study.snapshot()))
  assert.equal(compact.rewind.selective.selection.queue.ids, null)
  const previousV2 = JSON.parse(JSON.stringify(compact))
  previousV2.rewind.selective.selection.queue.ids = [...compact.selection.queue.ids]
  for (const snapshot of [compact, previousV2]) {
    const restored = StudySession.restore(snapshot)
    assert.ok(restored.rewind())
    assert.equal(restored.category, 'dope')
    assert.equal(restored.currentId, before)
    assert.equal(restored.page, 3)
    assert.deepEqual(restored.counts, { dope: 2, nope: 0, unseen: 1 })
  }
  delete compact.selection.queue.ids
  assert.throws(() => StudySession.restore(compact), /Unsupported or invalid/)
})

test('concurrent last-card votes under the study lock award and Rewind exactly one stamp', async () => {
  Object.assign(globalThis, { createError })
  const initial = new StudySession(['last-card'], 10)
  initial.enableSelectiveState()
  const stamps = [10]
  let checkpoint = { ...initial.snapshot(), stamps: [{ completedAt: 10, wordCount: 1 }] }
  let revision = 31
  let checkpointRevision = 0
  let checkpointReads = 0
  const receipts: { id: string, fingerprint: string, revision: number }[] = []
  // The initial state is already checkpointed. The first vote goes into the replay log.
  checkpointRevision = revision
  const replay: StudyRequest[] = []
  const client = {
    async query(statement: string, params: unknown[] = []) {
      if (statement.includes('FROM tinduh.study_state WHERE singleton FOR UPDATE')) {
        return { rows: [{ revision, checkpoint_revision: checkpointRevision, audio_enabled: true }] }
      }
      if (statement.startsWith('SELECT checkpoint FROM')) {
        checkpointReads++
        return { rows: [{ checkpoint }] }
      }
      if (statement.includes('SELECT fingerprint')) return { rows: receipts.filter(receipt => receipt.id === params[0]) }
      if (statement.includes('SELECT command FROM tinduh.request_receipts')) {
        return { rows: replay.map(command => ({ command })) }
      }
      if (statement.includes('UPDATE tinduh.study_state')) {
        revision = Number(params[0])
        if (params[2]) {
          checkpointRevision = revision
          checkpoint = JSON.parse(String(params[3]))
          replay.length = 0
        }
      } else if (statement.includes('INSERT INTO tinduh.request_receipts')) {
        receipts.push({ id: String(params[0]), fingerprint: String(params[1]), revision: Number(params[2]) })
        if (params[4]) replay.push(JSON.parse(String(params[4])))
      } else if (statement.startsWith('INSERT INTO tinduh.prestige_stamps')) {
        assert.equal(params[0], 2)
        stamps.push(Number(params[0]))
      } else if (statement.startsWith('DELETE FROM tinduh.prestige_stamps')) {
        assert.equal(params[0], 2)
        stamps.pop()
      } else assert.match(statement, /INSERT INTO tinduh.word_progress/)
      return { rows: [] }
    },
  } as unknown as PoolClient
  let transaction = Promise.resolve()
  const run = (item: StudyRequest) => {
    const result = transaction.then(() => recordStudyRequest(client, item))
    transaction = result.then(() => undefined, () => undefined)
    return result
  }
  const first = { ...request({ type: 'vote', turn: 0, wordId: 'last-card', decision: 'dope' }), revision: 31 }
  const second = { ...request({ type: 'vote', turn: 0, wordId: 'last-card', decision: 'nope' }), revision: 31 }
  const race = await Promise.allSettled([run(first), run(second)])
  assert.deepEqual(race.map(result => result.status), ['fulfilled', 'rejected'])
  assert.equal((race[1] as PromiseRejectedResult).reason.statusCode, 409)
  assert.equal(revision, 32)
  assert.deepEqual(stamps, [10, 2])
  assert.equal((await run(first)).appliedRevision, 32)
  assert.deepEqual(stamps, [10, 2])
  await run({ ...request({ type: 'rewind', turn: 1 }), revision: 32 })
  assert.deepEqual(stamps, [10])
  assert.equal(revision, 33)
  assert.equal(checkpointReads, 1)
})
