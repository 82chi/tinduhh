import { applyStudyCommand, CARD_WINDOW, type StudyAck, type StudyCommand, type StudyRequest } from '../utils/study-contract'
import { StudySession } from '../utils/study'
import { createStudySyncDeadline, fetchStudySync, requireStudyAck, statusOf, StudySyncResponseError,
  studyRecoveryDelay, type LoadedStudy, type StudySyncDeadline } from '../utils/study-sync-client'
import type { StudySyncAccount } from '../utils/study-sync'
import { accountChangeKey, accountOutbox, heldOutboxCount, holdOutbox, legacyOutbox, migrateOwnerOutbox, readOutbox } from '../utils/study-outbox'
import type { VocabularyWord } from '../utils/vocabulary'

interface AccountScope {
  signal: AbortSignal
  headers?: Record<string, string>
  prefix: string
}
interface OpeningSession {
  deadline: StudySyncDeadline
  promise: Promise<void>
}

export function useTinduhStudy() {
  const account = shallowRef<StudySyncAccount>()
  const study = shallowRef(new StudySession([], Date.now()))
  const cards = shallowRef(new Map<string, VocabularyWord>())
  const audioEnabled = ref(true)
  const selectiveStudyEnabled = ref(true)
  const sessionStatus = ref<'loading' | 'signed-out' | 'ready' | 'unavailable'>('loading')
  const startupStage = ref<'authentication' | 'study' | 'card'>('authentication')
  const startupReference = ref('')
  const cardStatus = ref<'loading' | 'unavailable' | 'idle'>('idle')
  const notice = ref('')
  const starting = ref(false)
  const heldCount = ref(0)
  const word = computed(() => cards.value.get(study.value.currentId ?? ''))
  const accountHeaders = computed(() => account.value ? { 'X-Tinduh-Account': account.value.userId } : undefined)
  let revision = 0
  let catalogRevision: number | undefined
  let pending: StudyRequest[] = []
  let flushing = false
  let pulling = false
  let restoreAfterFlush = false
  let retry: ReturnType<typeof setTimeout> | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  let backoff = 1000
  let cacheEpoch = 0
  let localChanges = 0
  let cardLoad: Promise<void> | undefined
  let controller = new AbortController()
  let scope: AccountScope | undefined
  let checking: AccountScope | undefined
  let opening: OpeningSession | undefined
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined
  let recoverAt: number | undefined
  let recoveredAttempts = 0
  let recoverAfterReconnect = false
  let wasOffline = false

  function clearSession(status: typeof sessionStatus.value) {
    opening = undefined
    clearTimeout(recoveryTimer)
    recoverAt = undefined
    recoveredAttempts = 0
    recoverAfterReconnect = false
    startupReference.value = ''
    controller.abort()
    controller = new AbortController()
    scope = undefined
    account.value = undefined
    cacheEpoch++
    localChanges = 0
    cardLoad = undefined
    clearTimeout(retry)
    pending = []
    flushing = false
    pulling = false
    restoreAfterFlush = false
    backoff = 1000
    revision = 0
    catalogRevision = undefined
    heldCount.value = 0
    starting.value = false
    notice.value = ''
    cardStatus.value = 'idle'
    study.value = new StudySession([], Date.now())
    cards.value = new Map()
    audioEnabled.value = true
    selectiveStudyEnabled.value = true
    sessionStatus.value = status
  }

  function handleAccountError(error: unknown, active: AccountScope) {
    if (scope !== active || active.signal.aborted) return
    if (statusOf(error) === 401) clearSession('signed-out')
    else if (statusOf(error) === 403 && active.headers) void openSession(false, true)
  }

  function updatePending(next: StudyRequest[]) {
    pending = next
    starting.value = next.some(item => item.command.type === 'start')
  }

  async function prefetch(force = false): Promise<void> {
    const active = scope
    if (!active) return
    if (cardLoad) return word.value ? cardLoad : cardLoad.then(() => scope === active ? prefetch(true) : undefined)
    const missing = study.value.nextCardIds(CARD_WINDOW).filter(id => !cards.value.has(id))
    if (!missing.length || (!force && word.value && missing.length < 12)) return
    const epoch = cacheEpoch
    cardStatus.value = 'loading'
    const deadline = createStudySyncDeadline(active.signal)
    const current = deadline.run(() => $fetch<VocabularyWord[]>('/api/cards', {
      method: 'POST', body: { ids: missing }, retry: 0, headers: active.headers, signal: deadline.signal,
    })).then(rows => {
      if (scope !== active || epoch !== cacheEpoch) return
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
      if (scope !== active || epoch !== cacheEpoch) return
      handleAccountError(error, active)
      if (scope === active) cardStatus.value = word.value ? 'idle' : 'unavailable'
    }).finally(() => { if (cardLoad === current) cardLoad = undefined })
    cardLoad = current
    return current
  }

  async function restoreSnapshot(data: LoadedStudy, active: AccountScope, changed: number, startup?: StudySyncDeadline) {
    startup?.check()
    const restored = StudySession.restore(data.study)
    if ((data.currentId !== undefined && data.currentId !== (restored.currentId ?? null)) ||
      (data.firstCard && data.firstCard.id !== restored.currentId)) throw new StudySyncResponseError('Study sync card did not match')
    const sameCatalog = catalogRevision === data.catalogRevision
    const id = restored.currentId
    let first = data.firstCard ?? (id && sameCatalog ? cards.value.get(id) : undefined)
    if (id && !first) {
      if (sessionStatus.value === 'loading') startupStage.value = 'card'
      const deadline = startup ?? createStudySyncDeadline(active.signal)
      const getCard = () => $fetch<VocabularyWord[]>('/api/cards', {
        method: 'POST', body: { ids: [id] }, retry: 0, headers: active.headers, signal: deadline.signal,
      })
      const rows = await (startup ? getCard() : deadline.run(getCard))
      first = rows.find(row => row.id === id)
      if (!first) throw new StudySyncResponseError('Current study card is missing')
    }
    startup?.check()
    if (scope !== active || changed !== localChanges) return false
    if (!sameCatalog) {
      cacheEpoch++
      cardLoad = undefined
    }
    const next = sameCatalog ? new Map(cards.value) : new Map<string, VocabularyWord>()
    if (first) next.set(first.id, first)
    cards.value = next
    revision = data.revision
    catalogRevision = data.catalogRevision
    study.value = restored
    cardStatus.value = 'idle'
    audioEnabled.value = data.audioEnabled
    selectiveStudyEnabled.value = data.selectiveStudyEnabled !== false
    return true
  }

  async function refresh(startup?: StudySyncDeadline): Promise<boolean> {
    const active = scope
    if (!active || pulling) return false
    pulling = true
    const changed = localChanges
    try {
      const data = await fetchStudySync(active.headers, startup?.signal ?? active.signal)
      if (scope !== active) return false
      const restored = await restoreSnapshot(data, active, changed, startup)
      if (restored && sessionStatus.value === 'ready') {
        void prefetch(true)
      }
      return restored
    } catch (error) {
      if (scope !== active || startup?.signal.aborted) return false
      if (startup) throw error
      handleAccountError(error, active)
      if (scope === active && sessionStatus.value === 'ready') notice.value = '接続できません。接続が戻り次第、同期します。'
      return false
    } finally {
      if (scope === active) {
        pulling = false
        if (pending.length && sessionStatus.value === 'ready') void flush()
        else if (sessionStatus.value === 'ready' && !flushing) leaveDisabledCategory()
      }
    }
  }

  function scheduleRetry(active: AccountScope) {
    clearTimeout(retry)
    retry = setTimeout(() => { if (scope === active) void flush() }, backoff)
    backoff = Math.min(backoff * 2, 15_000)
  }

  async function sendPending(active: AccountScope, startup?: StudySyncDeadline) {
    while (scope === active && pending[0]) {
      startup?.check()
      const item = pending[0]
      const key = active.prefix + item.id
      if (localStorage.getItem(key) === null) {
        updatePending(pending.slice(1))
        restoreAfterFlush = true
        continue
      }
      try {
        const deadline = createStudySyncDeadline(startup?.signal ?? active.signal)
        const ack = await deadline.run(() => $fetch<StudyAck>('/api/study/commands', {
          method: 'POST', body: item, retry: 0, headers: active.headers, signal: deadline.signal,
        }))
        startup?.check()
        if (scope !== active) return
        requireStudyAck(ack, item.revision + 1)
        revision = Math.max(revision, ack.appliedRevision)
        restoreAfterFlush ||= item.command.type === 'start' || ack.revision !== ack.appliedRevision
        localStorage.removeItem(key)
        updatePending(pending.slice(1))
        backoff = 1000
        notice.value = ''
      } catch (error) {
        if (scope !== active || startup?.signal.aborted) return
        const status = statusOf(error)
        if (status === 401 || status === 403) {
          if (startup) throw error
          handleAccountError(error, active)
        }
        else if (status === 409 || status === 400 || status === 422) {
          holdOutbox(localStorage, active.prefix, pending)
          heldCount.value = heldOutboxCount(localStorage, active.prefix)
          updatePending([])
          restoreAfterFlush = true
          notice.value = '同期できなかった操作は、このアカウントの端末内に保留しました。'
        } else {
          if (startup) throw error
          notice.value = '接続待ちです。操作をこの端末に保持して再送します。'
          scheduleRetry(active)
        }
        break
      }
    }
  }

  async function flush(startup?: StudySyncDeadline): Promise<boolean> {
    const active = scope
    if (!active || flushing || pulling || (!startup && sessionStatus.value !== 'ready')) return false
    flushing = true
    clearTimeout(retry)
    try {
      if (pending.length) {
        if (navigator.locks) {
          const options = startup ? { signal: startup.signal } : { ifAvailable: true }
          await navigator.locks.request(active.prefix, options, async lock => {
            if (scope !== active) return
            if (lock) await sendPending(active, startup)
            else scheduleRetry(active)
          })
        } else await sendPending(active, startup)
      }
      startup?.check()
      if (scope === active && !pending.length && restoreAfterFlush) {
        if (!await refresh(startup)) {
          if (scope === active && !startup) scheduleRetry(active)
          return false
        }
        restoreAfterFlush = false
      }
    } catch (error) {
      if (startup) throw error
      if (scope === active) {
        notice.value = '端末内の操作を処理できません。操作の保存領域を確認してください。'
        scheduleRetry(active)
      }
      return false
    } finally {
      if (scope === active) flushing = false
    }
    if (scope === active && sessionStatus.value === 'ready' && !pending.length) leaveDisabledCategory()
    return scope === active && !pending.length
  }

  function submit(command: StudyCommand): boolean {
    const active = scope
    if (!active || starting.value || restoreAfterFlush || sessionStatus.value !== 'ready') return false
    if (!selectiveStudyEnabled.value && ((command.type === 'mode' && command.category !== null) ||
      (command.type === 'vote' && study.value.category !== null))) return false
    const item: StudyRequest = { id: crypto.randomUUID(), revision: revision + pending.length, at: Date.now(), command, version: 2 }
    const key = active.prefix + item.id
    try {
      localStorage.setItem(key, JSON.stringify(item))
      updatePending([...pending, item])
    } catch {
      notice.value = '端末に操作を保持できません。ブラウザのストレージ設定を確認してください。'
      return false
    }
    if (command.type === 'audio') audioEnabled.value = command.enabled
    else if (command.type !== 'start') {
      try {
        if (!applyStudyCommand(study.value, item)) {
          localStorage.removeItem(key)
          updatePending(pending.slice(0, -1))
          return false
        }
      } catch {
        localStorage.removeItem(key)
        updatePending(pending.slice(0, -1))
        notice.value = '学習状態を復元できません。再読み込みしてください。'
        return false
      }
      triggerRef(study)
    }
    localChanges++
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
    const active = scope
    if (!active || checking === active || document.hidden || sessionStatus.value !== 'ready' || pulling || flushing) return
    if (pending.length || restoreAfterFlush) { await flush(); return }
    const checkedRevision = revision
    checking = active
    try {
      const deadline = createStudySyncDeadline(active.signal)
      const remote = await deadline.run(() => $fetch<{ revision: number, catalogRevision?: number, selectiveStudyEnabled?: boolean }>('/api/study/revision', {
        headers: active.headers, signal: deadline.signal, retry: 0,
      }))
      if (scope !== active || pending.length || flushing || pulling || revision !== checkedRevision) return
      if (remote.revision !== checkedRevision || remote.catalogRevision !== catalogRevision) await refresh()
      else {
        if (remote.selectiveStudyEnabled !== undefined) selectiveStudyEnabled.value = remote.selectiveStudyEnabled
        leaveDisabledCategory()
        await prefetch()
      }
    } catch (error) { handleAccountError(error, active) }
    finally { if (checking === active) checking = undefined }
  }

  function scheduleRecovery() {
    clearTimeout(recoveryTimer)
    if (opening || recoverAt === undefined || document.hidden || navigator.onLine === false) return
    recoveryTimer = setTimeout(() => {
      if (opening || recoverAt === undefined || document.hidden || navigator.onLine === false) return
      if (Date.now() < recoverAt) { scheduleRecovery(); return }
      void openSession(false, false, recoveredAttempts + 1)
    }, Math.max(0, recoverAt - Date.now()))
  }

  function openSession(authenticated = false, replace = false, attempts = 0): Promise<void> {
    if (opening && !replace) return opening.promise
    clearSession('loading')
    recoveredAttempts = attempts
    startupStage.value = authenticated ? 'study' : 'authentication'
    const syncId = globalThis.crypto?.randomUUID?.()
    const deadline = createStudySyncDeadline(controller.signal)
    const attempt: OpeningSession = {
      deadline,
      promise: deadline.run(() => restoreSession(deadline, syncId)),
    }
    opening = attempt
    attempt.promise = attempt.promise.catch(error => {
      if (opening !== attempt) return
      const signedOut = statusOf(error) === 401
      clearSession(signedOut ? 'signed-out' : 'unavailable')
      if (signedOut) return
      startupReference.value = syncId ?? ''
      recoveredAttempts = attempts
      const wait = studyRecoveryDelay(error, attempts)
      if (wait !== undefined) recoverAt = Date.now() + wait
      recoverAfterReconnect = wait !== undefined || (attempts >= 2 && studyRecoveryDelay(error, 0) !== undefined)
      scheduleRecovery()
    }).finally(() => { if (opening === attempt) opening = undefined })
    return attempt.promise
  }

  async function restoreSession(deadline: StudySyncDeadline, syncId?: string) {
    const { signal } = deadline
    let data = await fetchStudySync(undefined, signal, true, syncId)
    let identity = data.account ?? undefined
    // Older servers need a separate session lookup before using account storage.
    if (data.account === undefined) {
      try {
        deadline.check()
        identity = await $fetch<StudySyncAccount>('/api/auth/session', { signal, retry: 0 })
        data = await fetchStudySync({ 'X-Tinduh-Account': identity.userId }, signal, false, syncId)
      } catch (error) {
        if (statusOf(error) !== 404) throw error
      }
    }
    deadline.check()
    startupStage.value = 'study'
    account.value = identity
    const active: AccountScope = { signal: controller.signal, headers: accountHeaders.value,
      prefix: identity ? accountOutbox(identity.userId) : legacyOutbox }
    scope = active
    try {
      if (identity?.legacyOwner && identity.role === 'owner' && Object.keys(localStorage).some(key => key.startsWith(legacyOutbox))) {
        const migrate = () => {
          deadline.check()
          if (scope === active) migrateOwnerOutbox(localStorage, identity.userId)
        }
        if (navigator.locks) await navigator.locks.request(active.prefix, { signal }, migrate)
        else migrate()
      }
      deadline.check()
      if (scope !== active) return
      heldCount.value = heldOutboxCount(localStorage, active.prefix)
      updatePending(readOutbox(localStorage, active.prefix))
    } catch {
      deadline.check()
      notice.value = '端末上の同期データを読み込めませんでした。'
    }
    if (!await restoreSnapshot(data, active, localChanges, deadline)) {
      if (scope === active) throw new StudySyncResponseError('Study state changed during startup')
      return
    }
    if (scope === active && pending.length) {
      restoreAfterFlush = true
      const saved = await flush(deadline)
      deadline.check()
      if (!saved) {
        if (scope === active) throw new StudySyncResponseError('Pending operations could not be reconciled')
        return
      }
    }
    deadline.check()
    if (scope !== active) return
    sessionStatus.value = 'ready'
    performance.mark('tinduh-study-ready')
    leaveDisabledCategory()
    requestAnimationFrame(() => {
      if (scope === active) void prefetch(true)
    })
  }

  function announceAccountChange() {
    try { localStorage.setItem(accountChangeKey, crypto.randomUUID()) } catch { /* remote identity headers still guard writes */ }
  }

  async function signIn(email: string, password: string) {
    await $fetch('/api/auth/login', { method: 'POST', body: { email, password }, timeout: 20_000, retry: 0 })
    announceAccountChange()
    await openSession(true, true)
  }

  async function signOut() {
    const headers = accountHeaders.value
    clearSession('loading')
    try {
      await $fetch('/api/auth/logout', { method: 'POST', headers, timeout: 15_000, retry: 0 })
      announceAccountChange()
      clearSession('signed-out')
    } catch (error) {
      await openSession()
      throw error
    }
  }

  async function beforeImport() {
    await flush()
    if (pending.length || flushing || restoreAfterFlush) throw new Error('先に学習操作の同期を完了してください。')
  }

  function handleStorage(event: StorageEvent) {
    if (event.key === accountChangeKey) void openSession(false, true)
  }

  function resumeSession() {
    if (navigator.onLine === false) {
      wasOffline = true
      clearTimeout(recoveryTimer)
      return
    }
    if (document.hidden) { clearTimeout(recoveryTimer); return }
    const reconnected = wasOffline
    wasOffline = false
    if (opening) {
      opening.deadline.expireIfOverdue()
      return
    }
    if (sessionStatus.value === 'unavailable') {
      if (reconnected && recoverAfterReconnect && recoverAt === undefined) {
        recoveredAttempts = 0
        recoverAt = Date.now()
      }
      scheduleRecovery()
    }
    else void checkForChanges()
  }

  onMounted(() => {
    void openSession()
    poll = setInterval(() => { void checkForChanges() }, 15_000)
    window.addEventListener('online', resumeSession)
    window.addEventListener('offline', resumeSession)
    window.addEventListener('focus', resumeSession)
    window.addEventListener('storage', handleStorage)
    document.addEventListener('visibilitychange', resumeSession)
    window.addEventListener('pageshow', resumeSession)
  })

  onUnmounted(() => {
    opening = undefined
    controller.abort()
    clearInterval(poll)
    clearTimeout(retry)
    clearTimeout(recoveryTimer)
    window.removeEventListener('online', resumeSession)
    window.removeEventListener('offline', resumeSession)
    window.removeEventListener('focus', resumeSession)
    window.removeEventListener('storage', handleStorage)
    document.removeEventListener('visibilitychange', resumeSession)
    window.removeEventListener('pageshow', resumeSession)
  })

  return { account, accountHeaders, heldCount, study, word, audioEnabled, selectiveStudyEnabled, sessionStatus, startupStage, startupReference,
    cardStatus, notice, starting, submit, refresh, openSession, signIn, signOut, beforeImport, prefetch }
}
