<script setup lang="ts">
import { importSample } from '../data/sample'
import type { ImportCounts } from '../utils/study-contract'

const props = defineProps<{ beforeImport: () => Promise<void>, refreshStudy: () => Promise<void>, headers?: Record<string, string>, backToMode: boolean }>()
const requests = new AbortController()
onBeforeUnmount(() => requests.abort())
const emit = defineEmits<{ back: [] }>()

const raw = ref('')
const preview = shallowRef<ImportCounts | null>(null)
const message = ref('')
const fileError = ref('')
const readingFile = ref(false)
const working = ref(false)
const retrying = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)
const lineCount = computed(() => raw.value.split(/\r\n|\n|\r/u).filter(line => line.trim()).length)
let fileRequest = 0

function setRaw(value: string) {
  fileRequest++
  raw.value = value
  preview.value = null
  message.value = ''
  fileError.value = ''
  readingFile.value = false
  retrying.value = false
}

function edit(event: Event) {
  if (event.target instanceof HTMLTextAreaElement) setRaw(event.target.value)
}

async function readFile(event: Event) {
  if (!(event.target instanceof HTMLInputElement)) return
  const file = event.target.files?.[0]
  event.target.value = ''
  if (!file) return
  const request = ++fileRequest
  preview.value = null
  message.value = ''
  fileError.value = ''
  readingFile.value = true
  try {
    const content = await file.text()
    if (request === fileRequest) setRaw(content)
  } catch {
    if (request === fileRequest) {
      fileError.value = 'ファイルを読み込めませんでした。'
      readingFile.value = false
    }
  }
}

async function keyFor(source: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
  return 'tinduh.import.' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function review() {
  if (working.value || readingFile.value) return
  const source = raw.value
  message.value = ''
  fileError.value = ''
  preview.value = null
  working.value = true
  try {
    retrying.value = Boolean(localStorage.getItem(await keyFor(source)))
    preview.value = await $fetch<ImportCounts>('/api/vocabulary/preview', {
      method: 'POST', body: { raw: source }, retry: 0, timeout: 45_000, headers: props.headers, signal: requests.signal,
    })
  } catch {
    fileError.value = 'プレビューを取得できません。接続と入力サイズを確認してください。'
  } finally {
    working.value = false
  }
}

async function apply() {
  const plan = preview.value
  if (working.value || !plan || (!retrying.value && (plan.errors.length || !(plan.added + plan.updated)))) return
  const source = raw.value
  working.value = true
  fileError.value = ''
  try {
    await props.beforeImport()
    if (requests.signal.aborted) return
    const storageKey = await keyFor(source)
    const id = localStorage.getItem(storageKey) ?? crypto.randomUUID()
    localStorage.setItem(storageKey, id)
    retrying.value = true
    const result = await $fetch<ImportCounts>('/api/vocabulary/import', {
      method: 'POST', body: { id, raw: source }, retry: 0, timeout: 90_000, headers: props.headers, signal: requests.signal,
    })
    localStorage.removeItem(storageKey)
    retrying.value = false
    if (result.errors.length || !(result.added + result.updated)) {
      preview.value = result
      return
    }
    setRaw('')
    const counts = []
    if (result.added) counts.push(`${result.added.toLocaleString('en-US')}単語を追加`)
    if (result.updated) counts.push(`${result.updated.toLocaleString('en-US')}単語を更新`)
    message.value = `${counts.join('、')}しました。`
    await props.refreshStudy()
  } catch (error) {
    fileError.value = error instanceof Error && error.message.startsWith('先に') ? error.message
      : '登録結果を確認できません。同じ内容で再送すると、完了済みの処理は重複しません。'
  } finally {
    working.value = false
  }
}
</script>

<template>
  <section aria-labelledby="import-heading" class="import-view">
    <div class="import-panel">
      <div class="import-panel-heading">
        <div class="import-eyebrow">BULK IMPORT</div>
        <button class="panel-back" type="button" :disabled="working" @click="emit('back')">
          <GlassIcon name="arrow-left" />
          <span>{{ backToMode ? 'Back to MODE' : 'Back to Swipe' }}</span>
        </button>
      </div>
      <h1 id="import-heading">New encounters.</h1>
      <p lang="ja">JSONLをまとめて追加。重複する単語は自動的にスキップします。</p>

      <div class="field-heading">
        <label for="import-jsonl">PASTE YOUR WORDS</label>
        <button class="sample-button" type="button" lang="ja" :disabled="working" @click="setRaw(importSample)">サンプル入力</button>
      </div>
      <textarea
        id="import-jsonl"
        :value="raw"
        placeholder="{&quot;word&quot;:&quot;…&quot;,&quot;pos&quot;:&quot;…&quot;,&quot;senses&quot;:[…]}"
        autocomplete="off"
        spellcheck="false"
        :readonly="working"
        @input="edit"
      />
      <div class="field-heading">
        <span lang="ja">JSONL · 一括登録</span>
        <span>{{ lineCount.toLocaleString('en-US') }} {{ lineCount === 1 ? 'line' : 'lines' }}</span>
      </div>
      <div class="import-tools">
        <button type="button" lang="ja" :disabled="working" @click="fileInput?.click()">ファイルを選択</button>
        <button type="button" lang="ja" :disabled="working" @click="setRaw('')">入力クリア</button>
      </div>
      <input ref="fileInput" type="file" accept=".jsonl,.ndjson,.txt" aria-label="Select JSONL file" hidden @change="readFile">
      <p v-if="fileError" class="import-error" role="alert" lang="ja">{{ fileError }}</p>
      <button class="primary-button" type="button" :disabled="working || readingFile || !raw.trim()" @click="review">
        {{ working ? 'Working…' : 'Preview Import' }}
      </button>

      <div v-if="preview" class="import-result">
        <div class="import-stats" :class="{ 'with-updates': preview.updated }" aria-live="polite">
          <div><b class="new-count">{{ preview.added.toLocaleString('en-US') }}</b>NEW</div>
          <div v-if="preview.updated"><b class="updated-count">{{ preview.updated.toLocaleString('en-US') }}</b>UPDATED</div>
          <div><b class="duplicate-count">{{ preview.duplicates.toLocaleString('en-US') }}</b>DUPLICATES</div>
          <div><b class="error-count">{{ preview.errors.length.toLocaleString('en-US') }}</b>ERRORS</div>
        </div>
        <ul v-if="preview.errors.length" class="import-errors" aria-label="Import errors">
          <li v-for="error in preview.errors" :key="error.line">Line {{ error.line }} · {{ error.message }}</li>
        </ul>
        <p v-else-if="!(preview.added + preview.updated) && !retrying" lang="ja">追加・更新の対象はありません。</p>
        <button
          class="primary-button"
          type="button"
          :disabled="working || (!retrying && (!(preview.added + preview.updated) || preview.errors.length > 0))"
          @click="apply"
        >
          <template v-if="retrying">Retry Import</template>
          <template v-else-if="preview.updated">
            Apply {{ (preview.added + preview.updated).toLocaleString('en-US') }} {{ preview.added + preview.updated === 1 ? 'change' : 'changes' }}
          </template>
          <template v-else>Add {{ preview.added.toLocaleString('en-US') }} {{ preview.added === 1 ? 'word' : 'words' }}</template>
        </button>
      </div>
      <p v-if="message" class="import-success" role="status" lang="ja">{{ message }}</p>
    </div>
  </section>
</template>
