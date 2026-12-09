<script setup lang="ts">
interface Invitation { id: string, email: string, createdAt: string, expiresAt: string, status: 'Pending' | 'Accepted' | 'Expired' | 'Revoked' }
interface Member { id: string, email: string, joinedAt: string, suspended: boolean }
const props = defineProps<{ account: { userId: string, email: string, role: 'owner' | 'member' }, heldCount: number, canManage: boolean }>()
const emit = defineEmits<{ close: [], import: [], signout: [] }>()
const section = ref<'menu' | 'account' | 'invite' | 'members'>('menu')
const isOwner = computed(() => props.account.role === 'owner')
const role = computed(() => isOwner.value ? 'Owner' : 'Member')
const email = ref('')
const invitation = shallowRef<{ url: string, expiresAt: string }>()
const invitations = ref<Invitation[]>([])
const members = ref<Member[]>([])
const confirming = shallowRef<Member>()
const busy = ref(false)
const error = ref('')
const message = ref('')
const requests = new AbortController()
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const date = (value: string) => dateFormat.format(new Date(value))
onBeforeUnmount(() => requests.abort())

async function call<T>(url: string, body?: object) {
  if (!props.canManage) throw new Error('Connect to manage your account')
  return await $fetch<T>(url, {
    method: body ? 'POST' : 'GET', body, headers: { 'X-Tinduh-Account': props.account.userId },
    timeout: 20_000, retry: 0, signal: requests.signal,
  })
}

async function run(action: () => Promise<void>, onError: string) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  message.value = ''
  try { await action() } catch {
    if (!requests.signal.aborted) error.value = onError
  } finally { busy.value = false }
}

function go(next: typeof section.value) {
  invitation.value = undefined
  confirming.value = undefined
  message.value = ''
  error.value = ''
  section.value = next
  if (next === 'members') void run(loadDirectory, 'Could not load members. Try again.')
}

async function loadDirectory() {
  const directory = await call<{ invitations: Invitation[], members: Member[] }>('/api/members')
  invitations.value = directory.invitations
  members.value = directory.members
}

async function issue(address: string) {
  await run(async () => {
    invitation.value = await call<{ url: string, expiresAt: string }>('/api/members/invitations', { action: 'issue', email: address })
    section.value = 'invite'
  }, 'Could not create the invitation. Try again.')
}

async function copyLink() {
  if (!invitation.value) return
  await run(async () => {
    await navigator.clipboard.writeText(invitation.value!.url)
    message.value = 'Link copied.'
  }, 'Copy the link from the field above.')
}

async function revoke(item: Invitation) {
  await run(async () => {
    await call('/api/members/invitations', { action: 'revoke', invitationId: item.id })
    await loadDirectory()
  }, 'Could not revoke the invitation. Try again.')
}

async function changeMember(member: Member) {
  await run(async () => {
    await call('/api/members/status', { memberId: member.id, suspended: !member.suspended })
    confirming.value = undefined
    await loadDirectory()
  }, 'Could not change member access. Try again.')
}

async function resetPassword() {
  await run(async () => {
    await call('/api/auth/account-reset', {})
    message.value = 'Check your email for a password reset link.'
  }, 'Could not send a password reset link. Try again.')
}
</script>

<template>
  <section class="mode-panel" aria-labelledby="mode-title">
    <header class="mode-heading">
      <h1 id="mode-title">{{ { menu: 'Mode', account: 'Account', invite: 'Invite a friend', members: 'Manage members' }[section] }}</h1>
      <button class="panel-back" type="button" :disabled="busy"
        @click="section === 'menu' ? emit('close') : go('menu')">
        <GlassIcon name="arrow-left" />
        <span>{{ section === 'menu' ? 'Back to Swipe' : 'Back to MODE' }}</span>
      </button>
    </header>

    <template v-if="section === 'menu'">
      <button type="button" class="mode-account" @click="go('account')">
        <span class="mode-avatar"><GlassIcon name="account" /></span>
        <span class="mode-account-text"><strong>Account</strong><span>{{ account.email }}</span></span>
        <span class="mode-role">{{ role }}</span>
      </button>
      <template v-if="isOwner">
        <h2>Vocabulary</h2>
        <div class="mode-tile">
          <button type="button" class="mode-row" :disabled="!canManage" @click="emit('import')"><GlassIcon name="import" />Import vocabulary<GlassIcon class="mode-arrow" name="chevron" /></button>
        </div>
        <h2>Members</h2>
        <div class="mode-tile">
          <button type="button" class="mode-row" :disabled="!canManage" @click="go('invite')"><GlassIcon name="invite" />Invite a friend<GlassIcon class="mode-arrow" name="chevron" /></button>
          <button type="button" class="mode-row" :disabled="!canManage" @click="go('members')"><GlassIcon name="members" />Manage members<GlassIcon class="mode-arrow" name="chevron" /></button>
        </div>
      </template>
      <button type="button" class="mode-row mode-signout" @click="emit('signout')"><GlassIcon name="signout" />Sign out</button>
    </template>

    <div v-else-if="section === 'account'" class="mode-detail">
      <p>{{ account.email }} <span class="mode-role">{{ role }}</span></p>
      <p v-if="heldCount">{{ heldCount }} unsynced operations are kept for this account on this device.</p>
      <button type="button" class="mode-button" :disabled="busy || !canManage" @click="resetPassword">Send password reset link</button>
    </div>

    <div v-else-if="section === 'invite' && isOwner" class="mode-detail">
      <form @submit.prevent="issue(email)">
        <label for="mode-invite-email">Invited email</label>
        <input id="mode-invite-email" v-model="email" autocomplete="email" type="email" required maxlength="254" :disabled="busy" />
        <button type="submit" class="mode-button" :disabled="busy">Create invitation</button>
      </form>
      <div v-if="invitation" class="mode-invitation-result">
        <label for="mode-invite-url">Invitation link</label>
        <input id="mode-invite-url" :value="invitation.url" readonly />
        <p>Expires {{ date(invitation.expiresAt) }}</p>
        <button type="button" class="mode-button" :disabled="busy" @click="copyLink">Copy link</button>
      </div>
    </div>

    <template v-else-if="section === 'members' && isOwner">
      <h2>Invitations</h2>
      <p v-if="!busy && !invitations.length && !error">No invitations.</p>
      <ul class="mode-list">
        <li v-for="item in invitations" :key="item.id" class="mode-detail">
          <strong>{{ item.email }}</strong><span class="mode-role">{{ item.status }}</span>
          <small>Created {{ date(item.createdAt) }} · Expires {{ date(item.expiresAt) }}</small>
          <div v-if="item.status !== 'Accepted'" class="mode-actions">
            <button v-if="item.status === 'Pending'" type="button" :disabled="busy" @click="revoke(item)">Revoke</button>
            <button type="button" :disabled="busy" @click="email = item.email; issue(item.email)">Reissue</button>
          </div>
        </li>
      </ul>
      <h2>Members</h2>
      <p v-if="!busy && !members.length && !error">No members.</p>
      <ul class="mode-list">
        <li v-for="member in members" :key="member.id" class="mode-detail">
          <strong>{{ member.email }}</strong><span class="mode-role">{{ member.suspended ? 'Suspended' : 'Active' }}</span>
          <small>Joined {{ date(member.joinedAt) }}</small>
          <div class="mode-actions">
            <button v-if="member.suspended" type="button" :disabled="busy" @click="changeMember(member)">Resume</button>
            <button v-else-if="confirming?.id !== member.id" type="button" :disabled="busy" @click="confirming = member">Suspend</button>
            <template v-else>
              <span>Sign out this member on all devices?</span>
              <button type="button" :disabled="busy" @click="changeMember(member)">Confirm suspension</button>
              <button type="button" :disabled="busy" @click="confirming = undefined">Cancel</button>
            </template>
          </div>
        </li>
      </ul>
      <button v-if="error" type="button" class="mode-button" :disabled="busy" @click="run(loadDirectory, 'Could not load members. Try again.')">Retry</button>
    </template>

    <p v-if="busy" class="mode-feedback" role="status">Working…</p>
    <p v-else-if="message" class="mode-feedback" role="status">{{ message }}</p>
    <p v-if="error" class="mode-feedback mode-error" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.mode-panel { display:flex; flex-direction:column; gap:10px; min-height:min(445px, 72svh); padding:clamp(11px,4vw,20px); margin:10px 0 0;
  border:1px solid rgb(255 255 255 / .8); border-radius:24px; background:rgb(255 255 255 / .33); box-shadow:0 12px 32px rgb(115 63 110 / .09); color:#4f4254; }
.mode-heading, .mode-row, .mode-account { display:flex; align-items:center; gap:9px; text-align:left; }
.mode-heading { justify-content:space-between; }
.mode-heading h1, .mode-panel h2 { margin:0; color:#806782; font-size:.69rem; font-weight:650; letter-spacing:.13em; text-transform:uppercase; }
.mode-account, .mode-tile, .mode-signout, .mode-detail { border-radius:16px; background:rgb(255 255 255 / .59); }
.mode-account { width:100%; min-width:0; padding:12px; }
.mode-avatar { display:grid; place-items:center; flex:0 0 35px; height:35px; border-radius:50%; color:#8b609c; background:#eddfef; }
.mode-account-text { display:flex; flex:1; min-width:0; flex-direction:column; gap:2px; }
.mode-account-text span, .mode-detail strong { overflow-wrap:anywhere; }
.mode-account-text span, .mode-detail small { font-size:.72rem; color:#6f5f76; }
.mode-role { display:inline-block; border-radius:16px; padding:3px 8px; font-size:.68rem; color:#704882; background:#f0e2f0; margin-inline-start:4px; }
.mode-row { width:100%; min-height:44px; padding:8px 12px; font-size:.84rem; }
.mode-row :deep(.glass-icon), .mode-avatar :deep(.glass-icon) { width:17px; height:17px; color:#946ea2; }
.mode-row .mode-arrow { margin-inline-start:auto; }
.mode-row + .mode-row { border-top:1px solid rgb(155 117 165 / .18); }
.mode-signout { margin-top:auto; color:#a94269; }
.mode-signout :deep(.glass-icon) { color:inherit; }
.mode-detail { padding:12px; }
.mode-detail p, .mode-feedback, .mode-actions { font-size:.78rem; margin:5px 0; }
.mode-detail label { display:block; font-size:.8rem; margin-bottom:5px; }
.mode-detail input { width:100%; border:1px solid #ddc9de; border-radius:10px; padding:8px; background:rgb(255 255 255 / .76); color:inherit; font-size:16px; }
.mode-button, .mode-actions button { padding:7px 10px; min-height:36px; border-radius:10px; background:#f1e3f1; color:#6e4b7c; font-size:.78rem; }
.mode-button { margin-top:8px; }
.mode-list { list-style:none; padding:0; margin:0; display:grid; gap:8px; }
.mode-list small { display:block; margin-top:5px; }
.mode-list strong { font-size:.82rem; }
.mode-actions { display:flex; flex-wrap:wrap; gap:7px; align-items:center; }
.mode-invitation-result { margin-top:14px; }
.mode-error { color:#a3214b; }
</style>
