import assert from 'node:assert/strict'
import test from 'node:test'
import { accountOutbox, heldOutboxCount, holdOutbox, legacyOutbox, migrateOwnerOutbox, readOutbox } from '../app/utils/study-outbox'
import type { StudyRequest } from '../app/utils/study-contract'

const operation: StudyRequest = { id: 'same-id', revision: 2, at: 1760000000000, command: { type: 'audio', enabled: false } }
const member = accountOutbox('member')
const owner = accountOutbox('owner')

function fixture() {
  const stored = Object.create(null) as Record<string, string> & Storage
  Object.defineProperties(stored, {
    getItem: { value: (key: string) => stored[key] ?? null },
    setItem: { value: (key: string, value: string) => { stored[key] = value }, writable: true },
    removeItem: { value: (key: string) => { delete stored[key] } },
  })
  return stored
}

test('account outboxes isolate the same operation ID and preserve unclaimed legacy data', () => {
  const storage = fixture()
  storage.setItem(owner + operation.id, JSON.stringify(operation))
  storage.setItem(member + operation.id, JSON.stringify({ ...operation, revision: 1 }))
  storage.setItem(legacyOutbox + operation.id, JSON.stringify(operation))
  assert.deepEqual(readOutbox(storage, owner), [operation])
  assert.deepEqual(readOutbox(storage, member), [{ ...operation, revision: 1 }])
  assert.equal(readOutbox(storage, legacyOutbox).length, 1)
})

test('verified owner migration keeps raw payload, carries the old operation ID, and is idempotent', () => {
  const storage = fixture()
  const raw = JSON.stringify(operation, null, 2)
  storage.setItem(legacyOutbox + operation.id, raw)
  storage.setItem(legacyOutbox + 'malformed', '{')
  migrateOwnerOutbox(storage, 'owner')
  migrateOwnerOutbox(storage, 'owner')
  assert.equal(storage.getItem(owner + operation.id), raw)
  assert.equal(storage.getItem(legacyOutbox + operation.id), null)
  assert.equal(storage.getItem(legacyOutbox + 'malformed'), '{')
  assert.equal(readOutbox(storage, member).length, 0)
})

test('migration conflict retains both payloads and retryable storage failures leave the old entry', () => {
  const storage = fixture()
  const raw = JSON.stringify(operation)
  const conflicting = JSON.stringify({ ...operation, revision: operation.revision + 1 })
  storage.setItem(legacyOutbox + operation.id, raw)
  storage.setItem(owner + operation.id, conflicting)
  migrateOwnerOutbox(storage, 'owner')
  assert.equal(storage.getItem(owner + operation.id), conflicting)
  assert.equal(heldOutboxCount(storage, owner), 1)
  assert.ok(Object.keys(storage).some(key => key.includes('.held.') && storage.getItem(key) === raw))
  const failed = fixture()
  failed.setItem(legacyOutbox + operation.id, raw)
  failed.setItem = () => { throw new Error('storage full') }
  assert.throws(() => migrateOwnerOutbox(failed, 'owner'), /storage full/u)
  assert.equal(failed.getItem(legacyOutbox + operation.id), raw)
})

test('a conflicted command is held only for its own account', () => {
  const storage = fixture()
  storage.setItem(owner + operation.id, JSON.stringify(operation))
  storage.setItem(member + operation.id, JSON.stringify(operation))
  holdOutbox(storage, owner, [operation])
  assert.deepEqual(readOutbox(storage, owner), [])
  assert.deepEqual(readOutbox(storage, member), [operation])
  assert.equal(heldOutboxCount(storage, owner), 1)
  assert.equal(heldOutboxCount(storage, member), 0)
})
