import type { CardPage, Decision, StudySession, StudySnapshot } from './study'

export type StudyCommand =
  | { type: 'vote', turn: number, decision: Decision }
  | { type: 'rewind', turn: number }
  | { type: 'start', turn: number }
  | { type: 'page', turn: number, page: CardPage }
  | { type: 'audio', enabled: boolean }

export interface StudyRequest {
  id: string
  revision: number
  at: number
  command: StudyCommand
}

export interface StudyBootstrap {
  revision: number
  audioEnabled: boolean
  study: StudySnapshot
}

export interface StudyAck {
  appliedRevision: number
  revision: number
}

export interface ImportCounts {
  added: number
  updated: number
  duplicates: number
  errors: { line: number, message: string }[]
}

export const CARD_WINDOW = 32

// The same request must pick the same tie order on the client and on every replay.
export function requestRandom(id: string): () => number {
  let state = 2166136261
  for (const character of id) state = Math.imul(state ^ character.charCodeAt(0), 16777619)
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) | 0
    return (state >>> 0) / 4294967296
  }
}

export function applyStudyCommand(study: StudySession, request: StudyRequest, ids: readonly string[] = []): boolean {
  const command = request.command
  if (command.type === 'audio') return true
  if (command.turn !== study.turn) return false
  switch (command.type) {
    case 'vote': return study.decide(command.turn, command.decision, request.at, requestRandom(request.id))
    case 'rewind': return study.rewind()
    case 'start': return study.startNextPrestige(ids, request.at, requestRandom(request.id))
    case 'page':
      if (!study.currentId) return false
      study.setPage(command.page)
      return true
  }
}
