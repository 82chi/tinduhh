import { applyStudyCommand, CARD_WINDOW, type StudyAck, type StudyCommand, type StudyRequest } from '../utils/study-contract'
import { StudySession } from '../utils/study'
import { createStudySyncDeadline, fetchStudySync, requireStudyAck, statusOf, StudySyncResponseError,
  studyRecoveryDelay, type LoadedStudy, type StudySyncDeadline } from '../utils/study-sync-client'
import type { StudySyncAccount } from '../utils/study-sync'
import { accountChangeKey, accountOutbox, confirmOperation, heldOutboxCount, holdOutbox, legacyOutbox, migrateOwnerOutbox,
  readConfirmed, readOutbox, trimConfirmed } from '../utils/study-outbox'
import { cookieBinding, offlineCookie, offlineLeaseKey, readLease, restoreOfflineStudy, saveLease, signedOutCookie, signedOutKey,
  type OfflineCatalog } from '../utils/offline-study'
import { openOfflineStore, type OfflineStore } from '../utils/offline-store'
import { downloadCatalog } from '../utils/offline-catalog'
import { recordOfflineMetric } from '../utils/offline-metrics'
import type { VocabularyWord } from '../utils/vocabulary'

interface AccountScope {
  signal: AbortSignal
  headers?: Record<string, string>
  prefix: string
  userId?: string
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
  const pendingCount = ref(0)
  const connected = ref(true)
  const verified = ref(false)
  const failed = ref(false)
  const saving = ref(false)
  const downloading = ref(false)
  const syncStatus = computed(() => !connected.value ? 'Offline' : failed.value || heldCount.value ? 'Sync failed' :
    pendingCount.value ? 'Sync pending' : !verified.value || saving.value || downloading.value ? 'Syncing...' : 'Synced')
  const word = computed(() => cards.value.get(study.value.currentId ?? ''))
  const accountHeaders = computed(() => account.value ? { 'X-Tinduh-Account': account.value.userId } : undefined)
  let revision = 0
  let projectedRevision = 0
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
  let localStore: OfflineStore | undefined
  let localCatalog: OfflineCatalog | undefined
  let catalogDownload: Promise<void> | undefined
  let latestCheckpoint: LoadedStudy | undefined
  let checkpointWrite: Promise<void> | undefined
  let shellRequested = false
  let restoringLocally = false
  let lastSync = 0
  let signedOutRequest: Promise<unknown> | undefined

  function forgetLease() {
    try {
      localStorage.removeItem(offlineLeaseKey)
      document.cookie = offlineCookie + '=; Path=/; Max-Age=0; SameSite=Strict'
    } catch { /* browser storage unavailable */ }
  }

  function hasLease(active: AccountScope) {
    try { return Boolean(active.userId && readLease(localStorage, cookieBinding(document.cookie))?.userId === active.userId) }
    catch { return false }
  }

  function locallySignedOut() {
    if (document.cookie.split(';').some(cookie => cookie.trim() === signedOutCookie + '=1')) return true
    try { return localStorage.getItem(signedOutKey) === '1' } catch { return false }
  }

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
    pendingCount.value = 0
    flushing = false
    pulling = false
    restoreAfterFlush = false
    backoff = 1000
    revision = 0
    projectedRevision = 0
    catalogRevision = undefined
    heldCount.value = 0
    starting.value = false
    notice.value = ''
    cardStatus.value = 'idle'
    study.value = new StudySession([], Date.now())
    cards.value = new Map()
    audioEnabled.value = true
    selectiveStudyEnabled.value = true
    localStore?.close()
    localStore = undefined
    localCatalog = undefined
    catalogDownload = undefined
    latestCheckpoint = undefined
    checkpointWrite = undefined
    restoringLocally = false
    verified.value = false
    failed.value = false
    saving.value = false
    downloading.value = false
    lastSync = 0
    sessionStatus.value = status
  }

  function handleAccountError(error: unknown, active: AccountScope) {
    if (scope !== active || active.signal.aborted) return
    if (statusOf(error) === 401 || statusOf(error) === 403) {
      forgetLease()
      if (statusOf(error) === 401) clearSession('signed-out')
      else if (active.headers) void openSession(false, true)
    } else failed.value = true
  }

  function updatePending(next: StudyRequest[]) {
    pending = next
    pendingCount.value = next.length
    starting.value = !canStartLocally() && next.some(item => item.command.type === 'start')
  }

  function canStartLocally() {
    return localCatalog !== undefined && localCatalog.generation === catalogRevision
  }

  async function storeFor(active: AccountScope) {
    if (localStore) return localStore
    if (!active.userId) return
    const store = await openOfflineStore(active.userId)
    if (scope !== active || localStore) {
      store.close()
      return scope === active ? localStore : undefined
    }
    localStore = store
    return store
  }

  function enableShell() {
    if (!shellRequested && 'serviceWorker' in navigator) {
      shellRequested = true
      void navigator.serviceWorker.register('/tinduh-sw.js', { updateViaCache: 'none' })
        .then(() => navigator.serviceWorker.ready).then(registration => registration.active?.postMessage('prepare-shell'))
        .catch(() => { shellRequested = false })
    }
  }

  function prepareDevice(active: AccountScope) {
    const identity = account.value
    if (scope !== active || !identity?.offlineBinding || cookieBinding(document.cookie) !== identity.offlineBinding) return
    if (latestCheckpoint && !checkpointWrite) {
      const data = latestCheckpoint
      const write = cacheCheckpoint(data, active).then(saved => {
        if (!saved || latestCheckpoint !== data || scope !== active || account.value?.offlineBinding !== identity.offlineBinding) return
        latestCheckpoint = undefined
        try { saveLease(localStorage, identity.userId, identity.role, identity.offlineBinding, cookieBinding(document.cookie)) }
        catch { /* a full storage area cannot activate offline startup */ }
        if (hasLease(active)) {
          enableShell()
          prepareCatalog(active)
          cacheCardWindow(active)
        }
      }).finally(() => {
        if (checkpointWrite === write) {
          checkpointWrite = undefined
          if (latestCheckpoint && latestCheckpoint !== data) prepareDevice(active)
        }
      })
      checkpointWrite = write
    } else if (hasLease(active)) {
      enableShell()
      prepareCatalog(active)
    }
  }

  function cacheCardWindow(active: AccountScope) {
    if (scope !== active || !localStore || !hasLease(active) || catalogRevision === undefined) return
    const window = study.value.nextCardIds(CARD_WINDOW).flatMap(id => {
      const card = cards.value.get(id)
      return card ? [card] : []
    })
    if (window.length > 1) void localStore.cardWindow({
      generation: catalogRevision, revision: projectedRevision, cards: window,
    }).catch(() => undefined)
  }

  function acceptOnlineAccount(identity: StudySyncAccount | undefined, active: AccountScope) {
    if (!identity) return
    account.value = identity
    if (!identity.offlineBinding) {
      forgetLease()
      localStore?.close()
      localStore = undefined
      localCatalog = undefined
      latestCheckpoint = undefined
      return
    }
    const updateLease = () => {
      if (scope !== active || account.value?.offlineBinding !== identity.offlineBinding) return
      try {
        if (hasLease(active)) saveLease(localStorage, identity.userId, identity.role, identity.offlineBinding, cookieBinding(document.cookie))
      } catch { /* online study works without a local cache */ }
      prepareDevice(active)
    }
    updateLease()
    // Network-process cookie propagation can lag behind the authenticated response in WebKit.
    if (!hasLease(active)) setTimeout(updateLease, 150)
  }

  async function cacheCheckpoint(data: LoadedStudy, active: AccountScope) {
    if (data.catalogRevision === undefined) return false
    try {
      const store = await storeFor(active)
      if (!store || scope !== active) return false
      await store.checkpoint({
        revision: data.revision, catalogRevision: data.catalogRevision, study: data.study,
        firstCard: data.firstCard ?? cards.value.get(data.currentId ?? ''),
        audioEnabled: data.audioEnabled, selectiveStudyEnabled: data.selectiveStudyEnabled !== false,
      })
      if (scope === active) trimConfirmed(localStorage, active.prefix, data.revision)
      return true
    } catch {
      if (scope === active) notice.value = 'この端末にオフライン用の学習状態を保存できません。'
      return false
    }
  }

  function prepareCatalog(active: AccountScope, generation = catalogRevision) {
    if (generation === undefined || catalogDownload || !connected.value || !hasLease(active) || localCatalog?.generation === generation) return
    const started = performance.now()
    downloading.value = true
    const task = (async () => {
      const store = await storeFor(active)
      if (!store || scope !== active) return
      const saved = await store.read('catalog')
      if (scope !== active) return
      const catalog = saved?.generation === generation ? saved : await downloadCatalog(store, generation, active.headers, active.signal)
      if (scope !== active || catalog.generation !== catalogRevision) return
      localCatalog = catalog
      recordOfflineMetric('download-ok', performance.now() - started, pending.length)
    })().catch(error => {
      if (scope !== active) return
      recordOfflineMetric('download-failed', performance.now() - started, pending.length, undefined, statusOf(error))
      if (statusOf(error) === 401 || statusOf(error) === 403) handleAccountError(error, active)
    }).finally(() => {
      if (catalogDownload === task) {
        catalogDownload = undefined
        downloading.value = false
      }
    })
    catalogDownload = task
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
    const applyCards = (rows: VocabularyWord[]) => {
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
      if (rows.length) cacheCardWindow(active)
    }
    const current = deadline.run(async () => {
      if (localStore && hasLease(active) && (localCatalog?.generation === catalogRevision || !connected.value || !verified.value)) {
        const store = localStore
        const currentId = study.value.currentId
        if (currentId && missing.includes(currentId)) {
          const first = await store.words([currentId]).catch(() => [])
          applyCards(first.map(item => item.word))
        }
        const saved = await store.words(missing.filter(id => !cards.value.has(id))).catch(() => [])
        applyCards(saved.map(item => item.word))
      }
      const remaining = missing.filter(id => !cards.value.has(id))
      if (scope !== active || epoch !== cacheEpoch || !remaining.length || !connected.value || !verified.value) {
        applyCards([])
        return
      }
      applyCards(await $fetch<VocabularyWord[]>('/api/cards', {
        method: 'POST', body: { ids: remaining }, retry: 0, headers: active.headers, signal: deadline.signal,
      }))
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
    projectedRevision = data.revision
    catalogRevision = data.catalogRevision
    study.value = restored
    cardStatus.value = 'idle'
    audioEnabled.value = data.audioEnabled
    selectiveStudyEnabled.value = data.selectiveStudyEnabled !== false
    latestCheckpoint = data
    prepareDevice(active)
    return true
  }

  async function refresh(startup?: StudySyncDeadline): Promise<boolean> {
    const active = scope
    if (!active || pulling || pending.length || !connected.value || !verified.value) return false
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
    if (!connected.value) return
    retry = setTimeout(() => { if (scope === active) void flush() }, backoff * (0.8 + Math.random() * 0.4))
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
        if (account.value?.offlineBinding) confirmOperation(localStorage, active.prefix, item)
        revision = Math.max(revision, ack.appliedRevision)
        restoreAfterFlush ||= item.command.type === 'start' || ack.revision !== ack.appliedRevision
        localStorage.removeItem(key)
        updatePending(pending.slice(1))
        backoff = 1000
        failed.value = false
        notice.value = ''
      } catch (error) {
        if (scope !== active || startup?.signal.aborted) return
        const status = statusOf(error)
        if (status === 401 || status === 403) {
          if (startup) throw error
          failed.value = true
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
          failed.value = true
          notice.value = '接続待ちです。操作をこの端末に保持して再送します。'
          scheduleRetry(active)
        }
        break
      }
    }
  }

  async function flush(startup?: StudySyncDeadline): Promise<boolean> {
    const active = scope
    if (!active || flushing || pulling || !verified.value || !connected.value || (!startup && sessionStatus.value !== 'ready')) return false
    flushing = true
    saving.value = true
    const batchSize = pending.length
    const start = performance.now()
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
      if (scope === active) {
        flushing = false
        saving.value = false
        if (batchSize) recordOfflineMetric(pending.length || failed.value || restoreAfterFlush || heldCount.value ? 'sync-failed' : 'sync-ok',
          performance.now() - start, pending.length, undefined, undefined, 'outbox')
      }
    }
    if (scope === active && sessionStatus.value === 'ready' && !pending.length) leaveDisabledCategory()
    return scope === active && !pending.length
  }

  function submit(command: StudyCommand): boolean {
    const started = performance.now()
    const active = scope
    if (!active || starting.value || restoreAfterFlush || sessionStatus.value !== 'ready') return false
    if ((!verified.value || !connected.value) && !hasLease(active)) {
      clearSession('unavailable')
      return false
    }
    if (command.type === 'start' && !canStartLocally() && !connected.value) return false
    if (!selectiveStudyEnabled.value && ((command.type === 'mode' && command.category !== null) ||
      (command.type === 'vote' && study.value.category !== null))) return false
    const item: StudyRequest = { id: crypto.randomUUID(), revision: projectedRevision, at: Date.now(), command, version: 2 }
    if (command.type === 'start' && canStartLocally()) item.catalogRevision = catalogRevision
    const key = active.prefix + item.id
    try {
      localStorage.setItem(key, JSON.stringify(item))
      updatePending([...pending, item])
    } catch {
      notice.value = '端末に操作を保持できません。ブラウザのストレージ設定を確認してください。'
      return false
    }
    if (command.type === 'audio') audioEnabled.value = command.enabled
    else if (command.type !== 'start' || canStartLocally()) {
      try {
        if (!applyStudyCommand(study.value, item, localCatalog?.ids)) {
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
    projectedRevision++
    localChanges++
    if (command.type === 'vote') {
      void nextTick(() => {
        const updateTime = performance.now() - started
        setTimeout(() => recordOfflineMetric('vote', updateTime, pending.length, undefined, undefined, 'local'), 0)
      })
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
    const active = scope
    if (!active || checking === active || document.hidden || !connected.value || sessionStatus.value !== 'ready' || pulling || flushing) return
    if (verified.value && (pending.length || restoreAfterFlush)) { await flush(); return }
    const checkedRevision = revision
    checking = active
    const started = performance.now()
    try {
      const deadline = createStudySyncDeadline(active.signal)
      const remote = await deadline.run(() => $fetch<{ revision: number, catalogRevision?: number,
        selectiveStudyEnabled?: boolean, account?: StudySyncAccount }>('/api/study/revision', {
        headers: { ...active.headers, 'X-Tinduh-Offline': '1' }, signal: deadline.signal, retry: 0,
      }))
      if (scope !== active || !connected.value) return
      if (remote.account && remote.account.userId !== active.userId) {
        forgetLease()
        void openSession(false, true)
        return
      }
      if (!verified.value && !remote.account) {
        // Phase 7 rollbacks do not return the account here. Re-authorize through bootstrap.
        forgetLease()
        void openSession(false, true)
        return
      }
      if (!Number.isSafeInteger(remote.revision) || remote.revision < 0) throw new StudySyncResponseError('Invalid revision')
      const acquiringLease = Boolean(remote.account?.offlineBinding && !hasLease(active) && !latestCheckpoint)
      acceptOnlineAccount(remote.account, active)
      verified.value = true
      const wasFailed = failed.value
      failed.value = false
      lastSync = Date.now()
      if (wasFailed) recordOfflineMetric('recovered', performance.now() - started, pending.length)
      if (pending.length || restoreAfterFlush) { await flush(); return }
      if (flushing || pulling || revision !== checkedRevision) return
      if (acquiringLease || remote.revision !== checkedRevision || remote.catalogRevision !== catalogRevision || readConfirmed(localStorage, active.prefix).length >= 64) await refresh()
      else {
        if (remote.selectiveStudyEnabled !== undefined) selectiveStudyEnabled.value = remote.selectiveStudyEnabled
        leaveDisabledCategory()
        prepareDevice(active)
        await prefetch()
      }
      if (!failed.value) recordOfflineMetric('sync-ok', performance.now() - started, pending.length)
    } catch (error) {
      handleAccountError(error, active)
      if (scope === active) recordOfflineMetric('sync-failed', performance.now() - started, pending.length, undefined, statusOf(error))
    }
    finally { if (checking === active) checking = undefined }
  }

  function scheduleRecovery() {
    clearTimeout(recoveryTimer)
    if (opening || recoverAt === undefined || document.hidden || navigator.onLine === false) return
    recoveryTimer = setTimeout(() => {
      if (opening || recoverAt === undefined || document.hidden || navigator.onLine === false) return
      if (Date.now() < recoverAt) { scheduleRecovery(); return }
      recordOfflineMetric('retry')
      void openSession(false, false, recoveredAttempts + 1)
    }, Math.max(0, recoverAt - Date.now()))
  }

  function openSession(authenticated = false, replace = false, attempts = 0): Promise<void> {
    if (opening && !replace) return opening.promise
    if (locallySignedOut()) {
      clearSession('signed-out')
      return Promise.resolve()
    }
    clearSession('loading')
    connected.value = navigator.onLine
    recoveredAttempts = attempts
    startupStage.value = authenticated ? 'study' : 'authentication'
    const syncId = globalThis.crypto?.randomUUID?.()
    const started = performance.now()
    const deadline = createStudySyncDeadline(controller.signal)
    const attempt: OpeningSession = {
      deadline,
      promise: deadline.run(() => restoreSession(deadline, syncId, authenticated)),
    }
    opening = attempt
    attempt.promise = attempt.promise.catch(error => {
      if (opening !== attempt) return
      const signedOut = statusOf(error) === 401
      if (signedOut || statusOf(error) === 403) forgetLease()
      recordOfflineMetric('bootstrap-failed', performance.now() - started, pending.length, syncId, statusOf(error), startupStage.value)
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

  async function restoreSession(deadline: StudySyncDeadline, syncId?: string, authenticated = false) {
    const { signal } = deadline
    let data = await fetchStudySync({ 'X-Tinduh-Offline': '1' }, signal, true, syncId)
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
      prefix: identity ? accountOutbox(identity.userId) : legacyOutbox, userId: identity?.userId }
    scope = active
    verified.value = true
    lastSync = Date.now()
    acceptOnlineAccount(identity, active)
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
    markReady(authenticated ? 'ready-login' : 'ready-server')
    leaveDisabledCategory()
    requestAnimationFrame(() => {
      if (scope === active) void prefetch(true)
    })
  }

  function markReady(source: 'ready-login' | 'ready-server' | 'ready-cache') {
    const signal = scope?.signal
    void nextTick(() => {
      if (signal !== scope?.signal || sessionStatus.value !== 'ready') return
      const mark = performance.mark('tinduh-study-ready')
      setTimeout(() => recordOfflineMetric(source, mark.startTime, pending.length), 0)
    })
  }

  async function openFromDevice() {
    const deadline = createStudySyncDeadline(controller.signal, 600)
    const signal = controller.signal
    restoringLocally = true
    connected.value = navigator.onLine
    try {
      const restored = await deadline.run(async () => {
        if (locallySignedOut()) return
        const lease = readLease(localStorage, cookieBinding(document.cookie))
        if (!lease) return
        const prefix = accountOutbox(lease.userId)
        // Read the journal first so a parallel checkpoint compaction cannot hide accepted commands.
        const queued = readOutbox(localStorage, prefix)
        const confirmed = readConfirmed(localStorage, prefix)
        const store = await openOfflineStore(lease.userId)
        try {
          deadline.check()
          const [checkpoint, catalog, cardWindow] = await Promise.all([store.read('checkpoint'), store.read('catalog'), store.read('window')])
          if (!checkpoint) { store.close(); return }
          const restored = restoreOfflineStudy(checkpoint, confirmed, queued, catalog)
          const id = restored.model.currentId
          const cachedCards = new Map(cardWindow?.generation === checkpoint.catalogRevision ? cardWindow.cards.map(card => [card.id, card]) : [])
          if (checkpoint.firstCard && !cachedCards.has(checkpoint.firstCard.id)) cachedCards.set(checkpoint.firstCard.id, checkpoint.firstCard)
          const first = id ? cachedCards.get(id) ?? (await store.words([id]))[0]?.word : undefined
          deadline.check()
          if ((id && !first) || readLease(localStorage, cookieBinding(document.cookie))?.binding !== lease.binding) { store.close(); return }
          if (first) cachedCards.set(first.id, first)
          return { lease, prefix, queued, store, cachedCards, checkpoint, catalog, ...restored }
        } catch (error) {
          store.close()
          throw error
        }
      })
      if (!restored || signal.aborted) { restored?.store.close(); return false }
      const { lease, prefix, queued, store, cachedCards, checkpoint, catalog, model } = restored
      account.value = { userId: lease.userId, role: lease.role, legacyOwner: false, email: '' }
      scope = { signal, prefix, userId: lease.userId, headers: accountHeaders.value }
      study.value = model
      audioEnabled.value = restored.audioEnabled
      selectiveStudyEnabled.value = checkpoint.selectiveStudyEnabled
      revision = checkpoint.revision
      projectedRevision = restored.nextRevision
      catalogRevision = checkpoint.catalogRevision
      localStore = store
      localCatalog = catalog
      restoreAfterFlush = restored.conflict
      heldCount.value = heldOutboxCount(localStorage, prefix)
      updatePending(queued)
      cards.value = cachedCards
      sessionStatus.value = 'ready'
      markReady('ready-cache')
      if (!connected.value) recordOfflineMetric('offline-ready', performance.now(), pending.length)
      requestAnimationFrame(() => {
        if (scope?.signal !== signal) return
        void prefetch(true)
        void checkForChanges()
      })
      return true
    } catch { return false }
    finally { if (!signal.aborted) restoringLocally = false }
  }

  function announceAccountChange() {
    try { localStorage.setItem(accountChangeKey, crypto.randomUUID()) } catch { /* remote identity headers still guard writes */ }
  }

  async function signIn(email: string, password: string) {
    await signedOutRequest
    await $fetch('/api/auth/login', { method: 'POST', body: { email, password }, timeout: 20_000, retry: 0 })
    try { localStorage.removeItem(signedOutKey) } catch { /* storage unavailable */ }
    forgetLease()
    announceAccountChange()
    await openSession(true, true)
  }

  async function signOut() {
    const headers = accountHeaders.value
    try { localStorage.setItem(signedOutKey, '1') } catch { /* clear the non-authorizing binding regardless */ }
    document.cookie = signedOutCookie + '=1; Path=/; Max-Age=2678400; SameSite=Strict' + (location.protocol === 'https:' ? '; Secure' : '')
    forgetLease()
    clearSession('signed-out')
    announceAccountChange()
    if (navigator.onLine) {
      signedOutRequest = $fetch('/api/auth/logout', { method: 'POST', headers, timeout: 15_000, retry: 0 }).catch(() => undefined)
      await signedOutRequest
      signedOutRequest = undefined
    }
  }

  async function beforeImport() {
    if (!connected.value || !verified.value) throw new Error('語彙の取り込みには通信が必要です。')
    await flush()
    if (pending.length || flushing || restoreAfterFlush) throw new Error('先に学習操作の同期を完了してください。')
  }

  function handleStorage(event: StorageEvent) {
    if (event.key === accountChangeKey || event.key === signedOutKey) {
      if (locallySignedOut()) clearSession('signed-out')
      else if (event.key === accountChangeKey) void openSession(false, true)
    }
  }

  function resumeSession() {
    connected.value = navigator.onLine
    if (!connected.value) {
      wasOffline = true
      verified.value = false
      if (scope && localStore && !hasLease(scope)) clearSession('unavailable')
      clearTimeout(retry)
      clearTimeout(recoveryTimer)
      return
    }
    if (document.hidden) { clearTimeout(recoveryTimer); return }
    if (restoringLocally) return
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
    else if (reconnected || Date.now() - lastSync >= 2000) {
      if (reconnected) recordOfflineMetric('resume', undefined, pending.length)
      void checkForChanges()
    }
  }

  onMounted(() => {
    const signal = controller.signal
    void openFromDevice().then(restored => { if (!restored && !signal.aborted) void openSession() })
    poll = setInterval(() => {
      if (scope && localStore && !verified.value && !hasLease(scope)) {
        clearSession('unavailable')
        if (connected.value) void openSession()
      } else void checkForChanges()
    }, 15_000)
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

  const canManage = computed(() => connected.value && verified.value)
  return { account, accountHeaders, heldCount, study, word, audioEnabled, selectiveStudyEnabled, sessionStatus, startupStage, startupReference,
    syncStatus, canManage,
    cardStatus, notice, starting, submit, refresh, openSession, signIn, signOut, beforeImport, prefetch }
}
