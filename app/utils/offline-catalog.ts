import type { LocalWord, OfflineCatalog } from './offline-study'
import type { OfflineStore } from './offline-store'
import { createStudySyncDeadline } from './study-sync-client'

export interface CatalogPage {
  generation: number
  entries: { id: string, version: string }[]
  next: string | null
}

export async function downloadCatalog(store: OfflineStore, generation: number, headers: Record<string, string> | undefined, signal: AbortSignal) {
  const ids = new Set<string>()
  const saved = new Map((await store.versions()).map(({ id, version }) => [id, version]))
  let after: string | undefined
  do {
    const deadline = createStudySyncDeadline(signal)
    const page = await deadline.run(() => $fetch<CatalogPage>('/api/study/catalog', {
      query: { generation, after }, headers, signal: deadline.signal, retry: 0,
    }))
    if (page.generation !== generation || !Array.isArray(page.entries) ||
      (page.next !== null && (!page.entries.length || page.next !== page.entries.at(-1)?.id))) throw new Error('Invalid catalog page')
    const expected = new Map<string, string>()
    for (const { id, version } of page.entries) {
      if (!id || !version || ids.has(id)) throw new Error('Duplicate catalog item')
      ids.add(id)
      if (saved.get(id) !== version) expected.set(id, version)
    }
    while (expected.size) {
      const batch = [...expected.keys()].slice(0, 128)
      const deadline = createStudySyncDeadline(signal)
      const rows = await deadline.run(() => $fetch<LocalWord[]>('/api/study/catalog', {
        method: 'POST', body: { generation, ids: batch }, headers, signal: deadline.signal, retry: 0,
      }))
      if (!Array.isArray(rows) || !rows.length || rows.length > batch.length) throw new Error('Incomplete catalog data')
      for (const [index, { version, word }] of rows.entries()) {
        if (word.id !== batch[index] || expected.get(word.id) !== version) throw new Error('Wrong catalog version')
        expected.delete(word.id)
      }
      deadline.check()
      await store.writeWords(rows, generation)
    }
    after = page.next ?? undefined
  } while (after)
  if (signal.aborted) throw new DOMException('Catalog cancelled', 'AbortError')
  const catalog: OfflineCatalog = { generation, ids: [...ids] }
  await store.catalog(catalog)
  return catalog
}
