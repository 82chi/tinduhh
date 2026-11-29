<script setup lang="ts">
import type { CSSProperties } from 'vue'
import type { CardPage, Decision } from './utils/study'
import type { VocabularyWord } from './utils/vocabulary'

const { study, word, audioEnabled, sessionStatus, notice, starting, submit,
  refresh, openSession, signIn, signOut, beforeImport, prefetch } = useTinduhStudy()
const leaving = shallowRef<{ word: VocabularyWord, page: CardPage, lastSeen: string } | null>(null)
const currentWord = computed(() => leaving.value?.word ?? word.value)
const currentPage = computed(() => leaving.value?.page ?? study.value.page)
const matchPercent = computed(() => study.value.percent)
const stampSlots = computed(() => {
  const first = Math.max(0, study.value.stamps.length - 4)
  return Array.from({ length: 5 }, (_, offset) => {
    const index = first + offset
    return { number: index + 1, stamp: study.value.stamps[index] }
  })
})

const timeFormat = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})
const dayFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const stampFormat = new Intl.DateTimeFormat('en-US', { month: 'numeric', day: 'numeric' })
const lastSeen = computed(() => study.value.previousSeenAt === null ? 'Never' : dayFormat.format(study.value.previousSeenAt))
const clock = ref('--:--:--')
const showImport = ref(false)
const audioSupported = ref(true)
let audioUnlocked = false
let utterance: SpeechSynthesisUtterance | null = null
let clockTimer: ReturnType<typeof setInterval> | undefined
let voteTimer: ReturnType<typeof setTimeout> | undefined
let resetFrame: number | undefined

const exit = ref<Decision | null>(null)
const resetMotion = ref(false)
const dragging = ref(false)
const offset = ref(0)
const busy = computed(() => exit.value !== null || starting.value)
let pointer: { id: number, x: number, y: number } | null = null

const swipe = computed(() => exit.value
  ? (exit.value === 'dope' ? 1 : -1)
  : Math.max(-1, Math.min(1, offset.value / 85)),
)
const motion = computed<CSSProperties>(() => {
  if (exit.value) {
    const direction = exit.value === 'dope' ? 1 : -1
    return { transform: `translateX(${direction * 430}px) rotate(${direction * 24}deg)`, opacity: 0 }
  }
  if (offset.value) {
    return { transform: `translateX(${offset.value}px) rotate(${offset.value * 0.065}deg)` }
  }
  return {}
})

function tick() {
  clock.value = timeFormat.format(Date.now())
}

onMounted(() => {
  audioSupported.value = 'speechSynthesis' in window && 'SpeechSynthesisUtterance' in window
  tick()
  clockTimer = setInterval(tick, 1000)
})

onUnmounted(() => {
  clearInterval(clockTimer)
  clearTimeout(voteTimer)
  if (resetFrame !== undefined) cancelAnimationFrame(resetFrame)
  stopSpeech()
})

function speechText() {
  const current = word.value
  if (!current) return ''
  if (study.value.page === 1) return current.word
  if (study.value.page === 4) return current.senses.map(sense => sense.example).join(' ')
  return ''
}

function stopSpeech() {
  utterance = null
  if (audioSupported.value && 'speechSynthesis' in window) window.speechSynthesis.cancel()
}

function speak(text: string) {
  if (!text || !audioSupported.value) return
  stopSpeech()
  try {
    const next = new SpeechSynthesisUtterance(text)
    next.lang = 'en-US'
    next.onend = () => {
      if (utterance === next) utterance = null
    }
    next.onerror = (event) => {
      if (utterance !== next) return
      utterance = null
      if (event.error === 'not-allowed') audioUnlocked = false
    }
    utterance = next
    window.speechSynthesis.speak(next)
  } catch {
    utterance = null
    audioUnlocked = false
  }
}

function speakAutomatically() {
  const text = speechText()
  if (audioEnabled.value && audioUnlocked && text) speak(text)
  else stopSpeech()
}

watch(word, (next, previous) => {
  if (next?.id !== previous?.id && !busy.value && !showImport.value) speakAutomatically()
})

function unlockAudio() {
  if (audioUnlocked || showImport.value || busy.value) return
  audioUnlocked = true
  speakAutomatically()
}

function toggleAudio() {
  audioUnlocked = true
  if (!submit({ type: 'audio', enabled: !audioEnabled.value })) return
  if (busy.value) stopSpeech()
  else speakAutomatically()
}

function replay() {
  if (busy.value) return
  audioUnlocked = true
  speak(speechText())
}

function haptic() {
  navigator.vibrate?.(8)
}

function choosePage(page: CardPage) {
  if (busy.value || !currentWord.value) return
  if (study.value.page === page) {
    unlockAudio()
    return
  }
  if (!submit({ type: 'page', turn: study.value.turn, page })) return
  haptic()
  audioUnlocked = true
  speakAutomatically()
}

function vote(decision: Decision) {
  const current = currentWord.value
  if (busy.value || !current || showImport.value) return
  const turn = study.value.turn
  audioUnlocked = true
  pointer = null
  dragging.value = false
  leaving.value = { word: current, page: study.value.page, lastSeen: lastSeen.value }
  exit.value = decision
  if (!submit({ type: 'vote', turn, decision })) {
    exit.value = null
    leaving.value = null
    offset.value = 0
    return
  }
  stopSpeech()
  haptic()
  const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250
  voteTimer = setTimeout(() => {
    resetMotion.value = true
    exit.value = null
    leaving.value = null
    offset.value = 0
    resetFrame = requestAnimationFrame(() => {
      resetMotion.value = false
    })
    speakAutomatically()
  }, duration)
}

function rewind() {
  if (busy.value || !study.value.canRewind || !submit({ type: 'rewind', turn: study.value.turn })) return
  haptic()
  audioUnlocked = true
  speakAutomatically()
}

function nextPrestige() {
  if (study.value.completedWordCount === null || !submit({ type: 'start', turn: study.value.turn })) return
  audioUnlocked = true
  speakAutomatically()
}

function pointerDown(event: PointerEvent) {
  if (!event.isPrimary || event.button !== 0 || busy.value || !currentWord.value) return
  if (!(event.currentTarget instanceof HTMLElement) || !(event.target instanceof Element)) return
  if (event.target.closest('button')) return
  pointer = { id: event.pointerId, x: event.clientX, y: event.clientY }
  event.currentTarget.setPointerCapture(event.pointerId)
  dragging.value = true
}

function pointerMove(event: PointerEvent) {
  if (pointer?.id !== event.pointerId) return
  const dx = event.clientX - pointer.x
  const dy = event.clientY - pointer.y
  offset.value = Math.abs(dx) > Math.abs(dy) ? dx : 0
}

function finishPointer(event: PointerEvent) {
  if (pointer?.id !== event.pointerId) return
  const dx = event.clientX - pointer.x
  const dy = event.clientY - pointer.y
  pointer = null
  dragging.value = false
  if (event.type === 'pointerup' && Math.abs(dx) > 80 && Math.abs(dx) > Math.abs(dy)) {
    vote(dx > 0 ? 'dope' : 'nope')
    return
  }
  offset.value = 0
  if (event.type !== 'pointerup' || Math.abs(dx) >= 10 || Math.abs(dy) >= 10) return
  if (!(event.currentTarget instanceof HTMLElement)) return
  const bounds = event.currentTarget.getBoundingClientRect()
  const next = study.value.page + (event.clientX > bounds.left + bounds.width / 2 ? 1 : -1)
  if (next >= 1 && next <= 4) choosePage(next as CardPage)
  else unlockAudio()
}

function openImport() {
  if (busy.value) return
  stopSpeech()
  showImport.value = true
  window.scrollTo(0, 0)
}

function returnToStudy() {
  showImport.value = false
  audioUnlocked = true
  window.scrollTo(0, 0)
  speakAutomatically()
}

async function leaveSession() {
  try {
    await signOut()
    stopSpeech()
    showImport.value = false
  } catch {
    notice.value = 'サインアウトできませんでした。接続を確認してください。'
  }
}
</script>

<template>
  <main class="tinduh-shell mx-auto" :class="{ 'import-mode': showImport }">
    <header class="tinduh-header">
      <div class="tinduh-logo" aria-label="Tinduh">tinduh.</div>
      <time class="tinduh-clock tabular-nums" :datetime="clock === '--:--:--' ? undefined : clock" aria-label="Current time">{{ clock }}</time>
      <button
        class="glass-button sound-button justify-self-end"
        type="button"
        aria-label="Automatic audio"
        :aria-pressed="audioEnabled"
        :disabled="!audioSupported || sessionStatus !== 'ready'"
        @click="toggleAudio"
      >
        <GlassIcon :name="audioEnabled ? 'sound' : 'mute'" />
      </button>
    </header>

    <OwnerSignIn v-if="sessionStatus === 'signed-out'" :login="signIn" />
    <section v-else-if="sessionStatus !== 'ready'" class="import-panel" aria-live="polite">
      <p v-if="sessionStatus === 'loading'" lang="ja">学習状態を取得しています…</p>
      <template v-else>
        <p lang="ja">接続またはサーバーの設定を確認してください。</p>
        <button class="primary-button" type="button" @click="openSession">Retry</button>
      </template>
    </section>
    <template v-else-if="showImport">
      <ImportPanel :before-import="beforeImport" :refresh-study="refresh" @back="returnToStudy" />
      <button class="owner-signout" type="button" @click="leaveSession">Sign out</button>
    </template>

    <section v-else aria-label="Study" @click="unlockAudio">
      <div class="prestige-heading">
        <strong>PRESTIGE {{ study.stamps.length }}</strong>
        <span>ROUND {{ study.round }}</span>
      </div>
      <div class="prestige-stamps" aria-label="Prestige stamps">
        <div
          v-for="{ number, stamp } in stampSlots"
          :key="number"
          class="prestige-stamp"
          :class="{ earned: stamp }"
        >
          <b>{{ number }}</b>
          <time v-if="stamp" :datetime="new Date(stamp.completedAt).toISOString()">{{ stampFormat.format(stamp.completedAt) }}</time>
          <span v-else aria-hidden="true">—</span>
        </div>
      </div>

      <div
        class="match-track"
        role="progressbar"
        aria-label="Word match progress"
        :aria-valuenow="Number(matchPercent.toFixed(1))"
      >
        <div class="match-fill" :style="{ width: `${matchPercent}%` }" />
      </div>
      <div class="match-caption">
        <span>{{ study.matchedCount.toLocaleString('en-US') }} / {{ study.total.toLocaleString('en-US') }} matched</span>
        <b class="tabular-nums">{{ matchPercent.toFixed(1) }}%</b>
      </div>

      <div class="card-deck">
        <div class="card-behind behind-second" aria-hidden="true" />
        <div class="card-behind" aria-hidden="true" />
        <StudyCard
          :word="currentWord"
          :page="currentPage"
          :last-seen="leaving?.lastSeen ?? lastSeen"
          :busy="busy"
          :prestige="study.stamps.length"
          :completed-word-count="study.completedWordCount"
          :loading-word="Boolean(study.currentId)"
          :swipe="swipe"
          :class="{ 'instant-motion': dragging || resetMotion, 'leaving-card': busy }"
          :style="motion"
          @page="choosePage"
          @replay="replay"
          @start="nextPrestige"
          @retry="prefetch(true)"
          @pointerdown="pointerDown"
          @pointermove="pointerMove"
          @pointerup="finishPointer"
          @pointercancel="finishPointer"
          @lostpointercapture="finishPointer"
        />
      </div>

      <div class="study-actions">
        <button class="study-action action-mode" type="button" :disabled="busy" @click="openImport">
          <span class="glass-button utility-button mode-button"><GlassIcon name="mode" /></span>
          <span>MODE</span>
        </button>
        <button class="study-action action-nope" type="button" :disabled="busy || !currentWord" @click="vote('nope')">
          <span class="glass-button vote-button nope-button"><GlassIcon name="nope" /></span>
          <span>NOPE</span>
        </button>
        <button class="study-action action-dope" type="button" :disabled="busy || !currentWord" @click="vote('dope')">
          <span class="glass-button vote-button dope-button"><GlassIcon name="dope" /></span>
          <span>DOPE</span>
        </button>
        <button class="study-action action-rewind" type="button" :disabled="busy || !study.canRewind" @click="rewind">
          <span class="glass-button utility-button rewind-button"><GlassIcon name="rewind" /></span>
          <span>REWIND</span>
        </button>
      </div>
    </section>
    <p v-if="notice" class="sync-notice" role="status" lang="ja">{{ notice }}</p>
  </main>
</template>
