// Drive バックアップ（設計書 docs/drive-backup-design.md）のテスト。実行：node --test tests/
// 画面・Google には触れない。location・history・sessionStorage は、テストの中で作った偽物を使う。Drive は tests/fake-drive.mjs の偽物（fetch のモック）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as drive from '../js/drive-backup.js';
import { readBackup } from '../js/storage.js';
import { FakeDrive } from './fake-drive.mjs';
import { makeData, debt, spend } from './fixtures.mjs';

const NOW = 1_800_000_000_000;
const saved = (state = 'abc', at = NOW - 60_000, intent) => ({ state, at, ...(intent ? { intent } : {}) });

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
  assert.deepEqual(ok, { ok: true, token: 'tok', expiresIn: 3599, intent: 'connect', silent: false });
  assert.equal(drive.parseAuthResponse('#error=access_denied&state=abc', saved(), NOW).reason, 'denied');
  assert.deepEqual(drive.parseAuthResponse('#error=server_error&state=abc', saved(), NOW), { ok: false, reason: 'error', error: 'server_error', intent: 'connect', silent: false });
  assert.equal(drive.parseAuthResponse('#state=zzz&access_token=tok', saved(), NOW).reason, 'state');
  assert.equal(drive.parseAuthResponse('#state=abc&access_token=tok', null, NOW).reason, 'no-state');
  assert.equal(drive.parseAuthResponse('#state=abc&access_token=tok', saved('abc', NOW - 31 * 60_000), NOW).reason, 'expired');
  assert.equal(drive.parseAuthResponse('', saved(), NOW), null);
  assert.equal(drive.parseAuthResponse('#top', saved(), NOW), null);
  assert.equal(drive.parseAuthResponse('#access_token=tok', saved(), NOW), null, 'state がなければ認可の戻りとみなさない');
});

test('戻ったらすること（intent）：始めたときに置いたものを返す。知らない値は connect', () => {
  assert.equal(drive.parseAuthResponse('#state=abc&access_token=t', saved('abc', NOW - 1000, 'restore'), NOW).intent, 'restore');
  assert.equal(drive.parseAuthResponse('#state=abc&access_token=t', saved('abc', NOW - 1000, 'save'), NOW).intent, 'save');
  assert.equal(drive.parseAuthResponse('#state=abc&access_token=t', saved('abc', NOW - 1000, 'rm -rf'), NOW).intent, 'connect');
  assert.equal(drive.parseAuthResponse('#error=access_denied&state=abc', saved('abc', NOW - 1000, 'restore'), NOW).intent, 'restore');
});

/** ブラウザの location・history・sessionStorage の偽物を置いて fn を動かす */
function withBrowser(href, store, fn) {
  const url = new URL(href);
  const g = globalThis;
  const keep = { location: g.location, history: g.history, sessionStorage: g.sessionStorage };
  const replaced = [];
  const assigned = [];
  g.location = { href: url.href, hash: url.hash, pathname: url.pathname, search: url.search, assign: (u) => assigned.push(u) };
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
    return { result: fn(), replaced, assigned };
  } finally {
    Object.assign(g, keep);
  }
}

/** トークン tok（あるいは指定の値）を持った状態にする */
function login(value = 'tok', expiresIn = 3600) {
  drive.forgetToken();
  const store = { 'kanzai-navi:drive-state': JSON.stringify({ state: 's', at: Date.now(), intent: 'save' }) };
  withBrowser(`http://localhost:8123/kanzai/#state=s&access_token=${value}&expires_in=${expiresIn}`, store, () => drive.takeAuthResponse());
}

test('認可の開始：state と intent を sessionStorage に置いて、Google の画面へ移る', () => {
  const store = {};
  const { assigned } = withBrowser('http://localhost:8123/kanzai/?open=spend', store, () => drive.startAuth('restore'));
  const s = JSON.parse(store['kanzai-navi:drive-state']);
  assert.equal(s.intent, 'restore');
  assert.ok(s.state.length >= 20);
  assert.equal(new URL(assigned[0]).searchParams.get('state'), s.state);
});

test('起動時の読み取り：# をすぐ消し、state を捨て、トークンはメモリだけに置く', () => {
  drive.forgetToken();
  const store = { 'kanzai-navi:drive-state': JSON.stringify({ state: 'abc', at: Date.now(), intent: 'save' }) };
  const { result, replaced } = withBrowser('https://n-inumaru.github.io/app_dev/#state=abc&access_token=tok&expires_in=3599', store, () => drive.takeAuthResponse());
  assert.deepEqual(result, { ok: true, expiresIn: 3599, intent: 'save', silent: false });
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

test('トークン切れの判定：切れる1分前からは、ないとみなす', () => {
  login('tok', 3600);
  assert.ok(drive.hasToken());
  assert.ok(drive.hasToken(Date.now() + 58 * 60_000));
  assert.ok(!drive.hasToken(Date.now() + 59.5 * 60_000));
  drive.forgetToken();
  assert.ok(!drive.hasToken());
});

test('画面を出さない認可（1日1回の自動）：prompt=none を付け、Google の画面が要ると返ったら interaction', () => {
  const u = new URL(drive.authUrl('st', 'http://localhost:8123/kanzai/', { silent: true }));
  assert.equal(u.searchParams.get('prompt'), 'none');
  assert.equal(new URL(drive.authUrl('st', 'http://localhost:8123/kanzai/')).searchParams.has('prompt'), false, 'ボタンから始めたときは付けない');
  const sv = { state: 'abc', at: NOW - 1000, intent: 'save', silent: true };
  for (const err of ['interaction_required', 'login_required', 'consent_required', 'account_selection_required']) {
    const r = drive.parseAuthResponse(`#error=${err}&state=abc`, sv, NOW);
    assert.deepEqual([r.ok, r.reason, r.silent, r.intent], [false, 'interaction', true, 'save'], err);
  }
  assert.equal(drive.parseAuthResponse('#state=abc&access_token=t', sv, NOW).silent, true);
  // 開始：silent を sessionStorage に置く
  const store = {};
  const { assigned } = withBrowser('http://localhost:8123/kanzai/', store, () => drive.startAuth('save', { silent: true }));
  assert.equal(JSON.parse(store['kanzai-navi:drive-state']).silent, true);
  assert.equal(new URL(assigned[0]).searchParams.get('prompt'), 'none');
});

test('ファイル名と日付・保存の時期（1日1回＝端末の暦日が変わったら）', () => {
  assert.equal(drive.fileNameOf('2026-12-18'), 'finance-backup-2026-12-18.json');
  assert.equal(drive.dateOfName('finance-backup-2026-12-18.json'), '2026-12-18');
  assert.equal(drive.dateOfName('finance-connect-test.json'), null);
  assert.equal(drive.dateOfName('finance-backup-2026-12-18.json.bak'), null);
  // 端末の時刻で考える（new Date(年, 月-1, 日, 時, 分) は端末の時刻）
  const t = new Date(2026, 11, 18, 23, 59);
  assert.equal(drive.localDate(t), '2026-12-18');
  assert.ok(drive.isSaveDue(null, t), '一度も保存していない');
  assert.ok(drive.isSaveDue('壊れた日付', t));
  assert.ok(!drive.isSaveDue(new Date(2026, 11, 18, 0, 0).toISOString(), t), '同じ日の0:00に保存済み');
  assert.ok(drive.isSaveDue(new Date(2026, 11, 17, 23, 59).toISOString(), new Date(2026, 11, 18, 0, 1)), '日付が変わったら（2分しかたっていなくても）');
  assert.ok(drive.isSaveDue(new Date(2026, 11, 19, 9, 0).toISOString(), t), '時計が戻った（保存が未来の日付）ときも、違う日なので保存する');
});

test('空のデータの判定：会社・記録・家計・借り直し・ボーナスがすべて空なら空', () => {
  assert.ok(drive.isEmptyData(makeData()));
  assert.ok(!drive.isEmptyData(makeData({ debts: [debt()] })));
  assert.ok(!drive.isEmptyData(makeData({ spends: [spend({ amount: 500 })] })));
  const d = makeData();
  d.records.push({ id: 'r1' });
  assert.ok(!drive.isEmptyData(d));
});

test('残す世代の整理：日付の新しい順に7個。このアプリの名前でないものは数えない・消さない', () => {
  const files = [];
  for (let i = 1; i <= 10; i++) files.push({ id: `id${i}`, name: drive.fileNameOf(`2026-12-${String(i).padStart(2, '0')}`) });
  files.push({ id: 'x', name: 'finance-connect-test.json' });
  const { keep, trash } = drive.pruneList(files);
  assert.equal(drive.KEEP, 7);
  assert.deepEqual(keep.map((f) => f.id), ['id10', 'id9', 'id8', 'id7', 'id6', 'id5', 'id4']);
  assert.deepEqual(trash.map((f) => f.id), ['id3', 'id2', 'id1']);
});

test('保存：空のデータは送らない（Drive に一度も触れない）', async () => {
  login();
  const fake = new FakeDrive();
  const r = await drive.saveBackup(makeData(), '2026-12-18', fake.fetch);
  assert.deepEqual(r, { skipped: 'empty' });
  assert.equal(fake.log.length, 0);
});

test('保存：初回はフォルダー「Finance バックアップ」を作り、その日のファイルを作る。中身は readBackup で読める', async () => {
  login();
  const fake = new FakeDrive();
  const data = makeData({ debts: [debt({ name: 'テストA社' })], spends: [spend({ amount: 1234 })] });
  const r = await drive.saveBackup(data, '2026-12-18', fake.fetch);
  assert.equal(r.name, 'finance-backup-2026-12-18.json');
  assert.equal(r.updated, false);
  const folders = fake.live().filter((f) => f.mimeType === 'application/vnd.google-apps.folder');
  assert.deepEqual(folders.map((f) => f.name), ['Finance バックアップ']);
  const file = fake.live().find((f) => f.name === 'finance-backup-2026-12-18.json');
  assert.deepEqual(file.parents, [folders[0].id], 'フォルダーの中に作る');
  const back = readBackup(file.content);
  assert.equal(back.format, 3);
  assert.equal(back.data.debts[0].name, 'テストA社');
  assert.equal(back.data.budget.spends[0].amount, 1234);
  assert.ok(!file.content.includes('pinHash') && !file.content.includes('"lock"'), 'ロックの設定は入らない');
  for (const c of fake.log) assert.ok(c.url.startsWith('https://www.googleapis.com/'), `行き先は googleapis だけ：${c.url}`);
});

test('保存：同じ日はファイルを増やさず上書きする。フォルダーも作り直さない', async () => {
  login();
  const fake = new FakeDrive();
  const data = makeData({ spends: [spend({ amount: 100 })] });
  await drive.saveBackup(data, '2026-12-18', fake.fetch);
  data.budget.spends.push(spend({ amount: 200 }));
  const r = await drive.saveBackup(data, '2026-12-18', fake.fetch);
  assert.equal(r.updated, true);
  const files = fake.live().filter((f) => f.name.startsWith('finance-backup-'));
  assert.equal(files.length, 1);
  assert.equal(readBackup(files[0].content).data.budget.spends.length, 2, '新しい中身になった');
  assert.equal(fake.live().filter((f) => f.mimeType === 'application/vnd.google-apps.folder').length, 1);
});

test('保存：8日目を保存したら、一番古いものをゴミ箱へ（直近7個を残す）。ほかのファイルには触れない', async () => {
  drive.forgetToken();
  login();
  const fake = new FakeDrive();
  const folder = fake.addFolder();
  for (let d = 10; d <= 16; d++) fake.addFile(drive.fileNameOf(`2026-12-${d}`), '{}', folder);
  const other = fake.addFile('メモ.json', '{}', folder);
  const r = await drive.saveBackup(makeData({ debts: [debt()] }), '2026-12-17', fake.fetch);
  assert.deepEqual(r.trashed, ['finance-backup-2026-12-10.json']);
  assert.equal(r.pruneError, null);
  const names = fake.live().filter((f) => f.parents.includes(folder) && drive.dateOfName(f.name)).map((f) => f.name).sort();
  assert.equal(names.length, 7);
  assert.equal(names[0], 'finance-backup-2026-12-11.json');
  assert.ok(!fake.files.get(other).trashed, 'このアプリの名前でないファイルは残す');
  assert.ok([...fake.files.values()].some((f) => f.trashed && f.name === 'finance-backup-2026-12-10.json'), '完全には消さず、ゴミ箱へ');
});

test('保存：古いものを消せなくても、保存はできたことにする（次の保存でまた試す）', async () => {
  drive.forgetToken();
  login();
  const fake = new FakeDrive();
  const folder = fake.addFolder();
  for (let d = 10; d <= 16; d++) fake.addFile(drive.fileNameOf(`2026-12-${d}`), '{}', folder);
  fake.fail = (method, url) => (method === 'PATCH' && url.includes('/drive/v3/files/') && !url.includes('/upload/') ? 500 : null);
  const r = await drive.saveBackup(makeData({ debts: [debt()] }), '2026-12-17', fake.fetch);
  assert.equal(r.name, 'finance-backup-2026-12-17.json');
  assert.deepEqual(r.trashed, []);
  assert.equal(r.pruneError.status, 500);
});

test('トークン切れ：トークンがなければ送らない。401 が返ったらトークンを捨てる', async () => {
  drive.forgetToken();
  const fake = new FakeDrive();
  await assert.rejects(drive.saveBackup(makeData({ debts: [debt()] }), '2026-12-18', fake.fetch), (e) => e.status === 401);
  assert.equal(fake.log.length, 0, 'トークンがなければ Drive に触れない');
  login('expired-on-server');
  await assert.rejects(drive.listBackups(fake.fetch), (e) => e.status === 401);
  assert.ok(!drive.hasToken(), '401 のあとはトークンを使わない');
  assert.equal(fake.log.length, 1);
});

test('一覧と読み込み：新しい順。フォルダーがなければ空。中身は readBackup を通して戻せる', async () => {
  drive.forgetToken();
  login();
  const fake = new FakeDrive();
  assert.deepEqual(await drive.listBackups(fake.fetch), [], 'フォルダーがまだない');
  drive.forgetToken();
  login();
  const data = makeData({ debts: [debt({ name: 'テストB社' })] });
  await drive.saveBackup(data, '2026-12-16', fake.fetch);
  await drive.saveBackup(data, '2026-12-18', fake.fetch);
  await drive.saveBackup(data, '2026-12-17', fake.fetch);
  const list = await drive.listBackups(fake.fetch);
  assert.deepEqual(list.map((f) => f.date), ['2026-12-18', '2026-12-17', '2026-12-16']);
  assert.ok(list[0].modifiedTime && list[0].size > 0);
  const text = await drive.loadBackup(list[1].id, fake.fetch);
  assert.equal(readBackup(text).data.debts[0].name, 'テストB社');
});
