// サービスワーカー：アプリのファイルをスマホに保存して、電波がなくても開けるようにする。
// ファイルを変えたら VERSION を上げること（上げないと、スマホに古いファイルが残る）。
// 夜のプッシュ通知（push・notificationclick）もここで受ける（設計書 docs/habit-design.md の「3.7」）。

const VERSION = '1.7.0';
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
  './js/notify.js',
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

// ---- 夜のプッシュ通知（設計書「3.7」） ----
// 届くプッシュの中身は「remind」だけ。通知の文は、アプリが保存のたびに書く kanzai-flags（今日の記録の状況）から決める。
// kanzai-flags の名前は kanzai-navi- で始めない（上の activate で消えないように）。

const FLAGS_CACHE = 'kanzai-flags';
const REMIND_TAG = 'kanzai-remind';
const OPEN_URL = './?open=spend';

/** 端末の今日（'YYYY-MM-DD'） */
function localToday() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function readFlags() {
  try {
    const cache = await caches.open(FLAGS_CACHE);
    const res = await cache.match(new URL('kanzai-flags.json', self.location.href).href);
    return res ? await res.json() : null;
  } catch {
    return null;
  }
}

/**
 * 通知の文。状況が古い（date が今日でない）・ない ＝ 記録がない扱い。
 * 記録あり・0円の日 ＝「今日の記録 OK」（決定6。何も出さないと、Chrome が代わりの通知を出すことがあるため）
 */
function remindText(flags, today) {
  const f = flags && flags.date === today ? flags : null;
  if (!f || (!(f.count > 0) && !f.zero)) return { title: '今日の出費を記録した？', body: '押すと記録の画面を開きます' };
  const head = f.count > 0 ? `${f.count}件 記録済み` : '今日は「出費なし」の日';
  const streak = Number.isInteger(f.streak) && f.streak > 0 ? `・借り直しなし ${f.streak}日連続` : '';
  return { title: '今日の記録 OK', body: head + streak };
}

async function showRemind() {
  const { title, body } = remindText(await readFlags(), localToday());
  return self.registration.showNotification(title, {
    body,
    tag: REMIND_TAG, // 毎日1つにまとまる
    renotify: true,
    lang: 'ja',
    icon: 'icons/icon-192.png',
    data: { url: OPEN_URL },
  });
}

/** 通知を押したとき：開いている完済ナビがあればそこに移って家計の「今月」へ、なければ ./?open=spend で開く */
async function openFromNotification(notification) {
  const url = new URL(notification?.data?.url || OPEN_URL, self.registration.scope).href;
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const client = list.find((c) => c.url.startsWith(self.registration.scope));
  if (client) {
    client.postMessage({ type: 'kanzai-open', target: 'spend' });
    try {
      await client.focus();
    } catch {
      /* 移れなくても、画面は家計の「今月」に切り替わっている */
    }
    return client;
  }
  return self.clients.openWindow(url);
}

self.addEventListener('push', (event) => {
  event.waitUntil(showRemind());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openFromNotification(event.notification));
});

// 設定の「テスト通知」：夜と同じ文の通知を、今すぐ出す
self.addEventListener('message', (event) => {
  if (event.data?.type === 'kanzai-test') event.waitUntil(showRemind());
});
