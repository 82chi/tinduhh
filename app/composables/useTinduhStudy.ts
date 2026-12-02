import { applyStudyCommand, CARD_WINDOW, type StudyAck, type StudyBootstrap, type StudyCommand, type StudyRequest } from '../utils/study-contract'
import { StudySession } from '../utils/study'
import type { VocabularyWord } from '../utils/vocabulary'

const outboxPrefix = 'tinduh.study.outbox.v1.'
const statusOf = (error: unknown) => (error as { statusCode?: number })?.statusCode

export function useTinduhStudy() {
  const study = shallowRef(new StudySession([], Date.now()))
  const cards = shallowRef(new Map<string, VocabularyWord>())
  const audioEnabled = ref(true)
  const sessionStatus = ref<'loading' | 'signed-out' | 'ready' | 'unavailable'>('loading')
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

  async function prefetch(force = false) {
    if (cardLoad) return cardLoad
    const missing = study.value.nextCardIds(CARD_WINDOW).filter(id => !cards.value.has(id))
    if (!missing.length || (!force && word.value && missing.length < 12)) return
    const epoch = cacheEpoch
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
      }).catch((error: unknown) => {
        if (statusOf(error) === 401) sessionStatus.value = 'signed-out'
        else if (!word.value) notice.value = 'カードを取得できません。接続を確認して再試行してください。'
      }).finally(() => { cardLoad = undefined })
    return cardLoad
  }

  async function refresh() {
    if (pulling) return
    pulling = true
    try {
      const data = await $fetch<StudyBootstrap>('/api/study', { timeout: 15_000, retry: 0 })
      revision = data.revision
      study.value = StudySession.restore(data.study)
      audioEnabled.value = data.audioEnabled
      cacheEpoch++
      if (cardLoad) await cardLoad
      cards.value = new Map()
      sessionStatus.value = 'ready'
      await prefetch(true)
    } catch (error) {
      if (statusOf(error) === 401) sessionStatus.value = 'signed-out'
      else if (sessionStatus.value !== 'ready') sessionStatus.value = 'unavailable'
      else notice.value = '接続できません。接続が戻り次第、同期します。'
    } finally {
      pulling = false
    }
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
  }

  function submit(command: StudyCommand): boolean {
    if (pulling || starting.value || restoreAfterFlush || sessionStatus.value !== 'ready') return false
    const item: StudyRequest = { id: crypto.randomUUID(), revision: revision + pending.length, at: Date.now(), command }
    try {
      storePending([...pending, item])
    } catch {
      notice.value = '端末に操作を保持できません。ブラウザのストレージ設定を確認してください。'
      return false
    }
    if (command.type === 'audio') audioEnabled.value = command.enabled
    else if (command.type !== 'start') {
      applyStudyCommand(study.value, item)
      triggerRef(study)
    }
    void prefetch()
    void flush()
    return true
  }

  async function checkForChanges() {
    if (document.hidden || sessionStatus.value !== 'ready' || pulling || flushing) return
    if (pending.length) { await flush(); return }
    const checkedRevision = revision
    try {
      const remote = await $fetch<{ revision: number }>('/api/study/revision', { timeout: 15_000, retry: 0 })
      if (sessionStatus.value !== 'ready' || pending.length || flushing || pulling || revision !== checkedRevision) return
      if (remote.revision !== checkedRevision) await refresh()
      else await prefetch()
    } catch (error) {
      if (statusOf(error) === 401) sessionStatus.value = 'signed-out'
    }
  }

  async function openSession() {
    sessionStatus.value = 'loading'
    await refresh()
    if (pending.length) {
      restoreAfterFlush = true
      await flush()
    } else restoreAfterFlush = false
  }

  async function signIn(email: string, password: string) {
    await $fetch('/api/auth/login', { method: 'POST', body: { email, password }, timeout: 20_000, retry: 0 })
    await openSession()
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

  return { study, word, audioEnabled, sessionStatus, notice, starting, submit, refresh, openSession, signIn, signOut, beforeImport, prefetch }
}
