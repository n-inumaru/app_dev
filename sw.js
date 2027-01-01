// サービスワーカー：アプリのファイルをスマホに保存して、電波がなくても開けるようにする。
// ファイルを変えたら VERSION を上げること（上げないと、スマホに古いファイルが残る）。
// 出費の記録の通知（periodicsync・notificationclick）もここで受ける（設計書 docs/periodic-notify-design.md）。

const VERSION = '2.2.0';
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
  './js/drive-backup.js',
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

// ---- 出費の記録の通知（設計書 docs/periodic-notify-design.md） ----
// Chrome の定期実行（periodicsync）で動く。外との通信はない。いつ動くかは Chrome が決めるので、動いた時刻で文を変える。
// 文は、アプリが保存のたびに書く kanzai-flags（記録の状況）から決める。
// kanzai-flags・kanzai-synclog の名前は kanzai-navi- で始めない（上の activate で消えないように）。

const SYNC_TAG = 'kanzai-remind';
const LOG_CACHE = 'kanzai-synclog';
const LOG_MAX = 20;
const EVENING_HOUR = 18; // この時刻からは「今日」、それより前は「昨日」のことを知らせる
const FLAGS_CACHE = 'kanzai-flags';
const REMIND_TAG = 'kanzai-remind';
const OPEN_URL = './?open=spend';

/** 端末の日付（'YYYY-MM-DD'）。back 日前 */
function localDay(back = 0) {
  const d = new Date();
  d.setDate(d.getDate() - back);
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
 * 知らせる文。記録済み・わからないときは null（通知しない）
 * - 18時〜24時：今日の記録がなければ「今日の出費を記録した？」
 * - 0時〜18時：昨日の記録がなければ「昨日の出費の記録がありません」
 * 借り直しの連続日数は出さない（docs/finance-design.md の「6」。古い版が書いた streak が残っていても使わない）
 */
function remindFor(flags, hour, today, yesterday) {
  if (!flags) return null;
  const recorded = flags.count > 0 || Boolean(flags.zero);
  if (hour >= EVENING_HOUR) {
    if (flags.date === today && recorded) return null;
    return { day: 'today', title: '今日の出費を記録した？', body: '押すと記録の画面を開きます' };
  }
  let missing = true; // 昨日より前に開いたきり＝昨日の記録はない
  if (flags.date === today) missing = flags.prevMissing === true;
  else if (flags.date === yesterday) missing = !recorded;
  return missing ? { day: 'yesterday', title: '昨日の出費の記録がありません', body: '押すと記録の画面を開きます' } : null;
}

const currentRemind = async () => remindFor(await readFlags(), new Date().getHours(), localDay(), localDay(1));

function showRemind({ title, body }) {
  return self.registration.showNotification(title, {
    body,
    tag: REMIND_TAG, // 1つにまとまる
    renotify: true,
    lang: 'ja',
    icon: 'icons/icon-192.png',
    data: { url: OPEN_URL },
  });
}

/** 定期実行が動いた時刻と、何を知らせたかを残す（設定の「動いた記録」）。新しい順に20件 */
async function writeLog(shown) {
  const cache = await caches.open(LOG_CACHE);
  const url = new URL('kanzai-synclog.json', self.location.href).href;
  const res = await cache.match(url);
  const old = res ? await res.json().catch(() => []) : [];
  const list = [{ at: Date.now(), shown }, ...(Array.isArray(old) ? old : [])].slice(0, LOG_MAX);
  await cache.put(url, new Response(JSON.stringify(list), { headers: { 'content-type': 'application/json' } }));
}

async function onPeriodic() {
  const r = await currentRemind();
  let shown = r ? r.day : 'none';
  if (r) {
    try {
      await showRemind(r);
    } catch {
      shown = 'failed'; // 通知の許可がないなど
    }
  }
  await writeLog(shown);
}

/** 設定の「テスト通知」：今の時刻と記録の状況で決まる文を、今すぐ出す（動いた記録には残さない） */
async function showTest() {
  const r = await currentRemind();
  await showRemind(r || { title: '通知のテスト', body: '今の記録の状況なら、本番では通知しません' });
}

/** 通知を押したとき：開いているアプリがあればそこに移って家計の「今月」へ、なければ ./?open=spend で開く */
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

self.addEventListener('periodicsync', (event) => {
  if (event.tag === SYNC_TAG) event.waitUntil(onPeriodic());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openFromNotification(event.notification));
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'kanzai-test') event.waitUntil(showTest());
});
