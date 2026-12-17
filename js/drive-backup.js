// Google Drive へのバックアップ（設計書 docs/drive-backup-design.md）。画面に依存しない。
// フェーズ0：認可の試作と、Drive にテスト用の小さなファイルを1つ作るだけ（実データは送らない）。
//
// 方式（設計書「2」）：Google の外部スクリプト（GIS）は読み込まない。OAuth 2.0 のトークン方式（response_type=token）を自前で書く。
// accounts.google.com の認可画面へ移動 → 戻り先（アプリ自身の URL）の # からトークンを読む → すぐ URL から消す。
// state（乱数）は sessionStorage に置いて照合する。トークンはメモリだけ（localStorage・sessionStorage に置かない）。

/** OAuth クライアント ID（公開してよい値。設計書「6」） */
export const CLIENT_ID = '308377050918-df9nvluefhd9n7lifvpemu5n4g0pmv25.apps.googleusercontent.com';
/** スコープは drive.file だけ（このアプリが作ったファイルにしか触れない） */
export const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name';
const STATE_KEY = 'kanzai-navi:drive-state';
/** 始めてから、これより後に戻ってきた state は使わない（古い画面の取り残し対策） */
const STATE_TTL_MS = 30 * 60 * 1000;
export const TEST_FILE_NAME = 'finance-connect-test.json';

/** アクセストークン：メモリだけ。読み直し・終了で消える */
let token = null; // { value, expiresAt }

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

/** 認可画面の URL（state は呼ぶ側で作って渡す） */
export function authUrl(state, href = location.href) {
  const q = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: redirectUri(href),
    response_type: 'token',
    scope: SCOPE,
    state,
  });
  return `${AUTH_URL}?${q}`;
}

/** Google の認可画面へ移動する。state を sessionStorage に置いてから移る */
export function startAuth() {
  const state = randomState();
  sessionStorage.setItem(STATE_KEY, JSON.stringify({ state, at: Date.now() }));
  location.assign(authUrl(state));
}

/**
 * 戻ってきた # の中身を読む（画面・保存に触れない、ただの判定）。
 * hash：'#access_token=...&state=...' の形。saved：sessionStorage に置いた { state, at }（なければ null）。
 * 戻り値：認可の戻りでなければ null。そうでなければ
 *   { ok: true, token, expiresIn } または { ok: false, reason: 'denied' | 'error' | 'no-state' | 'state' | 'expired' | 'no-token', error }
 */
export function parseAuthResponse(hash, saved, now = Date.now()) {
  const h = String(hash || '').replace(/^#/, '');
  if (!h) return null;
  const p = new URLSearchParams(h);
  if (!p.has('state') || !(p.has('access_token') || p.has('error'))) return null;
  // 始めたときの記録がない：別の画面（ブラウザのタブなど）で戻ってきた可能性
  if (!saved || !saved.state) return { ok: false, reason: 'no-state' };
  if (p.get('state') !== saved.state) return { ok: false, reason: 'state' };
  if (!(now - Number(saved.at) <= STATE_TTL_MS)) return { ok: false, reason: 'expired' };
  const error = p.get('error');
  if (error) return { ok: false, reason: error === 'access_denied' ? 'denied' : 'error', error };
  const value = p.get('access_token');
  if (!value) return { ok: false, reason: 'no-token' };
  const expiresIn = Number(p.get('expires_in')) || 3600;
  return { ok: true, token: value, expiresIn };
}

/**
 * 起動時に1回呼ぶ：URL の # が認可の戻りなら、すぐ URL から消して、トークンをメモリに入れる。
 * 認可の戻りでなければ、何もしないで null（# にも触れない）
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
    return { ok: true, expiresIn: res.expiresIn };
  }
  return res;
}

/** 使えるトークンがあるか（切れる1分前からは、ないとみなす） */
export function hasToken(now = Date.now()) {
  return !!token && now < token.expiresAt - 60 * 1000;
}

/** テスト用に、メモリのトークンを消す */
export function forgetToken() {
  token = null;
}

/**
 * Drive に、テスト用の小さなファイルを1つ作る（フェーズ0）。中身はアプリ名・目的・作った日時だけで、実データは入れない。
 * 戻り値：{ id, name }。失敗したら Error（status 付き）を投げる
 */
export async function createTestFile(fetchFn = fetch, now = new Date()) {
  if (!hasToken(now.getTime())) {
    const e = new Error('Google の許可が切れています');
    e.status = 401;
    throw e;
  }
  const meta = { name: TEST_FILE_NAME, mimeType: 'application/json' };
  const content = { app: 'Finance', purpose: 'connect-test', createdAt: now.toISOString() };
  const boundary = `finance-${randomState()}`;
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(content)}\r\n` +
    `--${boundary}--`;
  const res = await fetchFn(UPLOAD_URL, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token.value}`, 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  if (!res.ok) {
    if (res.status === 401) token = null;
    const e = new Error(`Drive の応答 ${res.status}`);
    e.status = res.status;
    throw e;
  }
  const json = await res.json();
  return { id: json.id, name: json.name || TEST_FILE_NAME };
}
