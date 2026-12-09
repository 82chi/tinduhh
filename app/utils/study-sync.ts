import type { StudyCategory, StudySnapshot } from './study'
import type { StudyBootstrap } from './study-contract'
import type { VocabularyWord } from './vocabulary'

export const SYNC_CHUNK_BYTES = 512 * 1024
export const LEGACY_SYNC_BYTES = 4_000_000
export type SyncEncoding = 'identity' | 'gzip'

export interface SyncPlan {
  encoding: SyncEncoding
  bytes: number
  chunks: number
  digest: string
  scopeKey?: string
}

export interface StudySyncAccount {
  userId: string
  email: string
  role: 'owner' | 'member'
  legacyOwner: boolean
  offlineBinding?: string
}

interface SyncHeader extends Omit<StudyBootstrap, 'study'> {
  total: number
  counts: Record<StudyCategory, number>
  category: StudyCategory | null
  currentId: string | null
  stampCount: number
  catalogRevision?: number
  firstCard?: VocabularyWord
  account?: StudySyncAccount | null
}

export type StudySyncStart = SyncHeader & (
  | { kind: 'inline', study: StudySnapshot }
  | { kind: 'packed', plan: SyncPlan, payload: string }
  | { kind: 'chunks', plan: SyncPlan }
)

// Snapshot property names are fixed. Only values become references; vocabulary IDs stay byte-for-byte intact.
export function encodeSnapshot(study: StudySnapshot): string {
  const strings: string[] = []
  const lookup = new Map<string, number>()
  const state = JSON.stringify(study, (_key, value: unknown) => {
    if (typeof value !== 'string') return value
    let index = lookup.get(value)
    if (index === undefined) {
      index = strings.length
      strings.push(value)
      lookup.set(value, index)
    }
    return { $s: index }
  })
  return `{"strings":${JSON.stringify(strings)},"state":${state}}`
}

export function decodeSnapshot(text: string): StudySnapshot {
  const wire = JSON.parse(text) as { strings?: unknown, state?: StudySnapshot } | null
  if (!wire || !Array.isArray(wire.strings) || !wire.strings.every(value => typeof value === 'string') ||
    !wire.state || typeof wire.state !== 'object' || Array.isArray(wire.state)) {
    throw new Error('Invalid study snapshot')
  }
  const strings = wire.strings as string[]
  // Rebuild in place to avoid keeping a second copy of large queues and answer history.
  function expand(value: unknown): unknown {
    if (!value || typeof value !== 'object') return value
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) value[index] = expand(value[index])
      return value
    }
    const object = value as Record<string, unknown>
    if (Object.hasOwn(object, '$s')) {
      const index = object.$s
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 ||
        index >= strings.length || Object.keys(object).length !== 1) {
        throw new Error('Invalid study snapshot string reference')
      }
      return strings[index]
    }
    for (const key of Object.keys(object)) object[key] = expand(object[key])
    return object
  }
  return expand(wire.state) as StudySnapshot
}
