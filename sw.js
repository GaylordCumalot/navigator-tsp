const CACHE_NAME = 'spb-nav-shell-v29';
const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg',
  './icons/apple-touch-icon-180.png',
  './icons/icon-192.png?v=5',
  './icons/icon-512.png?v=5'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function isStaticAssetPath(pathname) {
  return /\/(lib|icons)\//i.test(pathname) || /\/icon\.svg$/i.test(pathname);
}

function isAppDocumentRequest(req, pathname) {
  return req.mode === 'navigate' || /\/($|index\.html$)/i.test(pathname);
}

async function hasResponseChanged(prevRes, nextRes, isDoc) {
  if (!prevRes || !nextRes) return false;
  const prevEtag = prevRes.headers.get('etag');
  const nextEtag = nextRes.headers.get('etag');
  if (prevEtag && nextEtag) return prevEtag !== nextEtag;
  const prevMod = prevRes.headers.get('last-modified');
  const nextMod = nextRes.headers.get('last-modified');
  if (prevMod && nextMod) return prevMod !== nextMod;
  const prevLen = prevRes.headers.get('content-length');
  const nextLen = nextRes.headers.get('content-length');
  if (prevLen && nextLen && prevLen !== nextLen) return true;
  if (isDoc) {
    try {
      const [a, b] = await Promise.all([prevRes.clone().text(), nextRes.clone().text()]);
      return a !== b;
    } catch (_) {
      return false;
    }
  }
  return false;
}

async function notifyClientsUpdated() {
  try {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    clients.forEach((client) => client.postMessage({ type: 'SW_APP_UPDATED', cache: CACHE_NAME }));
  } catch (_) {}
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 1. Cache-First для тяжелых и неизменяемых статических ассетов (lib/pdfmake, icons, icon.svg)
  if (isStaticAssetPath(url.pathname)) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(req).then((cached) => {
          if (cached) return cached;
          return fetch(req).then((res) => {
            if (res && res.ok) cache.put(req, res.clone());
            return res;
          });
        })
      )
    );
    return;
  }

  // 2. Stale-While-Revalidate для оболочки (./, index.html, manifest.json)
  // с фоновой проверкой свежести на GitHub Pages и мгновенным уведомлением клиентов об обновлении
  const isDoc = isAppDocumentRequest(req, url.pathname);
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(req).then((cached) => {
        const revalidatePromise = fetch(req, { cache: 'no-cache' })
          .then(async (netRes) => {
            if (netRes && netRes.ok) {
              const changed = cached ? await hasResponseChanged(cached, netRes, isDoc) : false;
              await cache.put(req, netRes.clone());
              if (changed && isDoc) {
                await notifyClientsUpdated();
              }
            }
            return netRes;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(revalidatePromise);
          return cached;
        }

        return revalidatePromise.then((netRes) => {
          if (netRes) return netRes;
          return isDoc ? cache.match('./index.html') : new Response('', { status: 503 });
        });
      })
    )
  );
});
