const STATIC_CACHE = 'church-projection-static-v3'
const PRECACHE = [
  '/offline',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
  '/icons/apple-touch-icon.png'
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(STATIC_CACHE)
      await cache.addAll(PRECACHE)
      await self.skipWaiting()
    })()
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(keys.filter((key) => key !== STATIC_CACHE).map((key) => caches.delete(key)))
      await self.clients.claim()
    })()
  )
})

async function staleWhileRevalidate(request) {
  const cache = await caches.open(STATIC_CACHE)
  const cached = await cache.match(request)
  const network = fetch(request)
    .then((response) => {
      if (response && response.ok) cache.put(request, response.clone())
      return response
    })
    .catch(() => cached)
  return cached || network
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return

  let url
  try {
    url = new URL(request.url)
  } catch {
    return
  }

  // Leave cross-origin traffic (Supabase, Sunbird, realtime) untouched.
  if (url.origin !== self.location.origin) return
  // Never cache API/auth responses or the OAuth callback.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/callback')) return

  // Pages: network-first, with a friendly offline fallback.
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request)
          if (response && response.ok && url.pathname === '/offline') {
            const cache = await caches.open(STATIC_CACHE)
            cache.put('/offline', response.clone())
          }
          return response
        } catch {
          const cache = await caches.open(STATIC_CACHE)
          return (await cache.match('/offline')) || Response.error()
        }
      })()
    )
    return
  }

  const isStatic =
    url.pathname.startsWith('/_next/static/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest' ||
    request.destination === 'script' ||
    request.destination === 'style' ||
    request.destination === 'image' ||
    request.destination === 'font'

  if (isStatic) event.respondWith(staleWhileRevalidate(request))
})
