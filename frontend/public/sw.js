const cacheName = 'mealplanner-assets-v2'
const shellPath = '/'

async function cacheShell(response) {
  if (!response.ok || response.redirected) return
  const html = await response.clone().text()
  const assets = new Set([...html.matchAll(/\b(?:src|href)="(\/assets\/[^"]+)"/g)].map(([,path]) => path))
  if (!assets.size) return

  const cache = await caches.open(cacheName)
  await Promise.all([...assets].map(async path => {
    if (!await cache.match(path)) await cache.add(path)
  }))
  await cache.put(shellPath,response)
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    await cacheShell(await fetch(shellPath,{cache:'reload'}))
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('mealplanner-assets-') && key !== cacheName) await caches.delete(key)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin) return

  if (event.request.mode === 'navigate' && [shellPath,'/index.html'].includes(url.pathname)) {
    const network = fetch(event.request,{signal:AbortSignal.timeout(4000)})
    event.waitUntil(network.then(response => cacheShell(response.clone())).catch(() => {}))
    event.respondWith((async () => {
      const response = await network.catch(() => null)
      if (response && response.status < 500 && response.status !== 408) return response
      const cache = await caches.open(cacheName)
      return await cache.match(shellPath) ?? response ?? Response.error()
    })())
    return
  }
  if (!url.pathname.startsWith('/assets/')) return
  event.respondWith((async () => {
    const cache = await caches.open(cacheName)
    const cached = await cache.match(event.request)
    if (cached) return cached
    const response = await fetch(event.request)
    if (response.ok) await cache.put(event.request,response.clone())
    return response
  })())
})
