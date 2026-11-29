import { z } from 'zod'

export const importText = z.string().max(24_000_000)
