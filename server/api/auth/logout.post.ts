export default defineEventHandler(async (event) => {
  sameOrigin(event)
  if (multiUserEnabled()) await logoutAccount(event)
  else await logoutOwner(event)
  return { signedIn: false }
})
