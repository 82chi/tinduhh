const page = document.querySelector('[data-account-page]')
const form = page.querySelector('form')
const status = page.querySelector('[role="status"]')
const retry = document.querySelector('#account-retry')
const mode = page.dataset.accountPage
let token = (mode === 'join' ? location.hash.slice(1) : new URL(location.href).searchParams.get('token')) || history.state?.tinduhEnrollment
history.replaceState(token ? { tinduhEnrollment: token } : null, '', location.pathname)
const buttons = [...form.querySelectorAll('button')]
let invited = false
let lastAction

async function send(action, body) {
  const endpoint = mode === 'join' ? 'invite' : 'password-reset'
  const response = await fetch('/api/auth/' + endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, token, ...body }),
  })
  if (!response.ok) {
    if (response.status === 429) throw new Error('Wait before trying again.')
    if (action === 'inspect' && response.status === 403) throw new Error('This invitation is no longer available.')
    throw new Error('This request could not be completed. Check the details or try again.')
  }
  return response.json()
}

async function loadInvite() {
  buttons.forEach(button => { button.disabled = true })
  retry.hidden = true
  status.textContent = 'Checking invitation…'
  try {
    const result = await send('inspect', {})
    form.elements.namedItem('email').value = result.email
    invited = true
    status.textContent = ''
    buttons.forEach(button => { button.disabled = false })
  } catch (error) {
    status.textContent = error.message
    retry.hidden = false
  }
}

if (!token) {
  status.textContent = 'Open the original link to continue.'
  for (const button of form.querySelectorAll('button')) button.disabled = true
} else if (mode === 'join') void loadInvite()

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  const action = event.submitter?.value
  if (!token || !action || (mode === 'join' && !invited)) return
  const fields = new FormData(form)
  const body = {}
  if (action === 'complete') {
    body.password = fields.get('password')
    if (!body.password) {
      status.textContent = 'Enter your password.'
      return
    }
    if (mode === 'join' && fields.get('otp')) body.otp = fields.get('otp')
  }
  lastAction = event.submitter
  retry.hidden = true
  status.textContent = 'Working…'
  buttons.forEach(button => { button.disabled = true })
  try {
    await send(action, body)
    if (action === 'complete') {
      form.reset()
      form.hidden = true
      token = undefined
      history.replaceState(null, '', location.pathname)
      status.textContent = mode === 'join' ? 'Invitation accepted. Open Tinduh and sign in.' : 'Password saved. Return to the invitation if this is your first sign-in.'
    } else status.textContent = 'Check the invited email address for the message.'
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : 'Try again.'
    retry.hidden = false
  } finally {
    buttons.forEach(button => { button.disabled = false })
  }
})

retry.addEventListener('click', () => {
  if (mode === 'join' && !invited) void loadInvite()
  else if (lastAction) form.requestSubmit(lastAction)
})
