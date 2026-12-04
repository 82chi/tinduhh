export type CardPage = 1 | 2 | 3 | 4
export type Decision = 'dope' | 'nope'
export type StudyCategory = Decision | 'unseen'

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

interface Selection {
  category: StudyCategory
  queue: Queue
}

interface PausedCard {
  id: string | null
  page: CardPage
  previousSeenAt: number | null
}

interface SelectiveState {
  selection: Selection | null
  paused: PausedCard | null
  retry: Set<string>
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
  selective?: {
    selection: Selection | null
    paused: PausedCard | null
    page: CardPage
    wasRetry: boolean
    encounteredAt: number
  }
}

type SavedQueue = { ids: readonly string[] | null, cursor: number }
type SavedSelection = Omit<Selection, 'queue'> & { queue: SavedQueue }
type SavedRewind = Omit<Rewind, 'queue' | 'selective'> & {
  queue: SavedQueue
  selective?: Omit<NonNullable<Rewind['selective']>, 'selection'> & { selection: SavedSelection | null }
}

export interface StudySnapshot {
  version?: 2
  selection?: Selection | null
  paused?: PausedCard | null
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
  rewind: SavedRewind | null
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

function validQueue(queue: Queue | undefined): queue is Queue {
  return !!queue && Array.isArray(queue.ids) && Number.isSafeInteger(queue.cursor) &&
    queue.cursor >= 0 && queue.cursor <= queue.ids.length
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
  #selective: SelectiveState | null = null

  constructor(orderedIds: readonly string[], now: number) {
    this.#queue = { ids: orderedIds, cursor: 0 }
    this.#knownWordCount = orderedIds.length
    this.#encounter(now)
  }

  get currentId(): string | undefined {
    if (this.#completedWordCount !== null) return undefined
    const queue = this.#selective?.selection?.queue ?? this.#queue
    return queue.ids[queue.cursor]
  }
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
  get version(): 1 | 2 { return this.#selective ? 2 : 1 }
  get category(): StudyCategory | null { return this.#selective?.selection?.category ?? null }
  get rewindEncounterId(): string | undefined { return this.#rewind?.nextEncounter?.id }
  get counts(): Record<StudyCategory, number> {
    return { dope: this.matchedCount, nope: this.#answers.size - this.matchedCount, unseen: this.total - this.#answers.size }
  }

  enableSelectiveState() {
    if (this.#selective) return
    let dope = 0
    for (const [id, answer] of this.#answers) {
      if (!answer || (answer.decision !== 'dope' && answer.decision !== 'nope') ||
        !Number.isSafeInteger(answer.round) || answer.round < 1 || answer.round > this.#round ||
        (answer.decision === 'dope' && !this.#matched.has(id))) {
        throw new Error('Inconsistent study checkpoint')
      }
      if (answer.decision === 'dope') dope++
    }
    if (this.#answers.size > this.total || dope !== this.#matched.size ||
      this.#retry.some(id => this.#answers.get(id)?.decision !== 'nope')) {
      throw new Error('Inconsistent study checkpoint')
    }
    this.#selective = { selection: null, paused: null, retry: new Set(this.#retry) }
  }

  nextCardIds(count: number): string[] {
    if (this.#selective) return this.#selectiveCardIds(count)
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
    const selective = this.#selective
    const previousSelection = rewind?.selective?.selection
    const sharedSelection = previousSelection && previousSelection.queue.ids === selective?.selection?.queue.ids
    return {
      ...(selective ? { version: 2 as const, selection: selective.selection, paused: selective.paused } : {}),
      queue: this.#queue, retry: [...(selective?.retry ?? this.#retry)], matched: [...this.#matched],
      seenAt: [...this.#seenAt], answers: [...this.#answers],
      previousSeenAt: this.#previousSeenAt, round: this.#round, stamps: [...this.#stamps],
      knownWordCount: this.#knownWordCount, completedWordCount: this.#completedWordCount,
      page: this.#page, turn: this.#turn,
      rewind: rewind ? {
        ...rewind, retry: [...rewind.retry],
        queue: { ids: rewind.queue.ids === this.#queue.ids ? null : rewind.queue.ids, cursor: rewind.queue.cursor },
        ...(sharedSelection && rewind.selective ? {
          selective: { ...rewind.selective, selection: {
            ...previousSelection, queue: { ...previousSelection.queue, ids: null },
          } },
        } : {}),
      } : null,
    }
  }

  static restore(snapshot: StudySnapshot): StudySession {
    if ((snapshot.version !== undefined && snapshot.version !== 2) ||
      !validQueue(snapshot.queue) || !Array.isArray(snapshot.retry) ||
      !Array.isArray(snapshot.matched) || !Array.isArray(snapshot.seenAt) ||
      !Array.isArray(snapshot.answers) || !Array.isArray(snapshot.stamps) ||
      !Number.isSafeInteger(snapshot.round) || snapshot.round < 1 ||
      !Number.isSafeInteger(snapshot.turn) || snapshot.turn < 0 ||
      ![1, 2, 3, 4].includes(snapshot.page) ||
      !Number.isSafeInteger(snapshot.knownWordCount) || snapshot.knownWordCount < 0 ||
      (snapshot.version === 2 && (snapshot.selection === undefined || snapshot.paused === undefined ||
        Boolean(snapshot.selection) !== Boolean(snapshot.paused) ||
        (snapshot.selection !== null && (!validQueue(snapshot.selection.queue) ||
          snapshot.selection.queue.cursor >= snapshot.selection.queue.ids.length ||
          !['dope', 'nope', 'unseen'].includes(snapshot.selection.category)))))) {
      throw new Error('Unsupported or invalid study checkpoint')
    }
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
    if (rewind) {
      const { selective, ...previous } = rewind
      session.#rewind = {
        ...previous, retry: [...rewind.retry],
        queue: { ids: rewind.queue.ids ?? snapshot.queue.ids, cursor: rewind.queue.cursor },
      }
      if (selective) {
        const selection = selective.selection
        const ids = selection?.queue.ids ?? snapshot.selection?.queue.ids
        if (selection && !ids) throw new Error('Missing Rewind selection queue')
        session.#rewind.selective = {
          ...selective, selection: selection && ids ? { ...selection, queue: { ...selection.queue, ids } } : null,
        }
      }
    }
    if (snapshot.version === 2) {
      session.enableSelectiveState()
      session.#selective!.selection = snapshot.selection ?? null
      session.#selective!.paused = snapshot.paused ?? null
    }
    return session
  }

  setPage(page: CardPage) {
    this.#page = page
  }

  decide(turn: number, decision: Decision, now: number, random = Math.random): boolean {
    const current = this.currentId
    if (current === undefined || turn !== this.#turn) return false
    if (this.#selective) return this.#decideSelective(this.#selective, current, decision, now, random)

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
    if (this.#selective && rewind.selective) return this.#rewindSelective(this.#selective, rewind, rewind.selective)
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
    if (this.#selective) this.#selective = { selection: null, paused: null, retry: new Set(this.#retry) }
    return true
  }

  startNextPrestige(ids: readonly string[], now: number, random = Math.random): boolean {
    if (this.#completedWordCount === null) return false
    this.#queue = { ids: orderStudyIds(ids, this.#seenAt, random), cursor: 0 }
    this.#retry = []
    if (this.#selective) this.#selective = { selection: null, paused: null, retry: new Set() }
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
    if (this.#selective) {
      const known = new Set([...this.#queue.ids, ...this.#answers.keys(), ...(this.#rewind?.queue.ids ?? [])])
      ids = [...new Set(ids)].filter(id => !known.has(id))
      if (!ids.length) return
    }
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

  select(category: StudyCategory | null, now: number, random: () => number): boolean {
    const selective = this.#selective
    if (!selective || this.#completedWordCount !== null || category === this.category) return false
    const current = this.currentId
    if (category === null) {
      this.#resumeNormal(selective, current, now)
    } else {
      const candidates = category === 'unseen'
        ? this.#queue.ids.slice(this.#queue.cursor).filter(id => !this.#answers.has(id))
        : [...this.#answers].filter(([, answer]) => answer.decision === category).map(([id]) => id)
      if (!candidates.length) return false
      const ordered = orderStudyIds(candidates, this.#seenAt, random)
      this.#deferRepeatedCard(ordered, current)
      selective.paused ??= { id: current ?? null, page: this.#page, previousSeenAt: this.#previousSeenAt }
      selective.selection = { category, queue: { ids: ordered, cursor: 0 } }
      this.#page = 1
      if (this.currentId !== current) this.#encounter(now)
    }
    this.#turn++
    return true
  }

  #selectiveCardIds(count: number): string[] {
    if (this.#completedWordCount !== null || !this.#selective) return this.#rewind ? [this.#rewind.answeredId] : []
    const ids = new Set<string>()
    const selected = this.#selective.selection?.queue
    if (selected) {
      for (let index = selected.cursor; index < selected.ids.length && ids.size < count; index++) ids.add(selected.ids[index]!)
    }
    for (let index = this.#queue.cursor; index < this.#queue.ids.length && ids.size < count; index++) {
      const id = this.#queue.ids[index]!
      if (this.#isNormalCandidate(id)) ids.add(id)
    }
    for (const id of this.#selective.retry) {
      if (ids.size >= count) break
      ids.add(id)
    }
    if (this.#rewind) ids.add(this.#rewind.answeredId)
    return [...ids]
  }

  #isNormalCandidate(id: string): boolean {
    const answer = this.#answers.get(id)
    return !answer || (answer.decision === 'nope' && answer.round < this.#round)
  }

  #deferRepeatedCard(ids: string[], previous: string | undefined) {
    if (ids.length > 1 && previous !== undefined && ids[0] === previous) ids.push(ids.shift()!)
  }

  #advanceNormal(selective: SelectiveState, current: string, random: () => number) {
    const { ids } = this.#queue
    let { cursor } = this.#queue
    while (cursor < ids.length && !this.#isNormalCandidate(ids[cursor]!)) cursor++
    if (cursor < ids.length) {
      if (cursor !== this.#queue.cursor) this.#queue = { ids, cursor }
    } else if (selective.retry.size) {
      const retry = orderStudyIds([...selective.retry], this.#seenAt, random)
      this.#deferRepeatedCard(retry, current)
      this.#queue = { ids: retry, cursor: 0 }
      selective.retry = new Set()
      this.#round++
    }
  }

  #resumeNormal(selective: SelectiveState, previous: string | undefined, now: number): Encounter | null {
    const paused = selective.paused
    selective.selection = null
    selective.paused = null
    if (paused && this.currentId === paused.id) {
      this.#page = paused.page
      this.#previousSeenAt = paused.previousSeenAt
    } else {
      this.#page = 1
      if (this.currentId !== previous) return this.#encounter(now)
    }
    return null
  }

  #decideSelective(selective: SelectiveState, current: string, decision: Decision, now: number, random: () => number): boolean {
    const previousRetry = selective.retry
    const selection = selective.selection
    const rewind: Rewind = {
      queue: this.#queue, retry: [], retryLength: 0, answeredId: current, decision,
      previousSeenAt: this.#previousSeenAt, round: this.#round, stampCount: this.#stamps.length,
      nextEncounter: null, previousAnswer: this.#answers.get(current) ?? null,
      selective: { selection, paused: selective.paused, page: this.#page, wasRetry: previousRetry.has(current), encounteredAt: now },
    }
    this.#answers.set(current, { decision, round: this.#round })
    if (decision === 'dope') {
      this.#matched.add(current)
      previousRetry.delete(current)
    } else {
      this.#matched.delete(current)
      previousRetry.add(current)
    }
    this.#turn++
    this.#page = 1
    const { dope, nope, unseen } = this.counts
    if (this.total > 0 && dope === this.total && nope === 0 && unseen === 0) {
      this.#completedWordCount = this.total
      this.#stamps.push({ completedAt: now, wordCount: this.total })
      selective.selection = null
      selective.paused = null
      this.#previousSeenAt = null
    } else {
      this.#advanceNormal(selective, current, random)
      if (selective.retry !== previousRetry) rewind.retry = [...previousRetry]
      if (selection) {
        const cursor = selection.queue.cursor + 1
        if (cursor < selection.queue.ids.length) {
          selective.selection = { ...selection, queue: { ...selection.queue, cursor } }
          rewind.nextEncounter = this.#encounter(now)
        } else {
          rewind.nextEncounter = this.#resumeNormal(selective, current, now)
        }
      } else {
        rewind.nextEncounter = this.#encounter(now)
      }
    }
    this.#rewind = rewind
    return true
  }

  #rewindSelective(selective: SelectiveState, rewind: Rewind, previous: NonNullable<Rewind['selective']>): boolean {
    if (this.#round !== rewind.round) selective.retry = new Set(rewind.retry)
    if (previous.wasRetry) selective.retry.add(rewind.answeredId)
    else selective.retry.delete(rewind.answeredId)
    if (rewind.previousAnswer) this.#answers.set(rewind.answeredId, rewind.previousAnswer)
    else this.#answers.delete(rewind.answeredId)
    if (rewind.previousAnswer?.decision === 'dope') this.#matched.add(rewind.answeredId)
    else this.#matched.delete(rewind.answeredId)
    const encounter = rewind.nextEncounter
    if (encounter && this.#seenAt.get(encounter.id) === previous.encounteredAt) {
      if (encounter.previousSeenAt === null) this.#seenAt.delete(encounter.id)
      else this.#seenAt.set(encounter.id, encounter.previousSeenAt)
    }
    this.#queue = rewind.queue
    selective.selection = previous.selection
    selective.paused = previous.paused
    this.#page = previous.page
    this.#previousSeenAt = rewind.previousSeenAt
    this.#round = rewind.round
    this.#stamps.length = rewind.stampCount
    this.#completedWordCount = null
    this.#turn++
    this.#rewind = null
    return true
  }

  #encounter(now: number): Encounter | null {
    const id = this.currentId
    this.#previousSeenAt = id === undefined ? null : this.#seenAt.get(id) ?? null
    if (id === undefined) return null
    this.#seenAt.set(id, now)
    return { id, previousSeenAt: this.#previousSeenAt }
  }
}
