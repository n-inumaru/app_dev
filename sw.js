// サービスワーカー：アプリのファイルをスマホに保存して、電波がなくても開けるようにする。
// ファイルを変えたら VERSION を上げること（上げないと、スマホに古いファイルが残る）。

const VERSION = '1.6.0';
const CACHE = `kanzai-navi-${VERSION}`;
const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/style.css',
  './js/app.js',
  './js/budget-history.js',
  './js/budget-quick.js',
  './js/budget-spends.js',
  './js/budget-view.js',
  './js/budget-whatif.js',
  './js/bonus-view.js',
  './js/budget.js',
  './js/calc.js',
  './js/chart.js',
  './js/dates.js',
  './js/format.js',
  './js/habit-view.js',
  './js/habit.js',
  './js/holidays.js',
  './js/icons.js',
  './js/lock.js',
  './js/storage.js',
  './js/ui.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(ASSETS.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('kanzai-navi-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      try {
        return await fetch(req);
      } catch (err) {
        if (req.mode === 'navigate') {
          const index = await cache.match('./index.html');
          if (index) return index;
        }
        throw err;
      }
    })(),
  );
});
