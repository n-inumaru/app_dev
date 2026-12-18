// Google Drive へのバックアップ（設計書 docs/drive-backup-design.md）。画面に依存しない。
//
// 方式（設計書「2」）：Google の外部スクリプト（GIS）は読み込まない。OAuth 2.0 のトークン方式（response_type=token）を自前で書く。
// accounts.google.com の認可画面へ移動 → 戻り先（アプリ自身の URL）の # からトークンを読む → すぐ URL から消す。
// state（乱数）は sessionStorage に置いて照合する。トークンはメモリだけ（localStorage・sessionStorage に置かない）。
//
// 保存の時期（設計書「7」。2026-12-18 ユーザー決定）：1日1回、その日はじめて開いたとき。画面を出さない認可（prompt=none）で自動に往復する。
// 保存のしかた（設計書「4」「7」）：Drive の「Finance バックアップ」フォルダーに、日ごとに1ファイル（finance-backup-YYYY-MM-DD.json）。
// 同じ日は上書き。直近 7 個を残し、それより古いものはゴミ箱へ（Drive のゴミ箱から30日は戻せる）。空のデータは送らない。
// 中身は makeBackup（format 3。ロックの設定は入らない）。戻すときは、画面の側で readBackup を通す。

import { makeBackup } from './storage.js';
import { isBudgetEmpty } from './budget.js';

/** OAuth クライアント ID（公開してよい値。設計書「6」） */
export const CLIENT_ID = '308377050918-df9nvluefhd9n7lifvpemu5n4g0pmv25.apps.googleusercontent.com';
/** スコープは drive.file だけ（このアプリが作ったファイルにしか触れない） */
export const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const STATE_KEY = 'kanzai-navi:drive-state';
/** 始めてから、これより後に戻ってきた state は使わない（古い画面の取り残し対策） */
const STATE_TTL_MS = 30 * 60 * 1000;

/** アプリ専用のフォルダーの名前 */
export const FOLDER_NAME = 'Finance バックアップ';
/** 残すファイルの数（7日分。設計書「7」） */
export const KEEP = 7;
/** 戻すときに読むファイルの大きさの上限（ファイルからの読み込みと同じ） */
export const MAX_BYTES = 5 * 1024 * 1024;
/** 認可から戻ったあとにすること */
export const INTENTS = ['connect', 'save', 'restore'];
/** 画面を出さない認可（prompt=none）で、Google が「画面が要る」と返すときのエラー。このときは自動をあきらめて、ボタンにする */
export const INTERACTION_ERRORS = ['interaction_required', 'login_required', 'consent_required', 'account_selection_required'];

/** アクセストークン：メモリだけ。読み直し・終了で消える */
let token = null; // { value, expiresAt }
/** フォルダーの ID（メモリだけ。毎回探さないため） */
let folderId = null;

// =====================================================================
// 判定（Drive に触れない）
// =====================================================================

/** その日のファイル名 */
export const fileNameOf = (dateISO) => `finance-backup-${dateISO}.json`;

/** ファイル名から日付（'YYYY-MM-DD'）。このアプリのバックアップの名前でなければ null */
export function dateOfName(name) {
  const m = /^finance-backup-(\d{4}-\d{2}-\d{2})\.json$/.exec(String(name || ''));
  return m ? m[1] : null;
}

/** 送る中身がないか（会社・記録・家計・借り直し・ボーナスがすべて空）。空なら Drive に送らない（よいバックアップを空で上書きしないため） */
export function isEmptyData(data) {
  return !data.debts.length && !data.records.length && !(data.borrows || []).length && !(data.bonuses || []).length && isBudgetEmpty(data.budget);
}

/** 端末の暦日（'YYYY-MM-DD'。日本時間なら日本の日付） */
export function localDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 保存する時期か（1日1回。2026-12-18 ユーザー決定）：一度も保存していない、または最後の保存が今日（端末の暦日）でない
 */
export function isSaveDue(lastAt, now = new Date()) {
  const last = lastAt ? new Date(lastAt) : null;
  if (!last || Number.isNaN(last.getTime())) return true;
  return localDate(last) !== localDate(now);
}

/**
 * 残すものと消すもの：日付の新しい順に KEEP 個を残す。files：[{ id, name }]（このアプリの名前でないものは数えない・消さない）
 * 戻り値：{ keep: [...], trash: [...] }（どちらも新しい順）
 */
export function pruneList(files, keep = KEEP) {
  const ours = files.filter((f) => dateOfName(f.name)).sort((a, b) => (dateOfName(a.name) < dateOfName(b.name) ? 1 : -1));
  return { keep: ours.slice(0, keep), trash: ours.slice(keep) };
}

// =====================================================================
// 認可
// =====================================================================

/**
 * 戻り先：アプリのフォルダーの URL（例：https://n-inumaru.github.io/app_dev/）。
 * Cloud Console に登録したリダイレクト URI と一字一句同じにする（?open=spend や index.html は落とす）
 */
export function redirectUri(href = location.href) {
  return new URL('./', href).href;
}

function randomState() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * 認可画面の URL（state は呼ぶ側で作って渡す）。
 * silent：画面を出さない（prompt=none）。許可済みなら Google の画面を出さずに戻り、画面が要るときは error=interaction_required などで戻る
 */
export function authUrl(state, href = location.href, { silent = false } = {}) {
  const q = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: redirectUri(href),
    response_type: 'token',
    scope: SCOPE,
    state,
  });
  if (silent) q.set('prompt', 'none');
  return `${AUTH_URL}?${q}`;
}

/**
 * Google の認可画面へ移動する。state と「戻ったらすること」（intent）を sessionStorage に置いてから移る。
 * intent：'connect'（つなぐ → 保存）・'save'（保存）・'restore'（戻す一覧を出す）。silent：画面を出さない認可（1日1回の自動の保存）
 */
export function startAuth(intent = 'connect', { silent = false } = {}) {
  const state = randomState();
  sessionStorage.setItem(STATE_KEY, JSON.stringify({ state, at: Date.now(), intent: INTENTS.includes(intent) ? intent : 'connect', silent: !!silent }));
  location.assign(authUrl(state, location.href, { silent }));
}

/**
 * 戻ってきた # の中身を読む（画面・保存に触れない、ただの判定）。
 * hash：'#access_token=...&state=...' の形。saved：sessionStorage に置いた { state, at, intent }（なければ null）。
 * 戻り値：認可の戻りでなければ null。そうでなければ
 *   { ok: true, token, expiresIn, intent, silent } または
 *   { ok: false, reason: 'denied' | 'interaction' | 'error' | 'no-state' | 'state' | 'expired' | 'no-token', error, intent, silent }
 *   reason 'interaction'：画面を出さない認可で、Google の画面が要ると返ってきた（自動はあきらめて、ボタンにする）
 */
export function parseAuthResponse(hash, saved, now = Date.now()) {
  const h = String(hash || '').replace(/^#/, '');
  if (!h) return null;
  const p = new URLSearchParams(h);
  if (!p.has('state') || !(p.has('access_token') || p.has('error'))) return null;
  // 始めたときの記録がない：別の画面（ブラウザのタブなど）で戻ってきた可能性
  if (!saved || !saved.state) return { ok: false, reason: 'no-state' };
  const intent = INTENTS.includes(saved.intent) ? saved.intent : 'connect';
  const silent = saved.silent === true;
  if (p.get('state') !== saved.state) return { ok: false, reason: 'state', intent, silent };
  if (!(now - Number(saved.at) <= STATE_TTL_MS)) return { ok: false, reason: 'expired', intent, silent };
  const error = p.get('error');
  if (error) {
    const reason = error === 'access_denied' ? 'denied' : INTERACTION_ERRORS.includes(error) ? 'interaction' : 'error';
    return { ok: false, reason, error, intent, silent };
  }
  const value = p.get('access_token');
  if (!value) return { ok: false, reason: 'no-token', intent, silent };
  const expiresIn = Number(p.get('expires_in')) || 3600;
  return { ok: true, token: value, expiresIn, intent, silent };
}

/**
 * 起動時に1回呼ぶ：URL の # が認可の戻りなら、すぐ URL から消して、トークンをメモリに入れる。
 * 認可の戻りでなければ、何もしないで null（# にも触れない）。
 * 戻り値に、トークンそのものは入れない（画面に渡さない）
 */
export function takeAuthResponse() {
  let saved = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(STATE_KEY) || 'null');
  } catch {
    saved = null;
  }
  const res = parseAuthResponse(location.hash, saved);
  if (!res) return null;
  // トークンを URL（履歴）に残さない
  history.replaceState(null, '', location.pathname + location.search);
  sessionStorage.removeItem(STATE_KEY);
  if (res.ok) {
    token = { value: res.token, expiresAt: Date.now() + res.expiresIn * 1000 };
    return { ok: true, expiresIn: res.expiresIn, intent: res.intent, silent: res.silent };
  }
  return res;
}

/** 使えるトークンがあるか（切れる1分前からは、ないとみなす） */
export function hasToken(now = Date.now()) {
  return !!token && now < token.expiresAt - 60 * 1000;
}

/** メモリのトークンとフォルダーの ID を捨てる（「Drive を切る」・テスト用） */
export function forgetToken() {
  token = null;
  folderId = null;
}

// =====================================================================
// Drive API（fetchFn はテストで偽物に差し替える）
// =====================================================================

function authError() {
  const e = new Error('Google の許可が切れています');
  e.status = 401;
  return e;
}

/** Bearer を付けて呼ぶ。失敗したら Error（status 付き）。401 ならトークンを捨てる */
async function call(fetchFn, url, init = {}) {
  if (!hasToken()) throw authError();
  const res = await fetchFn(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token.value}` } });
  if (!res.ok) {
    if (res.status === 401) token = null;
    const e = new Error(`Drive の応答 ${res.status}`);
    e.status = res.status;
    throw e;
  }
  return res;
}

const qs = (o) => new URLSearchParams(o).toString();
const quote = (s) => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/** アプリ専用のフォルダーを探す（drive.file なので、このアプリが作ったものだけが見える）。なければ null */
async function findFolder(fetchFn) {
  if (folderId) return folderId;
  const q = `name = ${quote(FOLDER_NAME)} and mimeType = ${quote(FOLDER_MIME)} and trashed = false`;
  const res = await call(fetchFn, `${API}?${qs({ q, spaces: 'drive', fields: 'files(id,name)', orderBy: 'createdTime', pageSize: '10' })}`);
  const json = await res.json();
  folderId = json.files?.[0]?.id || null;
  return folderId;
}

/** フォルダーを探して、なければ作る */
async function ensureFolder(fetchFn) {
  const found = await findFolder(fetchFn);
  if (found) return found;
  const res = await call(fetchFn, `${API}?${qs({ fields: 'id' })}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ name: FOLDER_NAME, mimeType: FOLDER_MIME }),
  });
  folderId = (await res.json()).id;
  return folderId;
}

/** フォルダーの中のファイル（ゴミ箱のものは除く） */
async function filesIn(fetchFn, folder) {
  const q = `${quote(folder)} in parents and trashed = false`;
  const res = await call(fetchFn, `${API}?${qs({ q, spaces: 'drive', fields: 'files(id,name,modifiedTime,size)', orderBy: 'name desc', pageSize: '100' })}`);
  return (await res.json()).files || [];
}

/**
 * バックアップの一覧（新しい順）。フォルダーがまだなければ空。
 * 戻り値：[{ id, name, date: 'YYYY-MM-DD', modifiedTime, size }]
 */
export async function listBackups(fetchFn = fetch) {
  const folder = await findFolder(fetchFn);
  if (!folder) return [];
  const files = await filesIn(fetchFn, folder);
  return pruneList(files, Infinity).keep.map((f) => ({ id: f.id, name: f.name, date: dateOfName(f.name), modifiedTime: f.modifiedTime || null, size: Number(f.size) || null }));
}

/**
 * 今日の分を保存する（同じ日のファイルがあれば上書き）。そのあと、古いものをゴミ箱へ。
 * データが空なら、何も送らずに { skipped: 'empty' }。
 * 戻り値：{ id, name, date, updated（上書きしたか）, trashed: [ファイル名], pruneError（古いものを消せなかったとき） }
 */
export async function saveBackup(data, today, fetchFn = fetch) {
  if (isEmptyData(data)) return { skipped: 'empty' };
  const body = makeBackup(data);
  const name = fileNameOf(today);
  const folder = await ensureFolder(fetchFn);
  const files = await filesIn(fetchFn, folder);
  const same = files.find((f) => f.name === name);
  let saved;
  if (same) {
    const res = await call(fetchFn, `${UPLOAD}/${encodeURIComponent(same.id)}?${qs({ uploadType: 'media', fields: 'id,name' })}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body,
    });
    saved = { ...(await res.json()), updated: true };
  } else {
    const boundary = `finance-${randomState()}`;
    const meta = { name, mimeType: 'application/json', parents: [folder] };
    const multipart =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${body}\r\n` +
      `--${boundary}--`;
    const res = await call(fetchFn, `${UPLOAD}?${qs({ uploadType: 'multipart', fields: 'id,name' })}`, {
      method: 'POST',
      headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
      body: multipart,
    });
    saved = { ...(await res.json()), updated: false };
  }
  const all = same ? files : [...files, { id: saved.id, name }];
  const { trash } = pruneList(all);
  const trashed = [];
  let pruneError = null;
  for (const f of trash) {
    try {
      await call(fetchFn, `${API}/${encodeURIComponent(f.id)}?${qs({ fields: 'id' })}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ trashed: true }),
      });
      trashed.push(f.name);
    } catch (e) {
      // 保存はできているので、古いものの整理の失敗では止めない（次の保存でまた試す）
      pruneError = e;
      if (e.status === 401) break;
    }
  }
  return { id: saved.id, name: saved.name || name, date: today, updated: saved.updated, trashed, pruneError };
}

/** バックアップの中身（文字列）を読む。戻すときは、画面の側で readBackup を通す */
export async function loadBackup(id, fetchFn = fetch) {
  const res = await call(fetchFn, `${API}/${encodeURIComponent(id)}?${qs({ alt: 'media' })}`);
  const text = await res.text();
  if (text.length > MAX_BYTES) {
    const e = new Error('ファイルが大きすぎます');
    e.status = 413;
    throw e;
  }
  return text;
}
