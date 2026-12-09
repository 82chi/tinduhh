import { applyStudyCommand, type StudyRequest } from './study-contract'
import { StudySession, type StudySnapshot } from './study'
import { accountChangeKey } from './study-outbox'
import type { VocabularyWord } from './vocabulary'

export const offlineCookie = 'tinduh-offline-device'
export const signedOutCookie = 'tinduh-device-signed-out'
export const offlineLeaseKey = 'tinduh.offline.lease.v1'
export const signedOutKey = 'tinduh.offline.signed-out'
export const offlineLifetime = 24 * 60 * 60
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/iu
const marker = /^[\da-f]{64}$/u

export interface OfflineLease {
  userId: string
  role: 'owner' | 'member'
  binding: string
  accountEpoch: string | null
  verifiedAt: number
}

export interface OfflineCheckpoint {
  revision: number
  catalogRevision: number
  study: StudySnapshot
  audioEnabled: boolean
  selectiveStudyEnabled: boolean
  firstCard?: VocabularyWord
}

export interface OfflineCatalog {
  generation: number
  ids: string[]
}

export interface OfflineCardWindow {
  generation: number
  revision: number
  cards: VocabularyWord[]
}

export interface LocalWord {
  version: string
  word: VocabularyWord
}

export function cookieBinding(cookies: string) {
  return cookies.split(';').map(item => item.trim()).find(item => item.startsWith(offlineCookie + '='))?.slice(offlineCookie.length + 1)
}

export function readLease(storage: Storage, binding: string | undefined, now = Date.now()): OfflineLease | undefined {
  if (!binding || !marker.test(binding) || storage.getItem(signedOutKey)) return
  try {
    const lease = JSON.parse(storage.getItem(offlineLeaseKey) ?? 'null') as OfflineLease | null
    if (lease && uuid.test(lease.userId) && (lease.role === 'owner' || lease.role === 'member') &&
      lease.binding === binding && lease.accountEpoch === storage.getItem(accountChangeKey) &&
      Number.isSafeInteger(lease.verifiedAt) && now >= lease.verifiedAt && now - lease.verifiedAt < offlineLifetime * 1000) return lease
  } catch { /* a damaged lease cannot authorize local restoration */ }
}

export function saveLease(storage: Storage, userId: string, role: OfflineLease['role'], verified: string | undefined, binding: string | undefined) {
  if (!verified || verified !== binding || !marker.test(verified) || !uuid.test(userId) || storage.getItem(signedOutKey)) return
  storage.setItem(offlineLeaseKey, JSON.stringify({ userId, role, binding: verified, accountEpoch: storage.getItem(accountChangeKey),
    verifiedAt: Date.now() } satisfies OfflineLease))
}

export function restoreOfflineStudy(checkpoint: OfflineCheckpoint, confirmed: readonly StudyRequest[], queued: readonly StudyRequest[], catalog?: OfflineCatalog) {
  const model = StudySession.restore(checkpoint.study)
  let position = checkpoint.revision
  let audioEnabled = checkpoint.audioEnabled
  const dedup = new Map([...confirmed, ...queued].map(item => [item.id, item]))
  const operations = [...dedup.values()].filter(item => item.revision >= position).sort((a, b) => a.revision - b.revision || a.at - b.at)
  let conflict = false
  for (const operation of operations) {
    if (operation.revision !== position || (operation.command.type === 'start' && catalog?.generation !== checkpoint.catalogRevision) ||
      !applyStudyCommand(model, operation, catalog?.ids)) {
      conflict = true
      break
    }
    if (operation.command.type === 'audio') audioEnabled = operation.command.enabled
    position++
  }
  return { model, nextRevision: position, audioEnabled, conflict }
}
