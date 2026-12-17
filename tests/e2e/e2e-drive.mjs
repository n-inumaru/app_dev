// Drive バックアップ（フェーズ0：認可の試作）の通しテスト。Google の認可画面と Drive API は、Playwright の route で偽物にする（本物には出ない）
// 実行：npm run e2e（単独なら node tests/e2e/e2e-drive.mjs [スクリーンショットのフォルダー]）
// 確かめること：設定の「Drive につなぐ（試験）」→ 認可画面（トークン方式・drive.file だけ・state）→ アプリに戻る → # がすぐ消える →
// Drive にテスト用のファイル（実データなし）→ トースト。拒否・state なしのときのトースト。トークンを保存領域に置かないこと。CSP で googleapis に出られること
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, PREFIX } from './serve.mjs';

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
// 架空の家計データ（Drive に送られないことを確かめるための目印）
const MARK = 'テスト用目印カテゴリ';
const DATA = {
  version: 1,
  debts: [],
  records: [],
  plan: { lumpSum: 0, monthlyExtra: 0 },
  budget: { spends: [{ id: 's1', date: '2026-12-01', amount: 1234, category: MARK, memo: '', createdAt: '2026-12-01T00:00:00.000Z' }] },
  meta: {},
};

/**
 * mode：'ok'（許可して戻る）・'deny'（拒否して戻る）
 * 認可画面への移動・Drive への送信を記録する
 */
async function newPage(mode) {
  const context = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ja-JP', timezoneId: 'Asia/Tokyo' });
  const log = { auth: [], drive: [] };
  await context.route('https://accounts.google.com/**', async (route) => {
    const u = new URL(route.request().url());
    log.auth.push(u);
    const q = u.searchParams;
    const back =
      mode === 'deny'
        ? `${q.get('redirect_uri')}#error=access_denied&state=${encodeURIComponent(q.get('state'))}`
        : `${q.get('redirect_uri')}#state=${encodeURIComponent(q.get('state'))}&access_token=${FAKE_TOKEN}&token_type=Bearer&expires_in=3599&scope=${encodeURIComponent(q.get('scope'))}`;
    await route.fulfill({ status: 302, headers: { location: back } });
  });
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'POST, GET, OPTIONS' };
  await context.route('https://www.googleapis.com/**', async (route) => {
    const r = route.request();
    if (r.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    log.drive.push({ url: r.url(), method: r.method(), headers: await r.allHeaders(), body: r.postData() || '' });
    return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify({ id: 'file-e2e', name: 'finance-connect-test.json' }) });
  });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(`${m.type()}: ${m.text()}`);
  });
  await page.addInitScript((d) => {
    if (!localStorage.getItem('kanzai-navi:data')) localStorage.setItem('kanzai-navi:data', JSON.stringify(d));
  }, DATA);
  return { context, page, log };
}

const toastText = (page) => page.locator('#toast').innerText();
async function openDriveTest(page) {
  await page.goto(BASE);
  await page.waitForSelector('#app:not([hidden])');
  await page.click('[data-action="open-settings"]');
  await page.waitForSelector('#settings-backup [data-action="drive-test"]');
}

try {
  step('許可して戻る：Drive にテスト用のファイルを作る');
  {
    const { context, page, log } = await newPage('ok');
    await openDriveTest(page);
    const btn = page.locator('#settings-backup [data-action="drive-test"]');
    ok((await btn.innerText()).includes('Drive につなぐ（試験）'), 'バックアップの欄に「Drive につなぐ（試験）」');
    ok((await btn.boundingBox()).height >= 44, 'ボタンの高さ 44px 以上');
    await page.locator('#settings-backup').screenshot({ path: join(OUT, '01-settings-backup.png') });
    await btn.click();
    await page.waitForFunction(() => document.querySelector('#toast')?.innerText.includes('を作りました'), null, { timeout: 10000 });
    const t = await toastText(page);
    ok(t.includes('Drive にテスト用のファイル「finance-connect-test.json」を作りました'), `トースト：${t}`);
    ok(t.includes('ブラウザのタブで戻りました'), 'どこで戻ったかも出る（テストはブラウザのタブ）');
    await page.screenshot({ path: join(OUT, '02-toast-ok.png') });

    ok(log.auth.length === 1, '認可画面へ1回だけ移った');
    const q = log.auth[0].searchParams;
    ok(log.auth[0].origin + log.auth[0].pathname === 'https://accounts.google.com/o/oauth2/v2/auth', '行き先は Google の認可画面');
    ok(q.get('response_type') === 'token', 'response_type=token');
    ok(q.get('scope') === 'https://www.googleapis.com/auth/drive.file', 'スコープは drive.file だけ');
    ok(q.get('redirect_uri') === BASE, `戻り先は ${BASE}`);
    ok((q.get('state') || '').length >= 20, 'state は乱数');

    const url = new URL(page.url());
    ok(url.hash === '' && url.href === BASE, `戻ったあと、URL から # が消えている（${page.url()}）`);
    const stores = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    ok(!stores.includes(FAKE_TOKEN), 'トークンは localStorage・sessionStorage にない');
    ok(!stores.includes('drive-state'), '使った state は捨てている');

    ok(log.drive.length === 1, 'Drive への送信は1回');
    const d = log.drive[0];
    ok(d.method === 'POST' && d.url.startsWith('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart'), 'ファイルの作成（multipart）');
    ok(d.headers.authorization === `Bearer ${FAKE_TOKEN}`, 'Bearer トークンで送る');
    ok(d.body.includes('finance-connect-test.json') && d.body.includes('connect-test'), '送ったのはテスト用の中身');
    ok(!d.body.includes(MARK) && !d.body.includes('1234'), '家計のデータは送っていない');
    ok((await page.locator('#app').isVisible()) && (await page.locator('.tabbar [aria-current="page"]').count()) === 1, '戻ったあと、いつもの家計の画面');
    await context.close();
  }

  step('拒否して戻る：Drive には送らず、理由をトーストで出す');
  {
    const { context, page, log } = await newPage('deny');
    await openDriveTest(page);
    await page.click('#settings-backup [data-action="drive-test"]');
    await page.waitForFunction(() => document.querySelector('#toast')?.innerText.includes('Drive の試験'), null, { timeout: 10000 });
    const t = await toastText(page);
    ok(t.includes('Google の画面で許可されませんでした'), `トースト：${t}`);
    ok(log.drive.length === 0, 'Drive には送っていない');
    ok(new URL(page.url()).hash === '', 'URL から # が消えている');
    await context.close();
  }

  step('始めた記録がないまま戻ってきた（別の画面で開いたとき）：送らずに知らせる');
  {
    const { context, page, log } = await newPage('ok');
    await page.goto(`${BASE}#state=abcdef&access_token=${FAKE_TOKEN}&expires_in=3599`);
    await page.waitForFunction(() => document.querySelector('#toast')?.innerText.includes('Drive の試験'), null, { timeout: 10000 });
    const t = await toastText(page);
    ok(t.includes('始めたときの記録が見つかりませんでした'), `トースト：${t}`);
    ok(log.drive.length === 0, 'Drive には送っていない');
    ok(new URL(page.url()).hash === '', 'URL から # が消えている');
    await context.close();
  }

  step('関係のない # は触らない');
  {
    const { context, page } = await newPage('ok');
    await page.goto(`${BASE}#top`);
    await page.waitForSelector('#app:not([hidden])');
    await page.waitForTimeout(300);
    ok(new URL(page.url()).hash === '#top', '# はそのまま');
    ok(!(await toastText(page)).includes('Drive'), 'Drive のトーストは出ない');
    await context.close();
  }

  ok(problems.length === 0, `コンソールのエラーなし${problems.length ? `：${problems.join(' / ')}` : ''}`);
  console.log('\nDrive（フェーズ0）の通しテスト：すべて OK');
} finally {
  await browser.close();
  server.close();
}
