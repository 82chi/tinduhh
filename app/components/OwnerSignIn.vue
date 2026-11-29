<script setup lang="ts">
const props = defineProps<{ login: (email: string, password: string) => Promise<void> }>()
const email = ref('')
const password = ref('')
const error = ref('')
const waiting = ref(false)

async function signIn() {
  if (waiting.value) return
  waiting.value = true
  error.value = ''
  try {
    await props.login(email.value, password.value)
  } catch (cause) {
    const code = (cause as { statusCode?: number }).statusCode
    error.value = code === 401 ? 'メールアドレスまたはパスワードが違います。'
      : code === 429 ? '時間を置いてから再試行してください。' : '接続または所有者の設定を確認してください。'
  } finally {
    waiting.value = false
    password.value = ''
  }
}
</script>

<template>
  <form class="import-panel owner-form" @submit.prevent="signIn">
    <h1>Sign in</h1>
    <label for="owner-email">Email</label>
    <input id="owner-email" v-model="email" type="email" autocomplete="username" required>
    <label for="owner-password">Password</label>
    <input id="owner-password" v-model="password" type="password" autocomplete="current-password" required>
    <p v-if="error" class="import-error" role="alert" lang="ja">{{ error }}</p>
    <button class="primary-button" :disabled="waiting">{{ waiting ? 'Signing in…' : 'Sign in' }}</button>
  </form>
</template>
