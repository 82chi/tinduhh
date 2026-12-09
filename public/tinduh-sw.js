/* Only the public shell and generated assets belong in Cache Storage. */
const namespace = 'tinduh-shell-'
const shellKey = '/tinduh-shell-index'
const maxAge = 15 * 60 * 1000
let preparing
let attemptedAt = 0

async function cacheShell() {
  const options = { credentials: 'same-origin', cache: 'no-store', redirect: 'error',
    signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(15000) : undefined }
  const manifest = await fetch('/_nuxt/tinduh-offline-assets.json', options)
  if (manifest.status === 404) {
    // Keep journal/IndexedDB intact on a rollback to a deployment without this worker.
    await self.registration.unregister()
    await Promise.all((await caches.keys()).filter(key => key.startsWith(namespace)).map(key => caches.delete(key)))
    return
  }
  if (!manifest.ok) throw Error('Shell manifest unavailable')
  const { version, assets } = await manifest.json()
  if (!/^[a-f0-9]{16}$/.test(version) || !Array.isArray(assets) || !assets.length || assets.length > 256 ||
    assets.some(path => !/^\/_nuxt\/[\w.-]+\.(js|css)$/.test(path))) return
  const key = namespace + version
  const cache = await caches.open(key)
  if (await cache.match(shellKey)) return
  const html = await fetch('/', options)
  if (!html.ok || !html.headers.get('Content-Type')?.includes('text/html') ||
    /\b(?:private|no-store)\b/i.test(html.headers.get('Cache-Control') ?? '')) return
  const source = await html.clone().text()
  const shellAssets = [...source.matchAll(/(?:href|src)="(\/_nuxt\/[\w.-]+\.(?:js|css))"/g)].map(match => match[1])
  if (!shellAssets.length || !shellAssets.every(path => assets.includes(path))) return
  for (let offset = 0; offset < assets.length; offset += 6) {
    await Promise.all(assets.slice(offset, offset + 6).map(async asset => {
      const response = await fetch(asset, options)
      const type = response.headers.get('Content-Type') ?? ''
      if (!response.ok || !type.includes(asset.endsWith('.css') ? 'css' : 'javascript')) throw Error('Shell asset unavailable')
      await cache.put(asset, response)
    }))
  }
  await cache.put(shellKey, html)
  const previous = (await caches.keys()).filter(name => name.startsWith(namespace) && name !== key)
  await Promise.all(previous.slice(0, -1).map(name => caches.delete(name)))
}

function prepare() {
  if (preparing) return preparing
  if (Date.now() - attemptedAt < maxAge) return Promise.resolve()
  attemptedAt = Date.now()
  preparing = cacheShell().catch(() => { attemptedAt = Date.now() - maxAge + 30_000 }).finally(() => { preparing = undefined })
  return preparing
}

async function matchShell(path) {
  for (const key of (await caches.keys()).filter(key => key.startsWith(namespace)).reverse()) {
    const response = await caches.match(path, { cacheName: key })
    if (response) return response
  }
}

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()))
self.addEventListener('message', event => {
  if (event.data === 'prepare-shell') event.waitUntil(prepare())
})
self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search) return
  if (request.mode === 'navigate' && url.pathname === '/') {
    event.waitUntil(prepare())
    event.respondWith(matchShell(shellKey).then(hit => hit ?? fetch(request)))
  } else if (/^\/_nuxt\/[\w.-]+\.(js|css)$/.test(url.pathname)) {
    event.respondWith(matchShell(url.pathname).then(hit => hit ?? fetch(request)))
  }
})
