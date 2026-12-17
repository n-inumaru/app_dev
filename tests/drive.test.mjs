// Drive バックアップ（フェーズ0：認可の試作）のテスト。実行：node --test tests/
// 画面・Google には触れない。location・history・sessionStorage は、テストの中で作った偽物を使う
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as drive from '../js/drive-backup.js';

const NOW = 1_800_000_000_000;
const saved = (state = 'abc', at = NOW - 60_000) => ({ state, at });

test('認可画面の URL：トークン方式・drive.file だけ・戻り先はアプリのフォルダー', () => {
  const u = new URL(drive.authUrl('st1', 'https://n-inumaru.github.io/app_dev/?open=spend'));
  assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(u.searchParams.get('response_type'), 'token');
  assert.equal(u.searchParams.get('scope'), 'https://www.googleapis.com/auth/drive.file');
  assert.equal(u.searchParams.get('redirect_uri'), 'https://n-inumaru.github.io/app_dev/');
  assert.equal(u.searchParams.get('client_id'), drive.CLIENT_ID);
  assert.equal(u.searchParams.get('state'), 'st1');
});

test('戻り先：index.html・?・# を落として、登録した URI と同じ形にする', () => {
  assert.equal(drive.redirectUri('https://n-inumaru.github.io/app_dev/index.html#x'), 'https://n-inumaru.github.io/app_dev/');
  assert.equal(drive.redirectUri('http://localhost:8123/kanzai/?open=spend'), 'http://localhost:8123/kanzai/');
});

test('戻りの # の読み取り：成功・拒否・state の不一致・記録なし・古い・認可と関係ない #', () => {
  const ok = drive.parseAuthResponse('#state=abc&access_token=tok&token_type=Bearer&expires_in=3599', saved(), NOW);
  assert.deepEqual(ok, { ok: true, token: 'tok', expiresIn: 3599 });
  assert.equal(drive.parseAuthResponse('#error=access_denied&state=abc', saved(), NOW).reason, 'denied');
  assert.deepEqual(drive.parseAuthResponse('#error=server_error&state=abc', saved(), NOW), { ok: false, reason: 'error', error: 'server_error' });
  assert.equal(drive.parseAuthResponse('#state=zzz&access_token=tok', saved(), NOW).reason, 'state');
  assert.equal(drive.parseAuthResponse('#state=abc&access_token=tok', null, NOW).reason, 'no-state');
  assert.equal(drive.parseAuthResponse('#state=abc&access_token=tok', saved('abc', NOW - 31 * 60_000), NOW).reason, 'expired');
  assert.equal(drive.parseAuthResponse('', saved(), NOW), null);
  assert.equal(drive.parseAuthResponse('#top', saved(), NOW), null);
  assert.equal(drive.parseAuthResponse('#access_token=tok', saved(), NOW), null, 'state がなければ認可の戻りとみなさない');
});

/** ブラウザの location・history・sessionStorage の偽物を置いて fn を動かす */
function withBrowser(href, store, fn) {
  const url = new URL(href);
  const g = globalThis;
  const keep = { location: g.location, history: g.history, sessionStorage: g.sessionStorage };
  const replaced = [];
  g.location = { href: url.href, hash: url.hash, pathname: url.pathname, search: url.search };
  g.history = { replaceState: (_s, _t, u) => replaced.push(u) };
  g.sessionStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    },
    removeItem: (k) => {
      delete store[k];
    },
  };
  try {
    return { result: fn(), replaced };
  } finally {
    Object.assign(g, keep);
  }
}

test('起動時の読み取り：# をすぐ消し、state を捨て、トークンはメモリだけに置く', () => {
  drive.forgetToken();
  const store = { 'kanzai-navi:drive-state': JSON.stringify({ state: 'abc', at: Date.now() }) };
  const { result, replaced } = withBrowser('https://n-inumaru.github.io/app_dev/#state=abc&access_token=tok&expires_in=3599', store, () => drive.takeAuthResponse());
  assert.deepEqual(result, { ok: true, expiresIn: 3599 });
  assert.deepEqual(replaced, ['/app_dev/'], 'URL から # を消す');
  assert.deepEqual(store, {}, 'state は使ったら捨てる（トークンも置かない）');
  assert.ok(drive.hasToken());
  assert.ok(!JSON.stringify(result).includes('tok'), '画面にはトークンを渡さない');
});

test('起動時の読み取り：認可と関係ないときは、URL にも sessionStorage にも触れない', () => {
  drive.forgetToken();
  const store = { 'kanzai-navi:drive-state': JSON.stringify({ state: 'abc', at: Date.now() }) };
  const { result, replaced } = withBrowser('https://n-inumaru.github.io/app_dev/?open=spend', store, () => drive.takeAuthResponse());
  assert.equal(result, null);
  assert.deepEqual(replaced, []);
  assert.ok(store['kanzai-navi:drive-state']);
  assert.ok(!drive.hasToken());
});

test('テスト用のファイル：Bearer で送り、中身に実データを入れない。401 ならトークンを捨てる', async () => {
  drive.forgetToken();
  const store = { 'kanzai-navi:drive-state': JSON.stringify({ state: 's', at: Date.now() }) };
  withBrowser('http://localhost:8123/kanzai/#state=s&access_token=tok2&expires_in=3600', store, () => drive.takeAuthResponse());
  let sent;
  const fakeFetch = async (url, init) => {
    sent = { url, init };
    return { ok: true, status: 200, json: async () => ({ id: 'f1', name: drive.TEST_FILE_NAME }) };
  };
  const file = await drive.createTestFile(fakeFetch);
  assert.deepEqual(file, { id: 'f1', name: 'finance-connect-test.json' });
  assert.ok(sent.url.startsWith('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart'));
  assert.equal(sent.init.method, 'POST');
  assert.equal(sent.init.headers.Authorization, 'Bearer tok2');
  const content = JSON.parse(sent.init.body.split('\r\n\r\n')[2].split('\r\n')[0]);
  assert.deepEqual(Object.keys(content).sort(), ['app', 'createdAt', 'purpose']);

  await assert.rejects(drive.createTestFile(async () => ({ ok: false, status: 401 })), (e) => e.status === 401);
  assert.ok(!drive.hasToken(), '401 のあとはトークンを使わない');
  await assert.rejects(drive.createTestFile(fakeFetch), (e) => e.status === 401, 'トークンがなければ送らない');
});
