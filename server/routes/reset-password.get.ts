export default defineEventHandler((event) => {
  requireMultiUser()
  return accountPage(event, 'reset')
})
