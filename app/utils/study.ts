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

interface Answer {
  decision: Decision
  round: number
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
  previousAnswer: Answer | null
}

export interface StudySnapshot {
  queue: Queue
  retry: string[]
  matched: string[]
  seenAt: [string, number][]
  answers: [string, Answer][]
  previousSeenAt: number | null
  round: number
  stamps: Stamp[]
  knownWordCount: number
  completedWordCount: number | null
  page: CardPage
  turn: number
  rewind: (Omit<Rewind, 'queue'> & { queue: { ids: readonly string[] | null, cursor: number } }) | null
}

export function orderStudyIds(ids: readonly string[], seenAt?: ReadonlyMap<string, number>, random = Math.random): string[] {
  const keys = [...ids]
  for (let index = keys.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1))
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
  #answers = new Map<string, Answer>()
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
  get prestigeNumber(): number { return this.#stamps.length + Number(this.#completedWordCount === null) }

  nextCardIds(count: number): string[] {
    const { ids, cursor } = this.#queue
    const next = ids.slice(cursor, cursor + count)
    next.push(...this.#retry.slice(0, count - next.length))
    if (this.#rewind) next.push(this.#rewind.answeredId)
    return [...new Set(next)]
  }

  progressFor(id: string) {
    const answer = this.#answers.get(id)
    return {
      lastSeenAt: this.#seenAt.get(id) ?? null,
      round: answer?.round ?? null,
      status: answer ? answer.decision === 'dope' ? 'DOPE' : 'NOPE' : 'UNSEEN',
    }
  }

  snapshot(): StudySnapshot {
    const rewind = this.#rewind
    return {
      queue: this.#queue, retry: [...this.#retry], matched: [...this.#matched],
      seenAt: [...this.#seenAt], answers: [...this.#answers],
      previousSeenAt: this.#previousSeenAt, round: this.#round, stamps: [...this.#stamps],
      knownWordCount: this.#knownWordCount, completedWordCount: this.#completedWordCount,
      page: this.#page, turn: this.#turn,
      rewind: rewind ? {
        ...rewind, retry: [...rewind.retry],
        queue: { ids: rewind.queue.ids === this.#queue.ids ? null : rewind.queue.ids, cursor: rewind.queue.cursor },
      } : null,
    }
  }

  static restore(snapshot: StudySnapshot): StudySession {
    const session = new StudySession([], 0)
    session.#queue = { ...snapshot.queue }
    session.#retry = [...snapshot.retry]
    session.#matched = new Set(snapshot.matched)
    session.#seenAt = new Map(snapshot.seenAt)
    session.#answers = new Map(snapshot.answers)
    session.#previousSeenAt = snapshot.previousSeenAt
    session.#round = snapshot.round
    session.#stamps = [...snapshot.stamps]
    session.#knownWordCount = snapshot.knownWordCount
    session.#completedWordCount = snapshot.completedWordCount
    session.#page = snapshot.page
    session.#turn = snapshot.turn
    const rewind = snapshot.rewind
    session.#rewind = rewind ? {
      ...rewind, retry: [...rewind.retry],
      queue: { ids: rewind.queue.ids ?? snapshot.queue.ids, cursor: rewind.queue.cursor },
    } : null
    return session
  }

  setPage(page: CardPage) {
    this.#page = page
  }

  decide(turn: number, decision: Decision, now: number, random = Math.random): boolean {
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
      previousAnswer: this.#answers.get(current) ?? null,
    }
    this.#answers.set(current, { decision, round: this.#round })
    if (decision === 'dope') this.#matched.add(current)
    else this.#retry.push(current)
    this.#queue = { ids: this.#queue.ids, cursor: this.#queue.cursor + 1 }
    if (this.currentId === undefined) {
      if (this.#retry.length) {
        this.#queue = { ids: orderStudyIds(this.#retry, this.#seenAt, random), cursor: 0 }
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
    if (rewind.previousAnswer) this.#answers.set(rewind.answeredId, rewind.previousAnswer)
    else this.#answers.delete(rewind.answeredId)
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

  startNextPrestige(ids: readonly string[], now: number, random = Math.random): boolean {
    if (this.#completedWordCount === null) return false
    this.#queue = { ids: orderStudyIds(ids, this.#seenAt, random), cursor: 0 }
    this.#retry = []
    this.#matched.clear()
    this.#answers.clear()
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
