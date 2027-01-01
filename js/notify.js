/**
 * 出費の記録の通知（設計書 docs/periodic-notify-design.md）。
 *
 * - Chrome の定期実行（Periodic Background Sync）で、サービスワーカー（sw.js の periodicsync）をときどき起こす。
 *   外との通信はない。いつ動くかは Chrome が決める（インストールしたアプリだけ。12時間より短くはならない）。
 * - 記録の状況：サービスワーカーは localStorage を読めないので、保存のたびに Cache Storage の kanzai-flags に
 *   {date, count, zero, prevMissing} を書く（金額・名前は入れない。中身は habit.js の flagsOf）。
 * - 動いた記録：sw.js が Cache Storage の kanzai-synclog に、動いた時刻と何を知らせたかを書く（新しい順に20件）。
 *   どちらの名前も kanzai-navi- で始めない（sw.js の activate が古い版の kanzai-navi-* を消すため）。
 * - 2.1.0 までは GitHub Actions からの Web プッシュだった。購読が切れて失敗し続けたのでやめた（2027-01）。
 */

import { flagsOf } from './habit.js';
import { todayISO } from './format.js';

export const FLAGS_CACHE = 'kanzai-flags';
export const LOG_CACHE = 'kanzai-synclog';
const SYNC_TAG = 'kanzai-remind'; // sw.js と同じ
const MIN_INTERVAL = 12 * 60 * 60 * 1000;
const WANTED_KEY = 'kanzai-navi:notify-on'; // 「使う」を押した印（登録が消えていたら、次に開いたとき入れ直す）
const fileUrl = (name) => new URL(name, location.href).href;

/** この端末・ブラウザで使えるか */
export function supported() {
  return 'serviceWorker' in navigator && 'Notification' in window && 'caches' in window && 'PeriodicSyncManager' in window;
}

/** サービスワーカーが動き出すのを待つ（10秒で諦める） */
async function ready() {
  if (!('serviceWorker' in navigator)) throw new Error('サービスワーカーがありません');
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('サービスワーカーが動いていません。アプリを開き直してください')), 10000));
  return Promise.race([navigator.serviceWorker.ready, timeout]);
}

async function registered() {
  const reg = await navigator.serviceWorker.getRegistration();
  return Boolean(reg) && (await reg.periodicSync.getTags()).includes(SYNC_TAG);
}

async function readLog() {
  const cache = await caches.open(LOG_CACHE);
  const res = await cache.match(fileUrl('kanzai-synclog.json'));
  const list = res ? await res.json() : [];
  return Array.isArray(list) ? list : [];
}

/**
 * 今の状態（設定の画面用）
 * @returns {Promise<{supported: boolean, permission: string, on: boolean, log: {at: number, shown: string}[]}>}
 */
export async function status() {
  if (!supported()) return { supported: false, permission: 'unsupported', on: false, log: [] };
  const quiet = (promise, other) => promise.catch((e) => (console.warn('notify', e), other));
  const [on, log] = await Promise.all([quiet(registered(), false), quiet(readLog(), [])]);
  const permission = Notification.permission;
  return { supported: true, permission, on: on && permission === 'granted', log };
}

async function registerSync() {
  const reg = await ready();
  await reg.periodicSync.register(SYNC_TAG, { minInterval: MIN_INTERVAL });
}

/**
 * 「記録の通知を使う」：通知の許可を求めて、定期実行に登録する。
 * @returns {Promise<{ok: true} | {ok: false, reason: 'unsupported'|'denied'|'dismissed'|'not-installed'|'failed', message?: string}>}
 */
export async function enable() {
  if (!supported()) return { ok: false, reason: 'unsupported' };
  const perm = await Notification.requestPermission();
  if (perm === 'denied') return { ok: false, reason: 'denied' };
  if (perm !== 'granted') return { ok: false, reason: 'dismissed' };
  try {
    await registerSync();
    localStorage.setItem(WANTED_KEY, '1');
    return { ok: true };
  } catch (e) {
    // Chrome は、インストールしたアプリにだけ定期実行を許す
    if (e?.name === 'NotAllowedError') return { ok: false, reason: 'not-installed' };
    console.warn('periodicSync', e);
    return { ok: false, reason: 'failed', message: String(e?.message || e) };
  }
}

/** 「通知をやめる」。止められた（または、もともと動いていなかった）なら true */
export async function disable() {
  localStorage.removeItem(WANTED_KEY);
  if (!supported()) return true;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    await reg?.periodicSync.unregister(SYNC_TAG);
    return true;
  } catch (e) {
    console.warn('periodicSync', e);
    return false;
  }
}

/**
 * 起動のとき：前の方式（プッシュ）の購読が残っていれば外す。
 * 「使う」にしたのに登録が消えていたら、入れ直す。失敗しても画面は止めない
 */
export async function restore() {
  if (!supported()) return;
  try {
    const reg = await ready();
    const old = await reg.pushManager?.getSubscription();
    if (old) await old.unsubscribe();
  } catch (e) {
    console.warn('push cleanup', e);
  }
  try {
    if (localStorage.getItem(WANTED_KEY) && Notification.permission === 'granted' && !(await registered())) await registerSync();
  } catch (e) {
    console.warn('periodicSync', e);
  }
}

// ---- 記録の状況（kanzai-flags） ----

let chain = Promise.resolve();

/**
 * 記録の状況を kanzai-flags に書く（保存のたびに app.js の persist から呼ぶ）。
 * 書き込みは順番に行う（あとから呼んだ分が、必ず最後に残る）。失敗しても画面は止めない。
 * @param dismissed 「昨日のカード」を閉じた日（その日のことは知らせない）
 */
export function writeFlags(data, dismissed = null) {
  if (!('caches' in window)) return chain;
  const flags = flagsOf(data, todayISO(), { dismissed });
  chain = chain
    .then(async () => {
      const cache = await caches.open(FLAGS_CACHE);
      await cache.put(fileUrl('kanzai-flags.json'), new Response(JSON.stringify(flags), { headers: { 'content-type': 'application/json' } }));
    })
    .catch((e) => console.warn('flags', e));
  return chain;
}

/** 「テスト通知」：今の時刻と記録の状況で決まる文を、サービスワーカーに今すぐ出してもらう */
export async function testNotify(data, dismissed = null) {
  await writeFlags(data, dismissed);
  const reg = await ready();
  (reg.active || navigator.serviceWorker.controller)?.postMessage({ type: 'kanzai-test' });
}

/** 「すべてのデータを消す」：記録の状況と動いた記録を消し、通知も止める */
export async function clearAll() {
  chain = chain.then(async () => {
    if ('caches' in window) await Promise.all([caches.delete(FLAGS_CACHE), caches.delete(LOG_CACHE)]);
  });
  await chain.catch(() => {});
  await disable();
}
