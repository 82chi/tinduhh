import type { VocabularyWord } from './vocabulary'

export type CardPage = 1 | 2 | 3 | 4
export type Decision = 'dope' | 'nope'

interface StudyProgress {
  queue: string[]
  retry: string[]
  matched: Set<string>
  seenAt: Map<string, number>
  previousSeenAt: number | null
  round: number
  stamps: { completedAt: number, wordCount: number }[]
  completedWordCount: number | null
}

export interface StudyState extends StudyProgress {
  words: VocabularyWord[]
  page: CardPage
  rewind: StudyProgress | null
}

function order(keys: string[], seenAt: ReadonlyMap<string, number>): string[] {
  for (let index = keys.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1))
    const currentKey = keys[index]
    const otherKey = keys[other]
    if (currentKey !== undefined && otherKey !== undefined) {
      keys[index] = otherKey
      keys[other] = currentKey
    }
  }
  return keys.sort((first, second) =>
    (seenAt.get(first) ?? -1) - (seenAt.get(second) ?? -1),
  )
}

function encounter(state: StudyState, now: number): StudyState {
  const key = state.queue[0]
  if (key === undefined) return { ...state, previousSeenAt: null }
  return {
    ...state,
    previousSeenAt: state.seenAt.get(key) ?? null,
    seenAt: new Map(state.seenAt).set(key, now),
  }
}

export function createStudy(words: VocabularyWord[], now: number): StudyState {
  const seenAt = new Map<string, number>()
  return encounter({
    words: [...words],
    queue: order(words.map(word => word.normalizedWord), seenAt),
    retry: [],
    matched: new Set(),
    seenAt,
    previousSeenAt: null,
    round: 1,
    stamps: [],
    completedWordCount: null,
    page: 1,
    rewind: null,
  }, now)
}

export function decide(state: StudyState, decision: Decision, now: number): StudyState {
  const [current, ...remaining] = state.queue
  if (current === undefined || state.completedWordCount !== null) return state

  const { queue, retry, matched, seenAt, previousSeenAt, round, stamps, completedWordCount } = state
  const next: StudyState = {
    ...state,
    queue: remaining,
    retry: decision === 'nope' ? [...retry, current] : retry,
    matched: decision === 'dope' ? new Set(matched).add(current) : matched,
    page: 1,
    rewind: { queue, retry, matched, seenAt, previousSeenAt, round, stamps, completedWordCount },
  }
  if (!remaining.length) {
    if (next.retry.length) {
      next.queue = order([...next.retry], seenAt)
      next.retry = []
      next.round++
    } else {
      next.completedWordCount = state.words.length
      next.stamps = [...stamps, { completedAt: now, wordCount: state.words.length }]
    }
  }
  return encounter(next, now)
}

export function rewindDecision(state: StudyState): StudyState {
  return state.rewind ? { ...state, ...state.rewind, page: 1, rewind: null } : state
}

export function startNextPrestige(state: StudyState, now: number): StudyState {
  if (state.completedWordCount === null) return state
  return encounter({
    ...state,
    queue: order(state.words.map(word => word.normalizedWord), state.seenAt),
    retry: [],
    matched: new Set(),
    round: 1,
    completedWordCount: null,
    page: 1,
    rewind: null,
  }, now)
}

export function addWords(state: StudyState, incoming: VocabularyWord[], now: number): StudyState {
  const keys = new Set(state.words.map(word => word.normalizedWord))
  const added = incoming.filter((word) => {
    if (keys.has(word.normalizedWord)) return false
    keys.add(word.normalizedWord)
    return true
  })
  if (!added.length) return state

  const newKeys = order(added.map(word => word.normalizedWord), state.seenAt)
  const insertAfterCurrent = (queue: string[]) => [...queue.slice(0, 1), ...newKeys, ...queue.slice(1)]
  const rewind = state.rewind
    ? { ...state.rewind, queue: insertAfterCurrent(state.rewind.queue) }
    : null
  const next = { ...state, words: [...state.words, ...added], rewind }

  if (state.completedWordCount !== null) return next
  next.queue = insertAfterCurrent(state.queue)
  return state.queue.length ? next : encounter(next, now)
}
