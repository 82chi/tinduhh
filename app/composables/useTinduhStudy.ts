import { applyStudyCommand, CARD_WINDOW, type StudyAck, type StudyCommand, type StudyRequest } from '../utils/study-contract'
import { StudySession } from '../utils/study'
import { fetchStudySync } from '../utils/study-sync-client'
import type { VocabularyWord } from '../utils/vocabulary'

const outboxPrefix = 'tinduh.study.outbox.v1.'
const statusOf = (error: unknown) => (error as { statusCode?: number })?.statusCode

export function useTinduhStudy() {
  const study = shallowRef(new StudySession([], Date.now()))
  const cards = shallowRef(new Map<string, VocabularyWord>())
  const audioEnabled = ref(true)
  const selectiveStudyEnabled = ref(true)
  const sessionStatus = ref<'loading' | 'signed-out' | 'ready' | 'unavailable'>('loading')
  const startupStage = ref<'authentication' | 'study' | 'card'>('authentication')
  const cardStatus = ref<'loading' | 'unavailable' | 'idle'>('idle')
  const notice = ref('')
  const starting = ref(false)
  const word = computed(() => cards.value.get(study.value.currentId ?? ''))
  let revision = 0
  let pending: StudyRequest[] = []
  let flushing = false
  let pulling = false
  let restoreAfterFlush = false
  let retry: ReturnType<typeof setTimeout> | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  let backoff = 1000
  let cacheEpoch = 0
  let cardLoad: Promise<void> | undefined

  function storePending(next: StudyRequest[]) {
    const previousIds = new Set(pending.map(item => item.id))
    const nextIds = new Set(next.map(item => item.id))
    for (const item of next) {
      if (!previousIds.has(item.id)) localStorage.setItem(outboxPrefix + item.id, JSON.stringify(item))
    }
    for (const item of pending) {
      if (!nextIds.has(item.id)) localStorage.removeItem(outboxPrefix + item.id)
    }
    pending = next
    starting.value = pending.some(item => item.command.type === 'start')
  }

  async function prefetch(force = false): Promise<void> {
    if (cardLoad) return word.value ? cardLoad : cardLoad.then(() => prefetch(true))
    const missing = study.value.nextCardIds(CARD_WINDOW).filter(id => !cards.value.has(id))
    if (!missing.length || (!force && word.value && missing.length < 12)) return
    const epoch = cacheEpoch
    cardStatus.value = 'loading'
    cardLoad = $fetch<VocabularyWord[]>('/api/cards', { method: 'POST', body: { ids: missing }, timeout: 15_000, retry: 0 })
      .then((rows) => {
        if (epoch !== cacheEpoch) return
        for (const row of rows) {
          cards.value.delete(row.id)
          cards.value.set(row.id, row)
        }
        const keep = new Set(study.value.nextCardIds(CARD_WINDOW))
        for (const id of cards.value.keys()) {
          if (cards.value.size <= 96) break
          if (!keep.has(id)) cards.value.delete(id)
        }
        triggerRef(cards)
        cardStatus.value = study.value.currentId && !word.value ? 'unavailable' : 'idle'
      }).catch((error: unknown) => {
        if (epoch !== cacheEpoch) return
        if (statusOf(error) === 401) sessionStatus.value = 'signed-out'
        cardStatus.value = word.value ? 'idle' : 'unavailable'
      }).finally(() => { cardLoad = undefined })
    return cardLoad
  }

  async function refresh() {
    if (pulling) return
    pulling = true
    const opening = sessionStatus.value === 'loading'
    try {
      const data = await fetchStudySync()
      const restored = StudySession.restore(data.study)
      if ((data.currentId !== undefined && data.currentId !== (restored.currentId ?? null)) ||
        (data.firstCard && data.firstCard.id !== restored.currentId)) {
        throw new Error('Study sync card did not match')
      }
      cacheEpoch++
      if (cardLoad) await cardLoad
      cards.value = new Map(data.firstCard ? [[data.firstCard.id, data.firstCard]] : [])
      revision = data.revision
      study.value = restored
      audioEnabled.value = data.audioEnabled
      selectiveStudyEnabled.value = data.selectiveStudyEnabled !== false
      if (!data.firstCard && restored.currentId) {
        if (opening) startupStage.value = 'card'
        await prefetch(true)
      }
      if (sessionStatus.value !== 'signed-out') sessionStatus.value = 'ready'
      if (data.firstCard || !restored.currentId) void prefetch()
    } catch (error) {
      if (statusOf(error) === 401) sessionStatus.value = 'signed-out'
      else if (sessionStatus.value !== 'ready') sessionStatus.value = 'unavailable'
      else notice.value = '接続できません。接続が戻り次第、同期します。'
    } finally {
      pulling = false
    }
    if (!flushing && !pending.length) leaveDisabledCategory()
  }

  function scheduleRetry() {
    clearTimeout(retry)
    retry = setTimeout(() => { void flush() }, backoff)
    backoff = Math.min(backoff * 2, 15_000)
  }

  async function flush() {
    if (flushing || pulling || sessionStatus.value !== 'ready') return
    flushing = true
    clearTimeout(retry)
    try {
      while (pending.length && pending[0]) {
        const item = pending[0]
        try {
          const ack = await $fetch<StudyAck>('/api/study/commands', { method: 'POST', body: item, retry: 0, timeout: 15_000 })
          revision = Math.max(revision, ack.appliedRevision)
          restoreAfterFlush ||= item.command.type === 'start' || ack.revision !== ack.appliedRevision
          storePending(pending.slice(1))
          backoff = 1000
          notice.value = ''
        } catch (error) {
          const status = statusOf(error)
          if (status === 401) {
            sessionStatus.value = 'signed-out'
            restoreAfterFlush = true
          } else if (status === 409 || status === 400 || status === 422) {
            storePending([])
            restoreAfterFlush = true
            notice.value = status === 409
              ? '別の端末で学習状態が変わったため、最新の状態に戻しました。保存されていない操作は再選択してください。'
              : '保存できない操作がありました。端末時刻を確認して再選択してください。'
          } else {
            notice.value = '接続待ちです。操作をこの端末に保持して再送します。'
            scheduleRetry()
          }
          break
        }
      }
      if (!pending.length && restoreAfterFlush) {
        restoreAfterFlush = false
        await refresh()
      }
    } finally {
      flushing = false
    }
    if (!pending.length) leaveDisabledCategory()
  }

  function submit(command: StudyCommand): boolean {
    if (pulling || starting.value || restoreAfterFlush || sessionStatus.value !== 'ready') return false
    if (!selectiveStudyEnabled.value && ((command.type === 'mode' && command.category !== null) ||
      (command.type === 'vote' && study.value.category !== null))) return false
    const item: StudyRequest = { id: crypto.randomUUID(), revision: revision + pending.length, at: Date.now(), command, version: 2 }
    try {
      storePending([...pending, item])
    } catch {
      notice.value = '端末に操作を保持できません。ブラウザのストレージ設定を確認してください。'
      return false
    }
    if (command.type === 'audio') audioEnabled.value = command.enabled
    else if (command.type !== 'start') {
      try {
        if (!applyStudyCommand(study.value, item)) {
          storePending(pending.slice(0, -1))
          return false
        }
      } catch {
        storePending(pending.slice(0, -1))
        notice.value = '学習状態を復元できません。再読み込みしてください。'
        return false
      }
      triggerRef(study)
    }
    void prefetch()
    void flush()
    return true
  }

  function leaveDisabledCategory() {
    if (!selectiveStudyEnabled.value && study.value.category !== null) {
      submit({ type: 'mode', turn: study.value.turn, category: null })
    }
  }

  async function checkForChanges() {
    if (document.hidden || sessionStatus.value !== 'ready' || pulling || flushing) return
    if (pending.length) { await flush(); return }
    const checkedRevision = revision
    try {
      const remote = await $fetch<{ revision: number, selectiveStudyEnabled?: boolean }>('/api/study/revision', { timeout: 15_000, retry: 0 })
      if (sessionStatus.value !== 'ready' || pending.length || flushing || pulling || revision !== checkedRevision) return
      if (remote.revision !== checkedRevision) await refresh()
      else {
        if (remote.selectiveStudyEnabled !== undefined) selectiveStudyEnabled.value = remote.selectiveStudyEnabled
        leaveDisabledCategory()
        await prefetch()
      }
    } catch (error) {
      if (statusOf(error) === 401) sessionStatus.value = 'signed-out'
    }
  }

  async function openSession(authenticated = false) {
    sessionStatus.value = 'loading'
    startupStage.value = authenticated ? 'study' : 'authentication'
    cardStatus.value = 'idle'
    await refresh()
    if (pending.length) {
      restoreAfterFlush = true
      await flush()
    } else restoreAfterFlush = false
    if (!pending.length) leaveDisabledCategory()
  }

  async function signIn(email: string, password: string) {
    await $fetch('/api/auth/login', { method: 'POST', body: { email, password }, timeout: 20_000, retry: 0 })
    await openSession(true)
  }

  async function signOut() {
    await $fetch('/api/auth/logout', { method: 'POST', timeout: 15_000, retry: 0 })
    cacheEpoch++
    sessionStatus.value = 'signed-out'
    restoreAfterFlush = true
    cards.value = new Map()
    study.value = new StudySession([], Date.now())
    notice.value = ''
  }

  async function beforeImport() {
    await flush()
    if (pending.length || flushing) throw new Error('先に学習操作の同期を完了してください。')
  }

  onMounted(() => {
    try {
      const stored = Object.keys(localStorage).filter(key => key.startsWith(outboxPrefix))
      pending = stored.map(key => JSON.parse(localStorage.getItem(key) ?? 'null') as StudyRequest | null)
        .filter((item): item is StudyRequest => item !== null && typeof item.id === 'string' && Number.isSafeInteger(item.revision))
        .sort((a, b) => a.revision - b.revision || a.at - b.at)
    } catch {
      notice.value = '端末上の同期データを読み込めませんでした。'
    }
    void openSession()
    poll = setInterval(() => { void checkForChanges() }, 15_000)
    window.addEventListener('online', checkForChanges)
    document.addEventListener('visibilitychange', checkForChanges)
  })
  onUnmounted(() => {
    clearInterval(poll)
    clearTimeout(retry)
    window.removeEventListener('online', checkForChanges)
    document.removeEventListener('visibilitychange', checkForChanges)
  })

  return { study, word, audioEnabled, selectiveStudyEnabled, sessionStatus, startupStage, cardStatus, notice, starting, submit, refresh,
    openSession, signIn, signOut, beforeImport, prefetch }
}
