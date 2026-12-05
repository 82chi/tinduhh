import type { H3Event } from 'h3'

export function accountPage(event: H3Event, mode: 'join' | 'reset') {
  privateResponse(event)
  setResponseHeader(event, 'Content-Type', 'text/html; charset=utf-8')
  setResponseHeader(event, 'Referrer-Policy', 'no-referrer')
  setResponseHeader(event, 'Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'")
  const heading = mode === 'join' ? 'Join Tinduh' : 'Set your Tinduh password'
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${heading}</title><link rel="stylesheet" href="/tinduh-account.css"><main data-account-page="${mode}"><header>Tinduh.</header><section><h1>${heading}</h1>
<form>${mode === 'join' ? '<p><label>Invited email <input name="email" type="email" readonly autocomplete="off" aria-readonly="true"></label></p><button value="prepare">Send password setup email</button>' : ''}
<p><label>Password <input name="password" type="password" autocomplete="${mode === 'join' ? 'current-password' : 'new-password'}" minlength="12" maxlength="128"></label></p>
${mode === 'join' ? '<button value="verification-email">Send confirmation code</button><p><label>Email confirmation code <input name="otp" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}"></label></p>' : ''}
<button value="complete">${mode === 'join' ? 'Accept invitation' : 'Save password'}</button></form>
<p role="status" aria-live="polite"></p><button id="account-retry" type="button" hidden>Retry</button><p><a href="/">Go to sign in</a></p></section></main><script defer src="/tinduh-account.js"></script></html>`
}
