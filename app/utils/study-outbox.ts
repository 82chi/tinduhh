import type { StudyRequest } from './study-contract'

export const legacyOutbox = 'tinduh.study.outbox.v1.'
export const accountChangeKey = 'tinduh.auth.changed'
export const accountOutbox = (userId: string) => `tinduh.study.outbox.v2.${userId}.`
const heldPrefix = (prefix: string) => `tinduh.study.held.${prefix}`
const confirmedPrefix = (prefix: string) => `tinduh.study.confirmed.${prefix}`
const keys = (storage: Storage, prefix: string) => Object.keys(storage).filter(key => key.startsWith(prefix))

function readOperation(storage: Storage, key: string, prefix: string) {
  try {
    const raw = storage.getItem(key)
    const item = raw ? JSON.parse(raw) as StudyRequest : null
    if (item && item.id === key.slice(prefix.length) && Number.isSafeInteger(item.revision) &&
      Number.isFinite(item.at) && item.command && typeof item.command.type === 'string') return { raw: raw!, item }
  } catch { /* malformed entries remain in their existing storage */ }
}

export function readOutbox(storage: Storage, prefix: string) {
  return keys(storage, prefix).flatMap(key => {
    const data = readOperation(storage, key, prefix)
    return data ? [data.item] : []
  }).sort((a, b) => a.revision - b.revision || a.at - b.at)
}

export function confirmOperation(storage: Storage, prefix: string, item: StudyRequest) {
  storage.setItem(confirmedPrefix(prefix) + item.id, JSON.stringify(item))
}

export function readConfirmed(storage: Storage, prefix: string) {
  return readOutbox(storage, confirmedPrefix(prefix))
}

export function trimConfirmed(storage: Storage, prefix: string, revision: number) {
  for (const { id, revision: base } of readConfirmed(storage, prefix)) {
    if (base < revision) storage.removeItem(confirmedPrefix(prefix) + id)
  }
}

export function migrateOwnerOutbox(storage: Storage, ownerId: string) {
  const prefix = accountOutbox(ownerId)
  for (const key of keys(storage, legacyOutbox)) {
    const data = readOperation(storage, key, legacyOutbox)
    if (!data) continue
    const target = prefix + data.item.id
    const existing = storage.getItem(target)
    if (existing !== null && existing !== data.raw) {
      holdOutbox(storage, prefix, [data.item], legacyOutbox)
    } else {
      if (existing === null) storage.setItem(target, data.raw)
      if (storage.getItem(target) === data.raw && storage.getItem(key) === data.raw) storage.removeItem(key)
    }
  }
}

export function holdOutbox(storage: Storage, prefix: string, items: StudyRequest[], source = prefix) {
  for (const item of items) {
    const key = source + item.id
    const raw = storage.getItem(key)
    if (raw === null) continue
    const target = heldPrefix(prefix) + (source === prefix ? '' : 'migration.') + item.id
    const existing = storage.getItem(target)
    if (existing !== null && existing !== raw) continue
    storage.setItem(target, raw)
    if (storage.getItem(key) === raw) storage.removeItem(key)
  }
}

export function heldOutboxCount(storage: Storage, prefix: string) {
  return keys(storage, heldPrefix(prefix)).length
}
