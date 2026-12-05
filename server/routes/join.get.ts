export default defineEventHandler((event) => {
  requireInvitations()
  return accountPage(event, 'join')
})
