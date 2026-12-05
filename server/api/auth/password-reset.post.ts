import { z } from 'zod'

const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('request'), email: z.string().trim().email().max(254) }).strict(),
  z.object({ action: z.literal('complete'), token: z.string().min(16).max(1024), password: z.string().min(12).max(128) }).strict(),
])

export default defineEventHandler(async (event) => {
  privateResponse(event)
  sameOrigin(event)
  requireMultiUser()
  const request = await readValidatedBody(event, input.parse)
  if (request.action === 'request') await requestPasswordEmail(normalizeAddress(request.email))
  else {
    await throttleAuth('reset-complete-global', 'all', 120)
    await throttleAuth('reset-complete', request.token, 8)
    await neonAuthRequest('reset-password', { token: request.token, newPassword: request.password })
  }
  return { success: true }
})
