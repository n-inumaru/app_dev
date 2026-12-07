/**
 * 夜のプッシュ通知（設計書 docs/habit-design.md の「3.7」）。
 *
 * - 購読：Chrome の pushManager.subscribe（ページの通信ではないので、CSP の connect-src は 'self' のまま）。
 *   購読情報（送り先の URL と鍵）は、ユーザーが設定の画面からコピーして、GitHub の非公開リポジトリの secret に手で貼る。
 *   アプリが自動でどこかへ送ることはしない。
 * - 今日の記録の状況：サービスワーカーは localStorage を読めないので、保存のたびに Cache Storage の kanzai-flags に
 *   {date, count, zero, streak} を書く（金額・名前は入れない。中身は habit.js の flagsOf）。
 *   キャッシュの名前は kanzai-navi- で始めない（sw.js の activate が古い版の kanzai-navi-* を消すため）。
 * - 通知の文は sw.js が、この状況を読んで決める。テスト通知も sw.js に頼む（同じ文になる）。
 */

import { flagsOf } from './habit.js';
import { todayISO } from './format.js';

/** VAPID の公開鍵（公開してよい鍵）。秘密鍵は送る側（GitHub の secret）にだけある */
export const VAPID_PUBLIC_KEY = 'BN_78HSsjQ9lFdoWIOaAxtd90zx9qEi8d1xHdXCDrt2FMrc4UovABaveWjENVFrUTVmEIGfek5_Szz5uyczgkgY';

export const FLAGS_CACHE = 'kanzai-flags';
const flagsUrl = () => new URL('kanzai-flags.json', location.href).href;

/** この端末・ブラウザで、プッシュ通知を使えるか */
export function supported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && 'caches' in window;
}

function keyBytes() {
  const s = VAPID_PUBLIC_KEY.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function sameKey(sub) {
  const k = sub.options?.applicationServerKey;
  if (!k) return true; // わからないときは、そのまま使う
  const a = new Uint8Array(k);
  const b = keyBytes();
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** サービスワーカーが動き出すのを待つ（10秒で諦める） */
async function ready() {
  if (!('serviceWorker' in navigator)) throw new Error('サービスワーカーがありません');
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error('サービスワーカーが動いていません。アプリを開き直してください')), 10000));
  return Promise.race([navigator.serviceWorker.ready, timeout]);
}

async function currentSubscription() {
  if (!supported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg) return null;
  return reg.pushManager.getSubscription();
}

/** 購読情報（GitHub の secret の PUSH_SUBSCRIPTION に貼る文字。1行の JSON） */
export const subscriptionText = (sub) => JSON.stringify(sub.toJSON());

/**
 * 今の状態（設定の画面用）
 * @returns {Promise<{supported: boolean, permission: string, subscribed: boolean, json: string}>}
 */
export async function status() {
  if (!supported()) return { supported: false, permission: 'unsupported', subscribed: false, json: '' };
  let sub = null;
  try {
    sub = await currentSubscription();
  } catch (e) {
    console.warn('push', e);
  }
  const permission = Notification.permission;
  return { supported: true, permission, subscribed: Boolean(sub) && permission === 'granted', json: sub ? subscriptionText(sub) : '' };
}

/**
 * 「夜の通知を使う」：許可を求めて、購読する。
 * @returns {Promise<{ok: true, json: string} | {ok: false, reason: 'unsupported'|'denied'|'dismissed'|'failed', message?: string}>}
 */
export async function subscribe() {
  if (!supported()) return { ok: false, reason: 'unsupported' };
  const perm = await Notification.requestPermission();
  if (perm === 'denied') return { ok: false, reason: 'denied' };
  if (perm !== 'granted') return { ok: false, reason: 'dismissed' };
  try {
    const reg = await ready();
    let sub = await reg.pushManager.getSubscription();
    if (sub && !sameKey(sub)) {
      await sub.unsubscribe(); // 鍵が違う古い購読は捨てる
      sub = null;
    }
    sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes() });
    return { ok: true, json: subscriptionText(sub) };
  } catch (e) {
    console.warn('push subscribe', e);
    return { ok: false, reason: 'failed', message: String(e?.message || e) };
  }
}

/** 「通知をやめる」：購読を解除する。解除できた（または、もともとなかった）なら true */
export async function unsubscribe() {
  try {
    const sub = await currentSubscription();
    if (sub) return await sub.unsubscribe();
    return true;
  } catch (e) {
    console.warn('push unsubscribe', e);
    return false;
  }
}

// ---- 今日の記録の状況（kanzai-flags） ----

let chain = Promise.resolve();

/**
 * 今日の記録の状況を kanzai-flags に書く（保存のたびに app.js の persist から呼ぶ）。
 * 書き込みは順番に行う（あとから呼んだ分が、必ず最後に残る）。失敗しても画面は止めない。
 */
export function writeFlags(data) {
  if (!('caches' in window)) return chain;
  const flags = flagsOf(data, todayISO());
  chain = chain
    .then(async () => {
      const cache = await caches.open(FLAGS_CACHE);
      await cache.put(flagsUrl(), new Response(JSON.stringify(flags), { headers: { 'content-type': 'application/json' } }));
    })
    .catch((e) => console.warn('flags', e));
  return chain;
}

/** 「テスト通知」：今の状況を書いてから、サービスワーカーに、夜と同じ文の通知を今すぐ出してもらう（プッシュは使わない） */
export async function testNotify(data) {
  await writeFlags(data);
  const reg = await ready();
  (reg.active || navigator.serviceWorker.controller)?.postMessage({ type: 'kanzai-test' });
}

/** 「すべてのデータを消す」：kanzai-flags を消し、購読も解除する */
export async function clearAll() {
  chain = chain.then(async () => {
    if ('caches' in window) await caches.delete(FLAGS_CACHE);
  });
  await chain.catch(() => {});
  await unsubscribe();
}
