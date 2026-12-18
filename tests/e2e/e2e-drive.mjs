// Drive 自動バックアップ（docs/drive-backup-design.md）の通しテスト。Google の認可画面と Drive API は、Playwright の route で偽物にする（本物には出ない）。
// Drive の偽物は tests/fake-drive.mjs（メモリの中だけ）。データは架空。
// 実行：npm run e2e（単独なら node tests/e2e/e2e-drive.mjs [スクリーンショットのフォルダー]）
// 確かめること：
//  A 設定の「Drive につなぐ」→ 認可（トークン方式・drive.file だけ・state）→ 戻る → # がすぐ消える → フォルダー「Finance バックアップ」に今日のファイル → トークンを保存しない
//  B つないでいて12時間以上：プランのホームに「Drive に保存」→ 押すと往復して保存。12時間未満なら出ない。ファイルの書き出しの案内は出さない
//  C 8日目の保存で一番古いものをゴミ箱へ（7個を残す）。トークンが生きていれば往復せずに保存・同じ日は上書き。Drive を切る
//  D 空で起動：「データがありません」のカード（借金の語なし）→ Drive から戻す → 一覧 → 選ぶ → 確認 → 戻る。空のデータは送らない。今はしない
//  E 拒否・始めた記録なし・関係ない #。データの保護（persisted）の表示。幅360で横にはみ出さない
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, PREFIX } from './serve.mjs';
import { tab } from './nav.mjs';
import { FakeDrive } from '../fake-drive.mjs';
import { makeData, debt, spend } from '../fixtures.mjs';
import { makeBackup, readBackup } from '../../js/storage.js';

const OUT = process.argv[2] || join(tmpdir(), 'kanzai-e2e', 'drive');
mkdirSync(OUT, { recursive: true });
const PORT = 8129;
const server = await startServer(PORT);
const BASE = `http://localhost:${PORT}${PREFIX}`;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
console.log(`スクリーンショット：${OUT}`);

const browser = await chromium.launch({ executablePath: CHROME });
const problems = [];
const step = (s) => console.log(`\n▶ ${s}`);
const ok = (cond, msg) => {
  if (!cond) throw new Error(`NG: ${msg}`);
  console.log(`  ✓ ${msg}`);
};
const FAKE_TOKEN = 'fake-token-e2e-0123456789';
// 時計：2026-12-18 10:00（日本時間）。今日のファイル名は finance-backup-2026-12-18.json
const NOW = new Date('2026-12-18T10:00:00+09:00');
const TODAY_FILE = 'finance-backup-2026-12-18.json';
const MARK = 'テスト用目印メモ';
const DEBT_WORDS = ['借', '返済', '完済', '上乗せ', '会社'];
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3600_000).toISOString();

/** 架空のデータ（会社1つ・出費1つ）。meta を足せる */
function sample(meta = {}) {
  const d = makeData({ debts: [debt({ name: 'テストA社', createdAt: '2026-11-01T00:00:00.000Z' })], spends: [spend({ date: '2026-12-10', amount: 1234, memo: MARK })] });
  d.meta = { ...d.meta, ...meta };
  return d;
}

/**
 * mode：'ok'（許可して戻る）・'deny'（拒否して戻る）・'needs'（画面を出さない認可〔prompt=none〕には interaction_required、ボタンからは許可）。data：最初に入れておく保存データ（null なら空のまま）
 * 認可画面への移動は log.auth に、Drive への呼び出しは fake.log に残る
 */
async function newPage({ mode = 'ok', data = null, fake = new FakeDrive({ token: FAKE_TOKEN }), viewport = { width: 393, height: 852 } } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
  await context.clock.setFixedTime(NOW);
  const log = { auth: [] };
  await context.route('https://accounts.google.com/**', async (route) => {
    const u = new URL(route.request().url());
    log.auth.push(u);
    const q = u.searchParams;
    const back =
      mode === 'deny'
        ? `${q.get('redirect_uri')}#error=access_denied&state=${encodeURIComponent(q.get('state'))}`
        : mode === 'needs' && q.get('prompt') === 'none'
          ? `${q.get('redirect_uri')}#error=interaction_required&state=${encodeURIComponent(q.get('state'))}`
          : `${q.get('redirect_uri')}#state=${encodeURIComponent(q.get('state'))}&access_token=${FAKE_TOKEN}&token_type=Bearer&expires_in=3599&scope=${encodeURIComponent(q.get('scope'))}`;
    await route.fulfill({ status: 302, headers: { location: back } });
  });
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PATCH, OPTIONS' };
  await context.route('https://www.googleapis.com/**', async (route) => {
    const r = route.request();
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const res = fake.handle(r.method(), r.url(), await r.allHeaders(), r.postDataBuffer()?.toString('utf8') || '');
    const body = res.body ?? JSON.stringify(res.json ?? {});
    return route.fulfill({ status: res.status, headers: { ...cors, 'content-type': res.body !== undefined ? 'application/octet-stream' : 'application/json' }, body });
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    // 401 などの応答はブラウザが console に出すことがある（テストでわざと起こすもの以外は問題にする）
    if (m.type() === 'error') problems.push(`${m.type()}: ${m.text()}`);
  });
  if (data) {
    await page.addInitScript((d) => {
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem('kanzai-navi:data', JSON.stringify(d));
        sessionStorage.setItem('seeded', '1');
      }
    }, data);
  }
  return { context, page, log, fake };
}

const toastText = (page) => page.locator('#toast').innerText();
const waitToast = (page, text) => page.waitForFunction((t) => document.querySelector('#toast')?.innerText.includes(t), text, { timeout: 10000 });
const stored = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('kanzai-navi:data') || 'null'));
async function open(page) {
  await page.goto(BASE);
  await page.waitForSelector('#app:not([hidden])');
}
async function openSettings(page) {
  await page.click('[data-action="open-settings"]');
  await page.waitForSelector('#settings-root');
}
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1 && [...document.querySelectorAll('#sheet .set-row, #view .card')].every((e) => e.scrollWidth <= e.clientWidth + 1));
/** node 側の条件を待つ（Drive の偽物への送信など） */
async function until(fn, label, ms = 10000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`NG: 待ちきれませんでした：${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}
const backupFiles = (fake) => fake.live().filter((f) => /^finance-backup-/.test(f.name));

try {
  step('A 設定の「Drive につなぐ」→ 往復 → フォルダーに今日のファイルを作る');
  {
    const { context, page, log, fake } = await newPage({ data: sample() });
    await open(page);
    await openSettings(page);
    const sec = page.locator('#settings-drive');
    ok((await sec.innerText()).includes('Google Drive に自動で保存') && (await sec.locator('.tag').first().innerText()).includes('オフ'), 'Drive の欄：自動で保存はオフ');
    ok((await page.locator('#drive-last').innerText()).includes('まだありません'), '最後に Drive へ保存：まだありません');
    ok((await page.locator('#persist-row').innerText()).includes('データの保護'), 'データの保護（persisted）の行がある');
    ok((await page.locator('[data-action="drive-test"]').count()) === 0, '試験ボタンはもうない');
    const btn = page.locator('#settings-drive [data-action="drive-connect"]');
    ok((await btn.boundingBox()).height >= 44, '「Drive につなぐ」の高さ 44px 以上');
    await page.locator('#settings-backup').screenshot({ path: join(OUT, '01-settings-drive-off.png') });
    await btn.click();
    await waitToast(page, 'Drive に保存しました');
    const t = await toastText(page);
    ok(t.includes(TODAY_FILE), `トースト：${t}`);

    ok(log.auth.length === 1, '認可画面へ1回だけ移った');
    const q = log.auth[0].searchParams;
    ok(log.auth[0].origin + log.auth[0].pathname === 'https://accounts.google.com/o/oauth2/v2/auth', '行き先は Google の認可画面');
    ok(q.get('response_type') === 'token' && q.get('scope') === 'https://www.googleapis.com/auth/drive.file', 'トークン方式・スコープは drive.file だけ');
    ok(q.get('redirect_uri') === BASE && (q.get('state') || '').length >= 20, `戻り先は ${BASE}・state は乱数`);
    ok(page.url() === BASE, `戻ったあと、URL から # が消えている（${page.url()}）`);
    const stores = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    ok(!stores.includes(FAKE_TOKEN), 'トークンは localStorage・sessionStorage にない');
    ok(!stores.includes('drive-state'), '使った state は捨てている');

    const folder = fake.live().find((f) => f.mimeType === 'application/vnd.google-apps.folder');
    ok(folder?.name === 'Finance バックアップ', 'Drive にフォルダー「Finance バックアップ」を作った');
    const files = backupFiles(fake);
    ok(files.length === 1 && files[0].name === TODAY_FILE && files[0].parents[0] === folder.id, `フォルダーの中に ${TODAY_FILE}`);
    const back = readBackup(files[0].content);
    ok(back.format === 3 && back.data.budget.spends[0].memo === MARK && back.data.debts[0].name === 'テストA社', '中身は format 3 のバックアップ（readBackup で読める）');
    ok(fake.log.every((c) => c.url.startsWith('https://www.googleapis.com/')), '送り先は www.googleapis.com だけ');
    const meta = (await stored(page)).meta;
    ok(meta.driveConnected === true && Date.parse(meta.lastDriveBackupAt) === NOW.getTime(), `保存した日時を meta.lastDriveBackupAt に（${meta.lastDriveBackupAt}）`);
    ok((await page.locator('.tabbar [aria-current="page"]').count()) === 1, '戻ったあと、いつもの家計の画面');

    // 設定を開き直すと、オン・最後に保存した日時
    await openSettings(page);
    ok((await page.locator('#settings-drive .tag').first().innerText()).includes('オン'), '自動で保存：オン');
    ok((await page.locator('#drive-last').innerText()).includes('2026年12月18日 10:00'), `最後に Drive へ保存：${await page.locator('#drive-last').innerText()}`);
    await page.locator('#settings-backup').screenshot({ path: join(OUT, '02-settings-drive-on.png') });

    // 「今すぐ Drive に保存」：トークンが生きているので往復しない。同じ日は上書き
    fake.clock += 60_000;
    await page.click('#settings-drive [data-action="drive-save"]');
    await until(() => fake.log.some((c) => c.method === 'PATCH' && c.url.includes('/upload/drive/v3/files/')), '上書きの送信');
    await page.waitForSelector('#settings-drive [data-action="drive-save"]');
    ok(log.auth.length === 1, 'トークンが生きている間は、Google の画面へ移らない');
    ok(backupFiles(fake).length === 1, '同じ日はファイルを増やさず上書き');
    ok(fake.log.some((c) => c.method === 'PATCH' && c.url.includes('/upload/drive/v3/files/')), '上書きは media の PATCH');

    // Drive を切る
    await page.click('#settings-drive [data-action="drive-disconnect"]');
    await page.waitForFunction(() => document.getElementById('modal').open);
    ok((await page.locator('#modal').innerText()).includes('消えずに残ります'), '確認：Drive のファイルは残る');
    await page.click('#modal [data-answer="yes"]');
    await page.waitForFunction(() => document.querySelector('#settings-drive [data-action="drive-connect"]'));
    ok((await stored(page)).meta.driveConnected === false, '切ると meta.driveConnected は false');
    ok(backupFiles(fake).length === 1, '切っても Drive のファイルは消さない');
    await context.close();
  }

  step('B 1日1回：その日はじめて開いたら、ボタンなしで自動に保存（画面を出さない認可）。2回目は移らない');
  {
    // 今日（12-18 の 8:00）に保存済み：何もしない。ファイルの書き出しの案内も出さない（会社は7日より前に作った・書き出しは一度もしていない）
    const { context, page, log, fake } = await newPage({ data: sample({ driveConnected: true, lastDriveBackupAt: hoursAgo(2) }) });
    await open(page);
    await page.waitForTimeout(500);
    ok(log.auth.length === 0 && fake.log.length === 0, '今日もう保存していれば、Google へ移らない');
    ok((await page.locator('#drive-save-card').count()) === 0, '「今月」に「Drive に保存」は出ない');
    await tab(page, 'home');
    await page.waitForSelector('.summary');
    ok((await page.locator('#drive-save-banner').count()) === 0, 'プランのホームにも出ない');
    ok((await page.locator('[data-action="export"]').count()) === 0, 'Drive につないでいるときは、ファイルの書き出しの案内を出さない');
    await context.close();
  }
  {
    const { context, page } = await newPage({ data: sample() });
    await open(page);
    await tab(page, 'home');
    await page.waitForSelector('.summary');
    ok((await page.locator('#drive-save-banner').count()) === 0 && (await page.locator('.banner [data-action="export"]').count()) === 1, '（比べ）つないでいなければ、今まで通りファイルの書き出しの案内');
    await context.close();
  }
  {
    // 前の日の 23:00 に保存（11時間前でも、日付が変わったので保存する）
    const { context, page, log, fake } = await newPage({ data: sample({ driveConnected: true, lastDriveBackupAt: hoursAgo(11) }) });
    await page.goto(BASE);
    await waitToast(page, 'Drive に保存しました');
    ok(log.auth.length === 1 && log.auth[0].searchParams.get('prompt') === 'none', '開いただけで、画面を出さない認可（prompt=none）へ1回');
    ok(page.url() === BASE, '戻ったあと、URL から # が消えている');
    ok(backupFiles(fake).map((f) => f.name).join() === TODAY_FILE, `今日のファイルを保存した（${TODAY_FILE}）`);
    ok(Date.parse((await stored(page)).meta.lastDriveBackupAt) === NOW.getTime(), '最後に保存した日時が今');
    ok((await page.evaluate(() => localStorage.getItem('kanzai-navi:drive-auto'))) === '2026-12-18', '自動を試した日を記録した');
    ok((await page.locator('#drive-save-card').count()) === 0, '保存できたので「Drive に保存」は出ない');
    await page.screenshot({ path: join(OUT, '03-auto-saved.png') });
    await page.reload();
    await page.waitForSelector('#app:not([hidden])');
    await page.waitForTimeout(500);
    ok(log.auth.length === 1, '同じ日にもう一度開いても、Google へは移らない');
    await context.close();
  }

  step('B1 開いたまま日付が変わって、画面に戻った：入力の途中なら移らない。そうでなければ自動で保存');
  {
    const { context, page, log, fake } = await newPage({ data: sample({ driveConnected: true, lastDriveBackupAt: hoursAgo(2) }) });
    await open(page);
    const resume = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await context.clock.setFixedTime(new Date('2026-12-19T09:00:00+09:00'));
    // シート（設定）を開いたまま戻った：移らない
    await openSettings(page);
    await resume();
    await page.waitForTimeout(1500);
    ok(log.auth.length === 0, '入力の途中（シートが開いている）なら、日付が変わっても Google へ移らない');
    await page.click('[data-action="close-sheet"]');
    await page.waitForFunction(() => !document.getElementById('sheet').open);
    await resume();
    await waitToast(page, 'Drive に保存しました');
    ok(log.auth.length === 1 && log.auth[0].searchParams.get('prompt') === 'none', '戻ったとき、自動の認可へ1回');
    ok(backupFiles(fake).some((f) => f.name === 'finance-backup-2026-12-19.json'), '次の日のファイルを保存した');
    await context.close();
  }

  step('B2 自動で Google の画面が要ると返ってきた：知らせずに「今月」とプランのホームに「Drive に保存」。同じ日は自動で移らない');
  {
    const { context, page, log, fake } = await newPage({ mode: 'needs', data: sample({ driveConnected: true, lastDriveBackupAt: hoursAgo(13) }) });
    await page.goto(BASE);
    const card = page.locator('#drive-save-card');
    await card.waitFor({ timeout: 10000 });
    ok(log.auth.length === 1 && log.auth[0].searchParams.get('prompt') === 'none', '自動の認可（prompt=none）へ1回');
    ok(!(await toastText(page)).includes('Drive：'), 'エラーのトーストは出さない');
    ok(fake.log.length === 0, 'Drive には送っていない');
    const cardText = await card.innerText();
    ok(cardText.includes('今日の Finance のバックアップがまだです') && cardText.includes('2026年12月17日 21:00'), `「今月」のカード：${cardText.replace(/\s+/g, ' ')}`);
    ok(DEBT_WORDS.every((w) => !cardText.includes(w)), 'カードに借金の語が出ない');
    ok((await card.locator('[data-action="drive-save"]').boundingBox()).height >= 36, 'ボタンが押せる大きさ');
    await page.screenshot({ path: join(OUT, '04-month-save-card.png') });
    await page.reload();
    await page.waitForSelector('#drive-save-card');
    await page.waitForTimeout(500);
    ok(log.auth.length === 1, '読み直しても、同じ日は自動で移らない（くり返し防止）');
    await tab(page, 'home');
    const banner = page.locator('#drive-save-banner');
    await banner.waitFor();
    ok((await banner.innerText()).includes('Drive に保存'), 'プランのホームにも「Drive に保存」');
    await banner.screenshot({ path: join(OUT, '05-home-banner.png') });
    await tab(page, 'month');
    await page.click('#drive-save-card [data-action="drive-save"]');
    await waitToast(page, 'Drive に保存しました');
    ok(log.auth.length === 2 && !log.auth[1].searchParams.has('prompt'), 'ボタンからは、Google の画面を出す認可（prompt なし）');
    ok(backupFiles(fake).length === 1, 'Drive に保存した');
    ok((await page.locator('#drive-save-card').count()) === 0, '保存したらカードは消える');
    await context.close();
  }

  step('B3 「出費を記録」（?open=spend）から開いたときは、その起動では自動で移らない。圏外のときはボタン');
  {
    const { context, page, log } = await newPage({ data: sample({ driveConnected: true, lastDriveBackupAt: hoursAgo(13) }) });
    await page.goto(`${BASE}?open=spend`);
    await page.waitForSelector('#app:not([hidden])');
    await page.waitForTimeout(800);
    ok(log.auth.length === 0, '?open=spend の起動では Google へ移らない（出費の記録を開く意図を消さない）');
    ok((await page.evaluate(() => localStorage.getItem('kanzai-navi:drive-auto'))) === null, '自動を試した記録もつけない（次に開いたときに自動）');
    await context.close();
  }
  {
    const { context, page, log } = await newPage({ data: sample({ driveConnected: true, lastDriveBackupAt: hoursAgo(13) }) });
    await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false }));
    await page.goto(BASE);
    const card = page.locator('#drive-save-card');
    await card.waitFor();
    ok(log.auth.length === 0, '圏外では自動で移らない');
    ok((await card.innerText()).includes('圏外のようです'), '「今月」に「Drive に保存」（圏外のようです）');
    await context.close();
  }

  step('C 8日目の保存：一番古いものをゴミ箱へ（直近7個を残す）。このアプリのものでないファイルには触れない');
  {
    const fake = new FakeDrive({ token: FAKE_TOKEN });
    const folder = fake.addFolder();
    for (let d = 11; d <= 17; d++) fake.addFile(`finance-backup-2026-12-${d}.json`, '{}', folder);
    fake.addFile('finance-connect-test.json', '{}', folder);
    const { context, page } = await newPage({ data: sample({ driveConnected: true, lastDriveBackupAt: hoursAgo(20) }), fake });
    await page.goto(BASE);
    await waitToast(page, 'Drive に保存しました');
    const names = backupFiles(fake).map((f) => f.name).sort();
    ok(names.length === 7 && names[0] === 'finance-backup-2026-12-12.json' && names[6] === TODAY_FILE, `残ったのは 12-12〜12-18 の7個（${names.length}個）`);
    const trashed = [...fake.files.values()].filter((f) => f.trashed).map((f) => f.name);
    ok(trashed.length === 1 && trashed[0] === 'finance-backup-2026-12-11.json', '12-11 だけを Drive のゴミ箱へ（完全には消さない）');
    ok(fake.live().some((f) => f.name === 'finance-connect-test.json'), 'このアプリの名前でないファイルは残す');
    ok(fake.live().filter((f) => f.mimeType === 'application/vnd.google-apps.folder').length === 1, 'フォルダーは作り直さない');
    await context.close();
  }

  step('D 空で起動：「データがありません」→ Drive のバックアップから戻す');
  {
    const fake = new FakeDrive({ token: FAKE_TOKEN });
    const folder = fake.addFolder();
    const older = sample();
    older.budget.spends[0].amount = 999;
    const newer = sample();
    newer.debts[0].name = 'テストB社';
    // 書き出した日時は今日の 8:00 にしておく（戻したあと読み直しても、今日は保存済みとみなして自動で移らない）
    const asOf = (d) => JSON.stringify({ ...JSON.parse(makeBackup(d)), exportedAt: hoursAgo(2) });
    fake.addFile('finance-backup-2026-12-16.json', asOf(older), folder);
    fake.addFile('finance-backup-2026-12-17.json', asOf(newer), folder);
    const { context, page, log } = await newPage({ fake });
    await open(page);
    const card = page.locator('#drive-restore-card');
    await card.waitFor();
    const cardText = await card.innerText();
    ok(cardText.includes('データがありません') && cardText.includes('Drive のバックアップから戻しますか？'), '今月の一番上に「データがありません。Drive のバックアップから戻しますか？」');
    ok(DEBT_WORDS.every((w) => !cardText.includes(w)), 'カードに借金の語が出ない');
    ok((await card.locator('[data-action="drive-restore"]').boundingBox()).height >= 44, 'ボタンの高さ 44px 以上');
    await page.screenshot({ path: join(OUT, '06-empty-card.png') });
    await card.locator('[data-action="drive-restore"]').click();
    await page.waitForSelector('#drive-restore-root');
    ok(log.auth.length === 1, '戻すために Google の画面へ1回');
    ok(!fake.log.some((c) => c.method !== 'GET'), '空のデータは送らない（読むだけ）');
    const picks = page.locator('[data-action="drive-restore-pick"]');
    ok((await picks.count()) === 2, '一覧に2つ');
    ok((await picks.nth(0).innerText()).includes('2026年12月17日') && (await picks.nth(1).innerText()).includes('2026年12月16日'), '新しい順');
    const sheetText = await page.locator('#sheet').innerText();
    ok(DEBT_WORDS.every((w) => !sheetText.includes(w)), '一覧のシートに借金の語が出ない');
    await page.screenshot({ path: join(OUT, '07-restore-list.png') });
    await picks.nth(0).click();
    await page.waitForFunction(() => document.getElementById('modal').open);
    const confirmText = await page.locator('#modal').innerText();
    ok(confirmText.includes('2026年12月17日のバックアップです') && DEBT_WORDS.every((w) => !confirmText.includes(w)), `確認（借金の語なし）：${confirmText.replace(/\s+/g, ' ')}`);
    await page.click('#modal [data-answer="yes"]');
    await waitToast(page, 'Drive のバックアップから戻しました');
    const d = await stored(page);
    ok(d.debts[0].name === 'テストB社' && d.budget.spends[0].memo === MARK, '選んだ日のデータに戻った（保存もされた）');
    ok(d.meta.driveConnected === true, '戻したあとは、つないでいる扱い');
    ok((await page.locator('#drive-restore-card').count()) === 0, 'カードは消えた');
    ok(!fake.log.some((c) => c.method !== 'GET'), '戻すだけでは Drive に書かない');
    await page.reload();
    await page.waitForSelector('#app:not([hidden])');
    ok((await stored(page)).debts.length === 1 && (await page.locator('#drive-restore-card').count()) === 0, '読み直しても戻したまま');
    await context.close();
  }
  {
    const { context, page } = await newPage();
    await open(page);
    await page.click('#drive-restore-card [data-action="drive-restore-dismiss"]');
    ok((await page.locator('#drive-restore-card').count()) === 0, '「今はしない」で消える');
    await page.reload();
    await page.waitForSelector('#app:not([hidden])');
    ok((await page.locator('#drive-restore-card').count()) === 0, '読み直しても出ない');
    await context.close();
  }
  {
    // Drive にまだ何もない
    const { context, page } = await newPage();
    await open(page);
    await page.click('#drive-restore-card [data-action="drive-restore"]');
    await page.waitForFunction(() => document.getElementById('modal').open, null, { timeout: 10000 });
    ok((await page.locator('#modal').innerText()).includes('Drive にバックアップがありません'), 'Drive に何もないときは、そう知らせる');
    await context.close();
  }
  {
    // つないで戻ったが、データが空：送らない
    const { context, page, fake } = await newPage({ data: makeData() });
    await open(page);
    await openSettings(page);
    await page.click('#settings-drive [data-action="drive-connect"]');
    await waitToast(page, 'データが空なので、まだ保存していません');
    ok(fake.log.length === 0, 'データが空なら Drive に何も送らない');
    await context.close();
  }

  step('E 拒否・始めた記録なし・関係ない #・幅360');
  {
    const { context, page, fake } = await newPage({ mode: 'deny', data: sample() });
    await open(page);
    await openSettings(page);
    await page.click('#settings-drive [data-action="drive-connect"]');
    await waitToast(page, 'Drive：');
    ok((await toastText(page)).includes('Google の画面で許可されませんでした'), `拒否：${await toastText(page)}`);
    ok(fake.log.length === 0 && new URL(page.url()).hash === '', 'Drive には送らず、# も消えた');
    ok((await stored(page)).meta.driveConnected === false, 'つないだことにしない');
    await context.close();
  }
  {
    const { context, page, fake } = await newPage({ data: sample() });
    await page.goto(`${BASE}#state=abcdef&access_token=${FAKE_TOKEN}&expires_in=3599`);
    await waitToast(page, 'Drive：');
    ok((await toastText(page)).includes('始めたときの記録が見つかりませんでした'), `記録なし：${await toastText(page)}`);
    ok(fake.log.length === 0 && new URL(page.url()).hash === '', 'Drive には送らず、# も消えた');
    await context.close();
  }
  {
    const { context, page } = await newPage({ data: sample() });
    await page.goto(`${BASE}#top`);
    await page.waitForSelector('#app:not([hidden])');
    await page.waitForTimeout(300);
    ok(new URL(page.url()).hash === '#top', '関係ない # はそのまま');
    ok(!(await toastText(page)).includes('Drive'), 'Drive のトーストは出ない');
    await context.close();
  }
  {
    const { context, page } = await newPage({ data: sample({ driveConnected: true, lastDriveBackupAt: hoursAgo(2) }), viewport: { width: 360, height: 800 } });
    await open(page);
    await openSettings(page);
    await page.locator('#settings-drive').scrollIntoViewIfNeeded();
    ok(await noOverflow(page), '幅360：設定の Drive の欄が横にはみ出さない');
    await page.screenshot({ path: join(OUT, '08-w360-settings.png') });
    await context.close();
  }
  {
    const { context, page } = await newPage({ viewport: { width: 360, height: 800 } });
    await open(page);
    await page.waitForSelector('#drive-restore-card');
    ok(await noOverflow(page), '幅360：空のカードが横にはみ出さない');
    await context.close();
  }

  ok(problems.length === 0, `コンソールのエラーなし${problems.length ? `：${problems.join(' / ')}` : ''}`);
  console.log('\nDrive 自動バックアップの通しテスト：すべて OK');
} finally {
  await browser.close();
  server.close();
}
