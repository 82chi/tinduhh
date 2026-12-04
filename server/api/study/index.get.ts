import { LEGACY_SYNC_BYTES } from '../../../app/utils/study-sync'

export default defineEventHandler(async (event) => {
  await requireOwner(event)
  const snapshot = await transact(async (sql) => {
    const row = await lockStudy(sql, false)
    const study = await loadStudy(sql, row)
    return { revision: row.revision, audioEnabled: row.audio_enabled, selectiveStudyEnabled: selectiveStudyEnabled(), study: study.snapshot() }
  })
  const body = JSON.stringify(snapshot)
  if (Buffer.byteLength(body) > LEGACY_SYNC_BYTES) {
    throw createError({ statusCode: 413, statusMessage: 'Reload Tinduh to use split study sync' })
  }
  setResponseHeader(event, 'Content-Type', 'application/json; charset=utf-8')
  return body
})
