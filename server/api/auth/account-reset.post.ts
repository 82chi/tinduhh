export default defineEventHandler(async event => {
  requireMultiUser()
  sameOrigin(event)
  const email = await withStudyAccount(event, async (_sql, account) => account!.email)
  await requestPasswordEmail(email)
  return { success: true }
})
