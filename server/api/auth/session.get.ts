export default defineEventHandler(async (event) => {
  requireMultiUser()
  return withStudyAccount(event, async (_sql, account) => describeAccount(account!))
})
