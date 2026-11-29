<script setup lang="ts">
import { importSample } from '../data/sample'
import { previewJsonl, type ImportPreview } from '../utils/jsonl'
import type { VocabularyChange, VocabularyLookup } from '../utils/vocabulary'

const props = defineProps<{ vocabulary: VocabularyLookup }>()
const emit = defineEmits<{ apply: [changes: VocabularyChange[]], back: [] }>()

const raw = ref('')
const preview = shallowRef<ImportPreview | null>(null)
const message = ref('')
const fileError = ref('')
const readingFile = ref(false)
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

function review() {
  message.value = ''
  preview.value = previewJsonl(raw.value, props.vocabulary)
}

function apply() {
  const result = previewJsonl(raw.value, props.vocabulary)
  if (!result.changes.length || result.errors.length) {
    preview.value = result
    return
  }
  emit('apply', result.changes)
  setRaw('')
  const counts = []
  if (result.added) counts.push(`${result.added.toLocaleString('en-US')}単語を追加`)
  if (result.updated) counts.push(`${result.updated.toLocaleString('en-US')}単語を更新`)
  message.value = `${counts.join('、')}しました。`
}
</script>

<template>
  <section aria-labelledby="import-heading" class="import-view">
    <div class="import-panel">
      <div class="import-eyebrow">BULK IMPORT</div>
      <h1 id="import-heading">New encounters.</h1>
      <p lang="ja">JSONLをまとめて追加。重複する単語は自動的にスキップします。</p>

      <div class="field-heading">
        <label for="import-jsonl">PASTE YOUR WORDS</label>
        <button class="sample-button" type="button" lang="ja" @click="setRaw(importSample)">サンプル投入</button>
      </div>
      <textarea
        id="import-jsonl"
        :value="raw"
        placeholder="{&quot;word&quot;:&quot;…&quot;,&quot;pos&quot;:&quot;…&quot;,&quot;senses&quot;:[…]}"
        autocomplete="off"
        spellcheck="false"
        @input="edit"
      />
      <div class="field-heading">
        <span lang="ja">JSONL · 一括登録</span>
        <span>{{ lineCount.toLocaleString('en-US') }} {{ lineCount === 1 ? 'line' : 'lines' }}</span>
      </div>
      <div class="import-tools">
        <button type="button" lang="ja" @click="fileInput?.click()">ファイルを選択</button>
        <button type="button" lang="ja" @click="setRaw('')">入力クリア</button>
      </div>
      <input ref="fileInput" type="file" accept=".jsonl,.ndjson,.txt" aria-label="Select JSONL file" hidden @change="readFile">
      <p v-if="fileError" class="import-error" role="alert" lang="ja">{{ fileError }}</p>
      <button class="primary-button" type="button" :disabled="readingFile || !raw.trim()" @click="review">
        Preview Import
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
        <p v-else-if="!preview.changes.length" lang="ja">追加・更新の対象はありません。</p>
        <button
          class="primary-button"
          type="button"
          :disabled="!preview.changes.length || preview.errors.length > 0"
          @click="apply"
        >
          <template v-if="preview.updated">
            Apply {{ preview.changes.length.toLocaleString('en-US') }} {{ preview.changes.length === 1 ? 'change' : 'changes' }}
          </template>
          <template v-else>Add {{ preview.added.toLocaleString('en-US') }} {{ preview.added === 1 ? 'word' : 'words' }}</template>
        </button>
      </div>
      <p v-if="message" class="import-success" role="status" lang="ja">{{ message }}</p>
    </div>
    <button class="back-to-study" type="button" @click="emit('back')">
      <span class="glass-button utility-button mode-button"><GlassIcon name="mode" /></span>
      <span>Back to Swipe</span>
    </button>
  </section>
</template>
