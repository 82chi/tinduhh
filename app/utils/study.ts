export type CardPage = 1 | 2 | 3 | 4
export type Decision = 'dope' | 'nope'

interface Queue {
  ids: readonly string[]
  cursor: number
}

interface Encounter {
  id: string
  previousSeenAt: number | null
}

interface Stamp {
  completedAt: number
  wordCount: number
}

interface Rewind {
  queue: Queue
  retry: string[]
  retryLength: number
  answeredId: string
  decision: Decision
  previousSeenAt: number | null
  round: number
  stampCount: number
  nextEncounter: Encounter | null
}

export function orderStudyIds(ids: readonly string[], seenAt?: ReadonlyMap<string, number>): string[] {
  const keys = [...ids]
  for (let index = keys.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1))
    const currentKey = keys[index]
    const otherKey = keys[other]
    if (currentKey !== undefined && otherKey !== undefined) {
      keys[index] = otherKey
      keys[other] = currentKey
    }
  }
  if (seenAt?.size) {
    keys.sort((first, second) => (seenAt.get(first) ?? -1) - (seenAt.get(second) ?? -1))
  }
  return keys
}

function insertAfterCurrent(queue: Queue, ids: readonly string[]): Queue {
  return {
    ids: [...queue.ids.slice(queue.cursor, queue.cursor + 1), ...ids, ...queue.ids.slice(queue.cursor + 1)],
    cursor: 0,
  }
}

export class StudySession {
  #queue: Queue
  #retry: string[] = []
  #matched = new Set<string>()
  #seenAt = new Map<string, number>()
  #previousSeenAt: number | null = null
  #round = 1
  #stamps: Stamp[] = []
  #knownWordCount: number
  #completedWordCount: number | null = null
  #page: CardPage = 1
  #turn = 0
  #rewind: Rewind | null = null

  constructor(orderedIds: readonly string[], now: number) {
    this.#queue = { ids: orderedIds, cursor: 0 }
    this.#knownWordCount = orderedIds.length
    this.#encounter(now)
  }

  get currentId(): string | undefined { return this.#queue.ids[this.#queue.cursor] }
  get round(): number { return this.#round }
  get page(): CardPage { return this.#page }
  get turn(): number { return this.#turn }
  get canRewind(): boolean { return this.#rewind !== null }
  get previousSeenAt(): number | null { return this.#previousSeenAt }
  get stamps(): readonly Stamp[] { return this.#stamps }
  get completedWordCount(): number | null { return this.#completedWordCount }
  get matchedCount(): number { return this.#matched.size }
  get total(): number { return this.#completedWordCount ?? this.#knownWordCount }
  get percent(): number { return this.total ? 100 * this.matchedCount / this.total : 0 }

  setPage(page: CardPage) {
    this.#page = page
  }

  decide(turn: number, decision: Decision, now: number): boolean {
    const current = this.currentId
    if (current === undefined || turn !== this.#turn) return false

    // A decision changes one queue cursor, one answer and at most one seen timestamp.
    const rewind: Rewind = {
      queue: this.#queue,
      retry: this.#retry,
      retryLength: this.#retry.length,
      answeredId: current,
      decision,
      previousSeenAt: this.#previousSeenAt,
      round: this.#round,
      stampCount: this.#stamps.length,
      nextEncounter: null,
    }
    if (decision === 'dope') this.#matched.add(current)
    else this.#retry.push(current)
    this.#queue = { ids: this.#queue.ids, cursor: this.#queue.cursor + 1 }
    if (this.currentId === undefined) {
      if (this.#retry.length) {
        this.#queue = { ids: orderStudyIds(this.#retry, this.#seenAt), cursor: 0 }
        this.#retry = []
        this.#round++
      } else {
        this.#completedWordCount = this.#knownWordCount
        this.#stamps.push({ completedAt: now, wordCount: this.#knownWordCount })
      }
    }
    this.#page = 1
    this.#turn++
    rewind.nextEncounter = this.#encounter(now)
    this.#rewind = rewind
    return true
  }

  rewind(): boolean {
    const rewind = this.#rewind
    if (!rewind) return false
    this.#queue = rewind.queue
    this.#retry = rewind.retry
    this.#retry.length = rewind.retryLength
    if (rewind.decision === 'dope') this.#matched.delete(rewind.answeredId)
    if (rewind.nextEncounter) {
      const { id, previousSeenAt } = rewind.nextEncounter
      if (previousSeenAt === null) this.#seenAt.delete(id)
      else this.#seenAt.set(id, previousSeenAt)
    }
    this.#previousSeenAt = rewind.previousSeenAt
    this.#round = rewind.round
    this.#stamps.length = rewind.stampCount
    this.#completedWordCount = null
    this.#page = 1
    this.#turn++
    this.#rewind = null
    return true
  }

  startNextPrestige(ids: readonly string[], now: number): boolean {
    if (this.#completedWordCount === null) return false
    this.#queue = { ids: orderStudyIds(ids, this.#seenAt), cursor: 0 }
    this.#retry = []
    this.#matched.clear()
    this.#knownWordCount = ids.length
    this.#round = 1
    this.#completedWordCount = null
    this.#page = 1
    this.#turn++
    this.#rewind = null
    this.#encounter(now)
    return true
  }

  addNewIds(ids: readonly string[], now: number) {
    if (!ids.length) return
    const ordered = orderStudyIds(ids)
    this.#knownWordCount += ordered.length
    if (this.#rewind) this.#rewind.queue = insertAfterCurrent(this.#rewind.queue, ordered)
    if (this.#completedWordCount !== null) return
    const wasEmpty = this.currentId === undefined
    this.#queue = insertAfterCurrent(this.#queue, ordered)
    if (wasEmpty) {
      this.#turn++
      this.#encounter(now)
    }
  }

  #encounter(now: number): Encounter | null {
    const id = this.currentId
    this.#previousSeenAt = id === undefined ? null : this.#seenAt.get(id) ?? null
    if (id === undefined) return null
    this.#seenAt.set(id, now)
    return { id, previousSeenAt: this.#previousSeenAt }
  }
}
