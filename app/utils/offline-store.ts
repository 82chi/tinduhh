import type { LocalWord, OfflineCardWindow, OfflineCatalog, OfflineCheckpoint } from './offline-study'

type Metadata = { checkpoint: OfflineCheckpoint, catalog: OfflineCatalog, window: OfflineCardWindow }
interface WordVersion { id: string, version: string }
const databaseName = (userId: string) => 'tinduh.study.account.' + userId

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result)
    operation.onerror = () => reject(operation.error)
  })
}

function committed(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error ?? new Error('Local transaction aborted'))
    tx.onerror = () => reject(tx.error)
  })
}

export async function openOfflineStore(userId: string) {
  const opening = indexedDB.open(databaseName(userId), 2)
  opening.onupgradeneeded = event => {
    if (event.oldVersion === 0) {
      opening.result.createObjectStore('state')
      opening.result.createObjectStore('words', { keyPath: 'word.id' })
    }
    opening.result.createObjectStore('versions', { keyPath: 'id' })
  }
  const db = await request(opening)
  db.onversionchange = () => db.close()
  return {
    close: () => db.close(),
    read<K extends keyof Metadata>(key: K): Promise<Metadata[K] | undefined> {
      return request(db.transaction('state').objectStore('state').get(key))
    },
    async checkpoint(value: OfflineCheckpoint) {
      const tx = db.transaction('state', 'readwrite')
      const done = committed(tx)
      const state = tx.objectStore('state')
      const current = state.get('checkpoint')
      current.onsuccess = () => {
        const old = current.result as OfflineCheckpoint | undefined
        if (!old || (value.revision >= old.revision && value.catalogRevision >= old.catalogRevision)) state.put(value, 'checkpoint')
      }
      await done
    },
    async catalog(value: OfflineCatalog) {
      if (!value.ids.every(id => typeof id === 'string') || new Set(value.ids).size !== value.ids.length) throw new Error('Invalid catalog')
      const tx = db.transaction('state', 'readwrite')
      const done = committed(tx)
      const state = tx.objectStore('state')
      const current = state.get('catalog')
      current.onsuccess = () => {
        if (!current.result || current.result.generation <= value.generation) state.put(value, 'catalog')
      }
      await done
    },
    async cardWindow(value: OfflineCardWindow) {
      const tx = db.transaction('state', 'readwrite')
      const done = committed(tx)
      const state = tx.objectStore('state')
      const current = state.get('window')
      current.onsuccess = () => {
        const old = current.result as OfflineCardWindow | undefined
        if (!old || (old.generation <= value.generation && old.revision <= value.revision)) state.put(value, 'window')
      }
      await done
    },
    async words(ids: readonly string[]): Promise<LocalWord[]> {
      if (!ids.length) return []
      const store = db.transaction('words').objectStore('words')
      const values = await Promise.all(ids.map(id => request<LocalWord | undefined>(store.get(id))))
      return values.filter((item): item is LocalWord => item !== undefined)
    },
    versions(): Promise<WordVersion[]> {
      return request(db.transaction('versions').objectStore('versions').getAll())
    },
    async writeWords(words: readonly LocalWord[], generation: number) {
      if (!words.length) return
      const tx = db.transaction(['state', 'words', 'versions'], 'readwrite')
      const done = committed(tx)
      const state = tx.objectStore('state')
      const fence = state.get('write-generation')
      fence.onsuccess = () => {
        if (typeof fence.result === 'number' && fence.result > generation) return
        const cards = tx.objectStore('words')
        const versions = tx.objectStore('versions')
        state.put(generation, 'write-generation')
        for (const item of words) {
          cards.put(item)
          versions.put({ id: item.word.id, version: item.version } satisfies WordVersion)
        }
      }
      await done
    },
  }
}

export type OfflineStore = Awaited<ReturnType<typeof openOfflineStore>>
