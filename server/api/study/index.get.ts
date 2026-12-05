import { LEGACY_SYNC_BYTES } from '../../../app/utils/study-sync'

export default defineEventHandler(async (event) => {
  const snapshot = await withStudyAccount(event, async (sql, account) => {
    const row = await lockStudy(sql, Boolean(account), account)
    const study = await loadStudy(sql, row, account)
    await applyCatalog(sql, row, study, account)
    return { revision: row.revision, audioEnabled: row.audio_enabled, selectiveStudyEnabled: selectiveStudyEnabled(), study: study.snapshot() }
  })
  const body = JSON.stringify(snapshot)
  if (Buffer.byteLength(body) > LEGACY_SYNC_BYTES) {
    throw createError({ statusCode: 413, statusMessage: 'Reload Tinduh to use split study sync' })
  }
  setResponseHeader(event, 'Content-Type', 'application/json; charset=utf-8')
  return body
})
