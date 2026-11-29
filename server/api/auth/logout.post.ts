export default defineEventHandler(async (event) => {
  sameOrigin(event)
  await logoutOwner(event)
  return { signedIn: false }
})
