export default defineEventHandler(async (event) => {
  await requireOwner(event)
  const { rows } = await database().query<{ revision: number }>('SELECT revision FROM tinduh.study_state WHERE singleton')
  return { ...rows[0], selectiveStudyEnabled: selectiveStudyEnabled() }
})
