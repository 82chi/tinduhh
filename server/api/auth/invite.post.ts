import { z } from 'zod'

const credentials = { token: z.string().regex(/^[a-zA-Z0-9_-]{43}$/u), email: z.string().trim().email().max(254).optional() }
const input = z.discriminatedUnion('action', [
  z.object({ ...credentials, action: z.literal('prepare') }).strict(),
  z.object({ ...credentials, action: z.literal('inspect') }).strict(),
  z.object({ ...credentials, action: z.literal('verification-email') }).strict(),
  z.object({ ...credentials, action: z.literal('complete'), password: z.string().min(1).max(256), otp: z.string().regex(/^\d{6}$/u).optional() }).strict(),
])

export default defineEventHandler(async (event) => {
  privateResponse(event)
  sameOrigin(event)
  requireInvitations()
  const request = await readValidatedBody(event, input.parse)
  const hash = accountHash(request.token)
  await throttleAuth('invite-lookup-global', 'all', 240)
  await throttleAuth('invite-lookup', hash, 30)
  const email = await invitedEmail(hash)
  if (request.email && normalizeAddress(request.email) !== email) throw createError({ statusCode: 403, statusMessage: 'Invitation is bound to the invited address' })
  if (request.action === 'inspect') return { email }
  if (request.action === 'complete') {
    await completeInvite(request.token, email, request.password, request.otp)
  } else {
    await validateInvite(hash, email)
    if (request.action === 'prepare') await prepareInvite(hash, email)
    else {
      await requireBoundInvite(hash, email)
      await throttleAuth('verify-email', email, 4)
      await neonAuthRequest('email-otp/send-verification-otp', { email, type: 'email-verification' })
    }
  }
  return { success: true }
})
