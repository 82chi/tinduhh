export default defineEventHandler(async (event) => {
  await requireOwner(event)
  return transact(async (sql) => {
    const row = await lockStudy(sql, false)
    const study = await loadStudy(sql, row)
    return { revision: row.revision, audioEnabled: row.audio_enabled, study: study.snapshot() }
  })
})
