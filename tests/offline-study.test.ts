import test from 'node:test'
import assert from 'node:assert/strict'
import { StudySession } from '../app/utils/study'
import { restoreOfflineStudy, offlineLifetime, offlineLeaseKey, saveLease, readLease, signedOutKey } from '../app/utils/offline-study'
import { accountChangeKey, accountOutbox, confirmOperation, readConfirmed, trimConfirmed } from '../app/utils/study-outbox'
import type { StudyRequest } from '../app/utils/study-contract'

const owner = 'ba1253be-1923-4399-a490-7b92f8145651'
const binding = 'a'.repeat(64)
function storage() {
  const items: Record<string, string> = {}
  return Object.defineProperties(items, {
    setItem: { value(key: string, value: string) { items[key] = value } },
    getItem: { value(key: string) { return items[key] ?? null } },
    removeItem: { value(key: string) { delete items[key] } },
  }) as unknown as Storage
}

test('only the matching, recently verified browser session can open its local checkpoint', () => {
  const device = storage()
  saveLease(device, owner, 'owner', binding, 'b'.repeat(64))
  assert.equal(device.getItem(offlineLeaseKey), null)
  saveLease(device, owner, 'owner', binding, binding)
  const lease = readLease(device, binding)
  assert.equal(lease?.userId, owner)
  assert.equal(readLease(device, 'b'.repeat(64)), undefined)
  assert.equal(readLease(device, binding, lease!.verifiedAt - 1), undefined)
  assert.equal(readLease(device, binding, lease!.verifiedAt + offlineLifetime * 1000), undefined)
  device.setItem(accountChangeKey, 'new account')
  assert.equal(readLease(device, binding), undefined)
  saveLease(device, owner, 'owner', binding, binding)
  device.setItem(signedOutKey, '1')
  assert.equal(readLease(device, binding), undefined)
})

test('confirmed and pending operations replay once from the durable revision, preserving Rewind and page', () => {
  const study = new StudySession(['a', 'b', 'c'], 10, () => 0)
  const checkpoint = { revision: 0, catalogRevision: 1, study: study.snapshot(), audioEnabled: true, selectiveStudyEnabled: true }
  const show: StudyRequest = { id:'show', revision:0, at:11, version:2, command:{type:'page',turn:study.turn,page:4} }
  const vote: StudyRequest = { id:'vote', revision:1, at:12, version:2, command:{type:'vote',turn:study.turn,wordId:study.currentId!,decision:'dope'} }
  const result = restoreOfflineStudy(checkpoint,[vote,show],[vote])
  assert.equal(result.nextRevision,2)
  assert.equal(result.model.counts.dope, 1)
  assert.equal(result.conflict,false)
  assert.ok(result.model.rewind())
  assert.equal(result.model.page,4)
  const broken = restoreOfflineStudy(checkpoint,[],[vote])
  assert.equal(broken.conflict,true)
  assert.equal(broken.model.counts.dope,0)
})

test('offline Prestige starts only with the matching complete catalog and reproduces the online ordering', () => {
  const study = new StudySession(['a'], 10)
  assert.ok(study.decide(study.turn, 'dope', 11))
  const checkpoint = { revision: 2, catalogRevision: 4, study: study.snapshot(), audioEnabled: true, selectiveStudyEnabled: true }
  const start: StudyRequest = { id:'start', revision:2, at:12, version:2, command:{type:'start',turn:study.turn}, catalogRevision:4 }
  assert.equal(restoreOfflineStudy(checkpoint,[],[start],{generation:3,ids:['a']}).conflict,true)
  const restored=restoreOfflineStudy(checkpoint,[],[start],{generation:4,ids:['a','b']})
  assert.equal(restored.model.prestigeNumber,2)
  assert.equal(restored.model.counts.unseen,2)
  assert.equal(restored.model.stamps.length,1)
})

test('acknowledged operations remain in the originating account until a newer checkpoint is durable', () => {
  const device = storage()
  const prefix = accountOutbox(owner)
  const item: StudyRequest = { id:'audio',revision:5,at:12,version:2,command:{type:'audio',enabled:false} }
  confirmOperation(device,prefix,item)
  assert.deepEqual(readConfirmed(device,prefix), [item])
  assert.deepEqual(readConfirmed(device,accountOutbox('different-user')), [])
  trimConfirmed(device,prefix,5)
  assert.deepEqual(readConfirmed(device,prefix), [item])
  trimConfirmed(device,prefix,6)
  assert.deepEqual(readConfirmed(device,prefix), [])
})
