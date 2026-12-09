export default defineEventHandler(async (event) => {
  return withStudyAccount(event, async (sql, account) => {
    const row = await lockStudy(sql, false, account)
    return { revision: row.revision, selectiveStudyEnabled: selectiveStudyEnabled(),
      catalogRevision: account ? await catalogRevision(sql) : undefined,
      account: account && getRequestHeader(event, 'x-tinduh-offline') === '1' ? describeAccount(account, event) : undefined }
  })
})
