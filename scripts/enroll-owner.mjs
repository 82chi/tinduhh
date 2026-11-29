import { appendFile } from 'node:fs/promises'

const email = process.env.TINDUH_OWNER_EMAIL?.trim().toLowerCase()
const base = process.env.NEON_AUTH_BASE_URL
const origin = process.env.TINDUH_ORIGIN ?? 'http://127.0.0.1:3000'
const envFile = process.argv[2] ?? '.env'
if (!email || !base || new URL(base).protocol !== 'https:' || process.env.TINDUH_OWNER_ID) {
  throw new Error('Set TINDUH_OWNER_EMAIL and NEON_AUTH_BASE_URL in the chosen environment, and enroll only once.')
}

process.stdin.setEncoding('utf8')
let password = ''
for await (const chunk of process.stdin) password += chunk
password = password.replace(/\r?\n$/u, '')
if (password.length < 16 || password.length > 128) throw new Error('Use an owner password of 16 to 128 characters.')

const response = await fetch(base.replace(/\/$/u, '') + '/sign-up/email', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Origin: origin },
  body: JSON.stringify({ name: 'Tinduh Owner', email, password }),
  redirect: 'error',
  signal: AbortSignal.timeout(20_000),
})
if (!response.ok) throw new Error('Neon Auth enrollment returned HTTP ' + response.status + '. Check the selected branch, signup settings and trusted origin.')
const { user } = await response.json()
if (!user?.id || user.email?.toLowerCase() !== email || !/^[a-zA-Z0-9_-]+$/u.test(user.id)) {
  throw new Error('Unexpected Neon Auth owner identity.')
}
await appendFile(envFile, '\nTINDUH_OWNER_ID=' + user.id + '\n', { flag: 'a' })
console.log('Tinduh owner ID saved to the selected local environment file.')
