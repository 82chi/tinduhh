import { z } from 'zod'
import type { StudyRequest } from '../../../app/utils/study-contract'

const turn = z.number().int().nonnegative()
const command = z.discriminatedUnion('type', [
  z.object({ type: z.literal('vote'), turn, decision: z.enum(['dope', 'nope']),
    wordId: z.string().min(1).max(1024).refine(id => !id.includes('\0')).optional() }),
  z.object({ type: z.literal('rewind'), turn }),
  z.object({ type: z.literal('start'), turn }),
  z.object({ type: z.literal('page'), turn, page: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]) }),
  z.object({ type: z.literal('audio'), enabled: z.boolean() }),
  z.object({ type: z.literal('mode'), turn, category: z.enum(['dope', 'nope', 'unseen']).nullable() }),
])
// Keep the original field order and omit absent fields for legacy receipt hashes.
const input = z.object({ id: z.string().uuid(), revision: turn, at: z.number().int().min(946684800000), command,
  version: z.literal(2).optional(), catalogRevision: turn.optional() }).refine(({ command, version, catalogRevision }) =>
  (catalogRevision === undefined || (command.type === 'start' && version === 2)) &&
  (command.type !== 'mode' || version === 2) &&
  (command.type !== 'vote' || (version === 2 ? command.wordId !== undefined : command.wordId === undefined)))

export default defineEventHandler(async (event) => {
  sameOrigin(event)
  return withStudyAccount(event, async (sql, account) => {
    const request: StudyRequest = await readValidatedBody(event, input.parse)
    if (account?.role === 'member' && request.version !== 2) throw createError({ statusCode: 403, statusMessage: 'Account-scoped commands are required' })
    if (request.at > Date.now() + 600_000) throw createError({ statusCode: 422, statusMessage: 'Check the device clock' })
    return recordStudyRequest(sql, request, account)
  }, 'command')
})
