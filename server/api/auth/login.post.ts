import { z } from 'zod'

const credentials = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(256) })

export default defineEventHandler(async (event) => {
  sameOrigin(event)
  const { email, password } = await readValidatedBody(event, credentials.parse)
  if (multiUserEnabled()) await loginAccount(event, email, password)
  else await loginOwner(event, email, password)
  return { signedIn: true }
})
