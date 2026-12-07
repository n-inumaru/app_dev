// 強化（習慣づくり）フェーズ2の通しテスト：1タップの記録・取り消し・記録し忘れのお知らせ（アプリの中）・?open=spend
// 実行：npm run e2e（単独なら node tests/e2e/e2e-habit.mjs [スクリーンショットのフォルダー]）
// 「今日」は 2026-12-20（日）の10時に固定する（時間の判定のテストは 19:59・20:00・21:00 も使う）。
//   給料日15日・前倒しあり：今の期間 12月15日〜2027年1月14日（31日間。今日を含む残り26日）
//   前の期間 11月13日〜12月14日（11/15 が日曜なので前倒し）、その前 10月15日〜11月12日
// 保存データは localStorage に直接入れる（架空のデータだけ）。数字は、テスト側で手計算した答えと照らし合わせる。
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, PREFIX } from './serve.mjs';

const OUT = process.argv[2] || join(tmpdir(), 'kanzai-e2e', 'habit');
mkdirSync(OUT, { recursive: true });
const PORT = 8128;
const server = await startServer(PORT);
const BASE = `http://localhost:${PORT}${PREFIX}`;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const at = (hhmm) => new Date(`2026-12-20T${hhmm}:00+09:00`);
const NOW = at('10:00');
console.log(`スクリーンショット：${OUT}`);

const browser = await chromium.launch({ executablePath: CHROME });
const problems = [];

async function newPage({ now = NOW, ...opts } = {}) {
  const context = await browser.newContext({
    viewport: { width: 393, height: 852 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'ja-JP',
    timezoneId: 'Asia/Tokyo',
    ...opts,
  });
  await context.clock.setFixedTime(now);
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`${m.type()}: ${m.text()}`);
  });
  return { context, page };
}

let n = 0;
const shot = async (name, p, full = true) => {
  n += 1;
  await p.waitForTimeout(350);
  await p.screenshot({ path: `${OUT}/${String(n).padStart(2, '0')}-${name}.png`, fullPage: full });
};
const step = (s) => console.log(`\n▶ ${s}`);
const ok = (cond, msg) => {
  if (!cond) throw new Error(`NG: ${msg}`);
  console.log(`  ✓ ${msg}`);
};
const noOverflow = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
/** 「−46,697円」「3,803円」→ 数字（マイナスは U+2212 の「−」） */
const yenNum = (s) => {
  const v = Number(s.replace(/[^\d]/g, ''));
  return /[−-]/.test(s) ? -v : v;
};

// ---------------------------------------------------------------
// 保存データ（架空）。収入 25万 − 家賃 7万 ＝ 毎期 18万円（自由に使える額）。借入なし。
// ---------------------------------------------------------------
const DATA_KEY = 'kanzai-navi:data';
const T0 = '2026-11-01T00:00:00.000Z';
const sp = (id, date, amount, category = '', memo = '') => ({ id, date, amount, category, memo, createdAt: T0 });
const QUICK = [
  { id: 'q-1', label: 'テストコンビニ', amount: 500, category: 'food' },
  { id: 'q-2', label: 'テスト飲み物', amount: 150, category: 'food' },
  { id: 'q-3', label: 'テスト夕飯', amount: null, category: 'food' },
  { id: 'q-4', label: 'テスト飲み会', amount: 4000, category: 'social' },
];

function baseData({ quick = QUICK, spends } = {}) {
  return {
    version: 1,
    debts: [],
    records: [],
    plan: { lumpSum: 0, monthlyExtra: 0 },
    budget: {
      settings: { payday: 15, shiftEarly: true, savings: { mode: 'amount', value: 0 }, since: '2026-10-01' },
      incomes: [{ id: 'inc-1', name: 'テスト給料', kind: 'monthly', amount: 250000, months: [], day: 1, enabled: true, createdAt: T0, updatedAt: T0 }],
      fixed: [
        { id: 'fix-1', name: 'テスト家賃', category: 'housing', kind: 'monthly', amount: 70000, every: 12, dueMonth: 1, dueDay: 1, mode: 'lump', uses: { by: 'weekdays', days: [1, 2, 3, 4, 5], skipHolidays: true, count: 0 }, enabled: true, createdAt: T0, updatedAt: T0 },
      ],
      entries: [],
      overrides: {},
      spends: spends ?? [
        sp('s-p1', '2026-11-20', 5000, 'food', 'テスト食材'), // 前の期間（11/13〜12/14）
        sp('s-p2', '2026-12-10', 8000, 'fun', 'テスト娯楽'), // 前の期間
        sp('s-1', '2026-12-16', 3000, 'daily', 'テスト日用品'), // 今の期間。今日（12/20）より前
        sp('s-2', '2026-12-18', 2000, 'food', 'テスト昼食'),
      ],
      snapshots: {},
      quick,
      zeroDays: [],
    },
    habit: { since: '2026-12-01' }, // 数え始めは 12/1（昨日 12/19 は、これより後）
    meta: { createdAt: T0, updatedAt: T0, lastBackupAt: null },
  };
}

async function openApp(p, data, { tab = 'budget', sub = 'month', url = BASE, waitToday = true } = {}) {
  await p.addInitScript(
    ({ key, json, tab, sub }) => {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, json);
      localStorage.setItem('kanzai-navi:tab', tab);
      localStorage.setItem('kanzai-navi:budget-tab', sub);
    },
    { key: DATA_KEY, json: JSON.stringify(data), tab, sub },
  );
  await p.goto(url);
  if (waitToday) {
    await p.waitForSelector('#app:not([hidden])');
    await p.waitForSelector('#today-card');
  }
}

const mk = (p) => ({
  stored: () => p.evaluate((k) => JSON.parse(localStorage.getItem(k)), DATA_KEY),
  text: (sel) => p.locator(sel).first().innerText(),
  sheetOpen: () => p.waitForFunction(() => document.getElementById('sheet').open),
  sheetClosed: () => p.waitForFunction(() => !document.getElementById('sheet').open),
  answer: async (yes) => {
    await p.waitForFunction(() => document.getElementById('modal').open);
    await p.click(`#modal [data-answer="${yes ? 'yes' : 'no'}"]`);
    await p.waitForFunction(() => !document.getElementById('modal').open);
  },
  statValue: async (label) =>
    (await p.locator('.today-card .stat').filter({ has: p.locator('.stat-label', { hasText: new RegExp(`^${label}$`) }) }).locator('.stat-value').innerText()).replace(/\s/g, ''),
  toastText: () => p.locator('#toast').innerText(),
  todayLeft: async () => yenNum(await p.locator('#today-left').innerText()),
  qkBtn: (label) => p.locator('.qk-btn', { hasText: label }),
  /** 今日のカードの、ボタンごとの「×回数」（なければ 0） */
  count: async (label) => {
    const t = await p.locator('.qk-btn', { hasText: label }).locator('.qk-count').allInnerTexts();
    return t.length ? Number(t[0].replace(/\D/g, '')) : 0;
  },
  snap: async (key) => (await p.evaluate((k) => JSON.parse(localStorage.getItem(k)), DATA_KEY)).budget.snapshots[key],
  typePin: async (scope, pin) => {
    for (const d of pin) await p.click(`${scope} [data-key="${d}"]`);
  },
});

// ===============================================================
// A. 今月の画面：1タップの記録・取り消し・数字・履歴の同期
// ===============================================================
const A = await newPage();
const a = mk(A.page);
const page = A.page;
await openApp(page, baseData());

step('起動：今日のカード（今日 12/20。残り26日）と、1タップのボタン');
{
  const s = await a.stored();
  ok(s.habit.since === '2026-12-01', '連続の数え始め（habit.since）は、入っている値（12/1）のまま');
  ok(['2026-10-15', '2026-11-13'].every((k) => s.budget.snapshots[k]), `前の期間の履歴が作られている（${Object.keys(s.budget.snapshots).join('・')}）`);
  const p1 = s.budget.snapshots['2026-11-13'];
  ok(p1.spent === 13000 && p1.leftover === 167000, `11/13〜12/14 の履歴：使った額 ${p1.spent}（5,000＋8,000）・余り ${p1.leftover}`);
}
ok((await a.text('.pnav-range')) === '12月15日〜1月14日', '期間は 12月15日〜1月14日');
// 今日の目安＝floor((180,000 − 今日より前の 3,000＋2,000) ÷ 残り26日)＝floor(6730.8)＝6,730。今日はまだ出費なし
ok((await a.todayLeft()) === 6730, '今日あと：6,730円');
ok((await a.statValue('残り日数')) === '26日', '残り日数：26日');
ok((await a.statValue('明日以降の1日あたり')) === '7,000円', '明日以降の1日あたり：7,000円（175,000 ÷ 25）');
{
  const names = await page.locator('.qk-btn .qk-name').allInnerTexts();
  ok(names.join('/') === 'テストコンビニ/テスト飲み物/テスト夕飯/テスト飲み会', `1タップのボタン4つ：${names.join('/')}`);
  const subs = await page.locator('.qk-btn .qk-sub').allInnerTexts();
  ok(subs.join('/') === '500円/150円/金額を入れて記録/4,000円', `金額つきは金額、空のボタンは「金額を入れて記録」：${subs.join('/')}`);
  const r = await page.locator('.qk-btn').evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((b) => ({ x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) })));
  ok(r[0].y === r[1].y && r[2].y === r[3].y && r[2].y > r[0].y && r[1].x > r[0].x, `2列に並ぶ：${r.map((b) => `(${b.x},${b.y})`).join(' ')}`);
  ok(r.every((b) => b.h >= 44 && b.w >= 44), `ボタンは44px以上：高さ${r[0].h}・幅${r[0].w}`);
  const g = await page.evaluate(() => ({ today: document.querySelector('#today-left').getBoundingClientRect().bottom, btn: document.querySelector('.qk-btn').getBoundingClientRect().top, stats: document.querySelector('.today-card .stats').getBoundingClientRect().top, vh: innerHeight }));
  ok(g.btn > g.today && g.btn < g.stats && g.btn < g.vh, `「今日あと」のすぐ下にボタン、その下に使った額など（${Math.round(g.today)} < ${Math.round(g.btn)} < ${Math.round(g.stats)}。画面の高さ ${g.vh}）`);
}
ok((await a.text('.qk-more')).replace(/\s/g, '') === 'ほかの出費ボタンを編集', '「ほかの出費」と「ボタンを編集」');
ok((await a.text('.qk > .hint')).includes('金額を入れると、押すだけで記録できます'), '一言：金額を入れると、押すだけで記録できます');
ok((await a.text('#qk-status')).includes('今日はまだ記録がありません') && (await a.text('#qk-status')).includes('今日は使っていない'), '「今日はまだ記録がありません」と「今日は使っていない」');
ok((await page.locator('#qk-status.is-late').count()) === 0, '10時なので、目立たせない（20時以降だけ）');
{
  const ask = await page.evaluate(() => ({ ask: document.querySelector('#qk-ask')?.getBoundingClientRect().top ?? null, today: document.querySelector('#today-card').getBoundingClientRect().top }));
  ok(ask.ask !== null && ask.ask < ask.today, '「昨日の出費は？」のカードが、今日のカードの上にある');
  ok((await a.text('#qk-ask .card-title')) === '昨日（12月19日）の出費は？', `見出し：${await a.text('#qk-ask .card-title')}`);
  ok((await a.text('#qk-ask')).includes('記録する') && (await a.text('#qk-ask')).includes('0円だった') && (await a.text('#qk-ask')).includes('閉じる'), '記録する・0円だった・閉じる');
}
await shot('w393-light-month', page);

step('1タップ：金額つきのボタンは、押すだけで今日の日付で記録する。5秒間、取り消せる');
await a.qkBtn('テストコンビニ').click();
{
  const s = await a.stored();
  const rec = s.budget.spends.filter((x) => x.memo === 'テストコンビニ');
  ok(rec.length === 1 && rec[0].date === '2026-12-20' && rec[0].amount === 500 && rec[0].category === 'food', '今日の日付・500円・食費・メモ＝ボタンの名前で、1件記録された');
  ok((await a.toastText()).includes('テストコンビニ 500円を記録しました'), `トースト：${(await a.toastText()).replace(/\s+/g, ' ')}`);
  ok((await page.locator('#toast .toast-btn').innerText()) === '取り消す', 'トーストに「取り消す」ボタン');
  const b = await page.locator('#toast .toast-btn').boundingBox();
  ok(b.height >= 44 && b.width >= 44, `「取り消す」は44px以上：${Math.round(b.width)}×${Math.round(b.height)}`);
}
ok((await a.count('テストコンビニ')) === 1, 'ボタンに今日の回数「×1」');
ok((await a.todayLeft()) === 6230, '今日あと：6,230円（6,730 − 500）');
ok((await a.statValue('明日以降の1日あたり')) === '6,980円', '明日以降の1日あたり：6,980円（174,500 ÷ 25）');
ok((await a.statValue('使った額')) === '5,500円', '使った額：5,500円');
ok((await page.locator('#qk-status').count()) === 0, '記録があるので、「今日はまだ記録がありません」は消える');
ok((await page.locator('#qk-ask').count()) === 1, '昨日の記録はまだないので、昨日のカードは残る');
// 連打：止めない（2回押したら2件）
await a.qkBtn('テストコンビニ').click();
ok((await a.count('テストコンビニ')) === 2 && (await a.todayLeft()) === 5730, '続けて押すと2件（×2）。今日あと 5,730円');
// 取り消す：直前の1件が消える
await page.click('#toast .toast-btn');
{
  const s = await a.stored();
  ok(s.budget.spends.filter((x) => x.memo === 'テストコンビニ').length === 1, '「取り消す」で、押した1件だけが消える');
  ok((await a.count('テストコンビニ')) === 1 && (await a.todayLeft()) === 6230, 'ボタンは×1、今日あと 6,230円に戻る');
  ok((await a.toastText()) === '取り消しました', `トースト：${await a.toastText()}`);
  ok((await page.locator('#toast .toast-btn').count()) === 0, '取り消しのお知らせには、ボタンを付けない');
}

step('5秒たつと、トーストのボタンは消える（取り消せるのは5秒間）');
await a.qkBtn('テスト飲み物').click();
await page.waitForSelector('#toast.show .toast-btn');
ok(true, '押した直後は「取り消す」が出ている');
await page.waitForTimeout(3800);
ok((await page.locator('#toast.show .toast-btn').count()) === 1, '約4秒後も、まだ取り消せる');
await page.waitForTimeout(1800);
ok((await page.locator('#toast.show').count()) === 0, '約5.6秒後には、トーストが消えている');
ok((await a.todayLeft()) === 6080 && (await a.count('テスト飲み物')) === 1, '飲み物 150円は記録されたまま：今日あと 6,080円（6,730 − 500 − 150）');

step('1タップ：金額が空のボタンは、メモとカテゴリを入れた記録のシートを開く（金額の欄にカーソルは入れない）');
{
  const before = (await a.stored()).budget.spends.length;
  await a.qkBtn('テスト夕飯').click();
  await a.sheetOpen();
  ok((await page.inputValue('#sp-memo')) === 'テスト夕飯', 'メモ：ボタンの名前');
  ok((await page.getAttribute('[data-action="b-spend-cat"][data-v="food"]', 'aria-pressed')) === 'true', 'カテゴリ：食費が選ばれている');
  ok((await page.inputValue('#sp-amount')) === '' && (await page.inputValue('#sp-date')) === '2026-12-20', '金額は空・日付は今日');
  ok(await page.evaluate(() => !document.activeElement || !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)), '入力欄にカーソルが入っていない（キーボードが勝手に出ない）');
  ok((await a.stored()).budget.spends.length === before, 'まだ記録されていない');
  await page.fill('#sp-amount', '１２００');
  await page.click('#b-spend-form button[type="submit"]');
  await a.sheetClosed();
  ok((await a.count('テスト夕飯')) === 1, 'メモとカテゴリが一致するので、「テスト夕飯」のボタンに ×1 が付く');
  ok((await a.todayLeft()) === 4880, '今日あと：4,880円（6,080 − 1,200）');
  ok((await a.toastText()) === '記録しました', `シートからの記録のトースト（今までどおり）：${await a.toastText()}`);
}

step('履歴の同期：1タップは必ず今日の日付（今の期間）。確定した期間の日付は、シートからなら今までどおり記録できる');
{
  const s = await a.stored();
  const quickMade = s.budget.spends.filter((x) => ['テストコンビニ', 'テスト飲み物'].includes(x.memo));
  ok(quickMade.length === 2 && quickMade.every((x) => x.date === '2026-12-20'), '1タップで記録した出費は、すべて今日の日付');
  const before = await a.snap('2026-11-13');
  ok(before.spent === 13000, '確定した期間（11/13〜12/14）の履歴は、1タップでは変わらない（使った額 13,000円）');
  // シートから、確定した期間の日付（12/10）で記録
  await page.click('[data-action="b-spend-add"]');
  await a.sheetOpen();
  await page.fill('#sp-amount', '500');
  await page.fill('#sp-date', '2026-12-10');
  await page.click('#b-spend-form button[type="submit"]');
  await a.sheetClosed();
  const after = await a.snap('2026-11-13');
  ok(after.spent === 13500 && after.leftover === 166500, `シートから 12/10 に 500円：履歴の使った額 13,500円・余り 166,500円（${after.spent}・${after.leftover}）`);
  ok(after.income === before.income && after.fixed === before.fixed && after.free === before.free && after.closedAt === before.closedAt, '収入・固定費・自由に使える額・確定日時は、確定のまま');
  ok((await a.toastText()).includes('12月10日は、別の期間です'), `別の期間のトースト：${await a.toastText()}`);
}
// 前の期間を見ているときに押す：日付は今日（別の期間）。履歴は変わらない。取り消せる
await page.click('[data-action="b-prev"]');
ok((await a.text('.pnav-range')) === '11月13日〜12月14日', '前の期間（11/13〜12/14）を見る');
ok((await page.locator('#qk-ask').count()) === 0, '今日を含まない期間では、昨日のカードは出さない');
ok((await page.locator('.qk-btn').count()) === 4, '1タップのボタンはどの期間でも使える');
await a.qkBtn('テストコンビニ').click();
{
  ok((await a.toastText()).includes('テストコンビニ 500円を記録しました（12月20日は、別の期間です）'), `トースト：${(await a.toastText()).replace(/\s+/g, ' ')}`);
  const s = await a.stored();
  ok(s.budget.spends.filter((x) => x.memo === 'テストコンビニ').length === 2 && s.budget.snapshots['2026-11-13'].spent === 13500, '日付は今日のまま記録され、前の期間の履歴は変わらない（13,500円）');
  await page.click('#toast .toast-btn');
  ok((await a.stored()).budget.spends.filter((x) => x.memo === 'テストコンビニ').length === 1, '取り消せる');
}
await page.click('[data-action="b-now"]');
ok((await a.todayLeft()) === 4880, '今の期間に戻ると、今日あと 4,880円のまま');

// ===============================================================
// B. 昨日のカード・0円の日
// ===============================================================
step('昨日のカード：「0円だった」→ 取り消せる。「閉じる」→ その日はもう聞かない');
await page.click('#qk-ask [data-action="b-ask-zero"]');
{
  const s = await a.stored();
  ok(s.budget.zeroDays.join() === '2026-12-19', '昨日（12/19）が「0円の日」として保存された');
  ok((await page.locator('#qk-ask').count()) === 0, '昨日のカードが消える');
  ok((await a.toastText()).includes('昨日は「出費なし」にしました'), `トースト：${(await a.toastText()).replace(/\s+/g, ' ')}`);
  await page.click('#toast .toast-btn');
  ok((await a.stored()).budget.zeroDays.length === 0 && (await page.locator('#qk-ask').count()) === 1, '「取り消す」で、0円の日が消えてカードが戻る');
}
await page.click('#qk-ask [data-action="b-ask-close"]');
ok((await page.locator('#qk-ask').count()) === 0, '「閉じる」でカードが消える');
ok((await page.evaluate(() => localStorage.getItem('kanzai-navi:ask-dismissed'))) === '2026-12-19', '閉じた日（12/19）を prefs に保存（データには入れない）');
ok((await a.stored()).budget.zeroDays.length === 0, '0円の日にはならない（記録し忘れと区別する）');
await page.reload();
await page.waitForSelector('#today-card');
ok((await page.locator('#qk-ask').count()) === 0, '開き直しても、閉じた日はもう聞かない');
await A.context.close();

step('昨日のカード：「記録する」→ 日付が昨日のシート。記録するとカードが消える');
const B = await newPage();
const b = mk(B.page);
await openApp(B.page, baseData());
await B.page.click('#qk-ask [data-action="b-ask-record"]');
await b.sheetOpen();
ok((await B.page.inputValue('#sp-date')) === '2026-12-19', '日付は昨日（12/19）');
ok((await B.page.inputValue('#sp-amount')) === '' && (await B.page.inputValue('#sp-memo')) === '', '金額・メモは空');
ok(await B.page.evaluate(() => !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)), '入力欄にカーソルが入っていない');
await B.page.fill('#sp-amount', '700');
await B.page.click('#b-spend-form button[type="submit"]');
await b.sheetClosed();
ok((await b.stored()).budget.spends.some((x) => x.date === '2026-12-19' && x.amount === 700), '昨日の日付で記録された');
ok((await B.page.locator('#qk-ask').count()) === 0, '昨日の記録ができたので、カードが消える');
// 昨日の 700円は「今日より前の出費」なので、今日の目安が下がる：floor((180,000 − 3,000 − 2,000 − 700) ÷ 26)＝floor(6703.8)＝6,703
ok((await b.todayLeft()) === 6703, '今日あと：6,703円（昨日の 700円の分、今日の目安が下がる）');

step('0円の日：「今日は使っていない」→ 保存・表示。出費を記録すると消える。取り消すと元に戻る');
await B.page.click('#qk-status [data-action="b-zero-today"]');
{
  const s = await b.stored();
  ok(s.budget.zeroDays.join() === '2026-12-20', '今日（12/20）が「0円の日」として保存された');
  ok((await b.text('#qk-status')).includes('今日は「出費なし」にしました'), `表示：${(await b.text('#qk-status')).replace(/\s+/g, ' ')}`);
  ok(!(await b.text('#qk-status')).includes('今日はまだ記録がありません'), '「今日はまだ記録がありません」は出ない');
  ok((await B.page.locator('#qk-status [data-action="b-zero-today"]').count()) === 0, '「今日は使っていない」のボタンは消える');
}
await B.page.click('#qk-status [data-action="b-zero-off"]');
ok((await b.stored()).budget.zeroDays.length === 0 && (await b.text('#qk-status')).includes('今日はまだ記録がありません'), '「取り消す」で、記録がない状態に戻る');
await B.page.click('#qk-status [data-action="b-zero-today"]');
await b.qkBtn('テストコンビニ').click();
ok((await b.stored()).budget.zeroDays.length === 0, '1タップで出費を記録すると、その日の「0円の日」は消える');
await B.page.click('#toast .toast-btn');
{
  const s = await b.stored();
  ok(s.budget.zeroDays.join() === '2026-12-20' && !s.budget.spends.some((x) => x.memo === 'テストコンビニ'), '1タップを取り消すと、「0円の日」も元に戻る（出費は消える）');
  ok((await b.text('#qk-status')).includes('今日は「出費なし」にしました'), '画面も「出費なし」に戻る');
}
await B.page.click('[data-action="b-spend-add"]');
await b.sheetOpen();
await B.page.fill('#sp-amount', '300');
await B.page.click('#b-spend-form button[type="submit"]');
await b.sheetClosed();
ok((await b.stored()).budget.zeroDays.length === 0, 'シートから出費を記録しても、その日の「0円の日」は消える');
ok((await B.page.locator('#qk-status').count()) === 0, '記録があるので、記録の状況の行は出ない');
await B.context.close();

step('連続の数え始め（habit.since）：家計の「今月」を初めて開いた日が入る。その日の「昨日」は聞かない');
{
  const c = await newPage();
  const d = baseData();
  delete d.habit;
  await openApp(c.page, d);
  ok((await mk(c.page).stored()).habit.since === '2026-12-20', '数え始め：今日（12/20）が入る');
  ok((await c.page.locator('#qk-ask').count()) === 0, '数え始めの日より前の「昨日」は聞かない');
  await c.context.close();
}

// ===============================================================
// C. 夜（20時以降）の目立たせ方
// ===============================================================
step('20時以降：今日の記録がなければ、一言を目立たせる（赤にしない。アイコン＋文字）');
async function lateProbe(hhmm) {
  const c = await newPage({ now: at(hhmm) });
  const p = c.page;
  await openApp(p, baseData());
  const late = await p.locator('#qk-status.is-late').count();
  return { c, p, late };
}
{
  const r1 = await lateProbe('19:59');
  ok(r1.late === 0, '19:59 は目立たせない');
  const calmColor = await r1.p.locator('#qk-status').evaluate((e) => getComputedStyle(e).backgroundColor);
  await r1.c.context.close();
  const r2 = await lateProbe('20:00');
  ok(r2.late === 1, '20:00 から目立たせる');
  const st = r2.p.locator('#qk-status');
  ok((await st.innerText()).includes('20時を過ぎました。今日はまだ記録がありません'), `文：${(await st.innerText()).replace(/\s+/g, ' ')}`);
  ok((await st.locator('svg').count()) === 1, 'アイコンがある（色だけに頼らない）');
  const css = await st.evaluate((e) => ({ bg: getComputedStyle(e).backgroundColor, color: getComputedStyle(e).color, weight: getComputedStyle(e).fontWeight, border: getComputedStyle(e).borderTopColor }));
  ok(css.bg !== calmColor && Number(css.weight) >= 700, `背景が変わり、太字になる：${calmColor} → ${css.bg}`);
  const red = (rgb) => { const [r, g, b] = rgb.match(/\d+/g).map(Number); return r > 150 && g < 100 && b < 100; };
  ok(!red(css.color) && !red(css.bg) && !red(css.border), `赤ではない：文字 ${css.color}・背景 ${css.bg}・枠 ${css.border}`);
  await shot('w393-light-late', r2.p);
  // 記録があれば目立たせない
  await r2.p.locator('.qk-btn', { hasText: 'テストコンビニ' }).click();
  ok((await r2.p.locator('#qk-status').count()) === 0, '記録をすると、一言は消える');
  await r2.c.context.close();
  // 「0円の日」にしていれば目立たせない
  const r3 = await lateProbe('21:00');
  ok(r3.late === 1, '21:00 も目立たせる');
  await r3.p.click('#qk-status [data-action="b-zero-today"]');
  ok((await r3.p.locator('#qk-status.is-late').count()) === 0, '「今日は使っていない」にすると、目立たせない');
  await r3.c.context.close();
}
{
  const dark = await newPage({ now: at('21:00'), colorScheme: 'dark' });
  await openApp(dark.page, baseData());
  ok((await dark.page.locator('#qk-status.is-late').count()) === 1, 'ダーク：目立たせる');
  await shot('w393-dark-late', dark.page);
  await dark.context.close();
}

// ===============================================================
// D. ボタンの編集
// ===============================================================
step('ボタンを編集：追加・削除・上下の並べ替え・金額は空でもよい');
const E = await newPage();
const e = mk(E.page);
const ep = E.page;
await openApp(ep, baseData());
await ep.click('[data-action="b-quick-edit"]');
await e.sheetOpen();
ok((await ep.locator('#b-quick-form .qk-row').count()) === 4, '4つのボタンが並ぶ');
ok((await ep.inputValue('#qk-l-0')) === 'テストコンビニ' && (await ep.inputValue('#qk-a-0')) === '500' && (await ep.inputValue('#qk-c-0')) === 'food', '1つ目：名前・金額・カテゴリ');
ok((await ep.inputValue('#qk-a-2')) === '', '金額が空のボタンは、空のまま');
ok((await ep.getAttribute('#qk-l-0', 'maxlength')) === '10', '名前は10字まで');
ok(await ep.evaluate(() => !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)), '入力欄にカーソルが入っていない');
ok((await ep.locator('[data-action="b-quick-up"][data-i="0"]').isDisabled()) && (await ep.locator('[data-action="b-quick-down"][data-i="3"]').isDisabled()), '一番上の「上へ」と一番下の「下へ」は押せない');
{
  const hs = await ep.locator('#b-quick-form .btn, #b-quick-form .input').evaluateAll((els) => els.map((x) => Math.round(x.getBoundingClientRect().height)));
  ok(hs.every((h) => h >= 44), `シートのボタン・入力欄は44px以上（最小 ${Math.min(...hs)}px）`);
}
await shot('w393-light-edit', ep, false);
// 入力ミス：名前なし・金額が数字でない → 保存されない
await ep.fill('#qk-l-1', '');
await ep.fill('#qk-a-0', 'あいう');
await ep.click('#b-quick-form button[type="submit"]');
ok((await ep.locator('#qk-l-1-err').innerText()) === '名前を入れてください', '名前が空：エラー');
ok((await ep.locator('#qk-a-0-err').innerText()).includes('数字で入れてください'), '金額が数字でない：エラー');
ok(await ep.evaluate(() => document.getElementById('sheet').open), 'エラーのあいだは、シートが閉じない');
ok((await e.stored()).budget.quick.map((q) => q.label).join() === QUICK.map((q) => q.label).join(), '保存されていない');
await ep.fill('#qk-l-1', 'テスト飲み物');
await ep.fill('#qk-a-0', '２００'); // 全角でも読める
// 並べ替え：2つ目を上へ
await ep.click('[data-action="b-quick-up"][data-i="1"]');
ok((await ep.inputValue('#qk-l-0')) === 'テスト飲み物' && (await ep.inputValue('#qk-l-1')) === 'テストコンビニ', '「上へ」で、2つ目が1つ目になる');
ok((await ep.inputValue('#qk-a-1')) === '200', '並べ替えても、入力中の金額（200）は消えない');
await ep.click('[data-action="b-quick-down"][data-i="2"]');
ok((await ep.inputValue('#qk-l-2')) === 'テスト飲み会' && (await ep.inputValue('#qk-l-3')) === 'テスト夕飯', '「下へ」で入れ替わる');
await ep.click('[data-action="b-quick-up"][data-i="3"]'); // 元（夕飯が3つ目）に戻す
// 削除：やめる → そのまま。削除する → 消える
await ep.click('[data-action="b-quick-del"][data-i="3"]');
await e.answer(false);
ok((await ep.locator('#b-quick-form .qk-row').count()) === 4, '削除の確認で「キャンセル」なら、そのまま');
await ep.click('[data-action="b-quick-del"][data-i="3"]');
ok((await e.text('#modal .modal-text')).includes('テスト飲み会'), `確認：${(await e.text('#modal .modal-text')).replace(/\s+/g, ' ')}`);
await e.answer(true);
ok((await ep.locator('#b-quick-form .qk-row').count()) === 3, '削除すると3つになる');
// 追加：4つ目（名前・カテゴリ。金額は空）
await ep.click('[data-action="b-quick-add"]');
ok((await ep.locator('#b-quick-form .qk-row').count()) === 4, '追加すると4つになる');
await ep.fill('#qk-l-3', 'テスト新規');
await ep.selectOption('#qk-c-3', 'daily');
// 8個まで
for (let i = 4; i < 8; i += 1) {
  await ep.click('[data-action="b-quick-add"]');
  await ep.fill(`#qk-l-${i}`, `テスト${i + 1}`);
}
ok((await ep.locator('#b-quick-form .qk-row').count()) === 8 && (await ep.locator('[data-action="b-quick-add"]').isDisabled()), '8個になると、「ボタンを足す」は押せない');
ok((await e.text('#b-quick-form')).includes('ボタンは8個までです'), '「ボタンは8個までです」');
await ep.click('#b-quick-form button[type="submit"]');
await e.sheetClosed();
{
  const q = (await e.stored()).budget.quick;
  ok(q.length === 8, `保存：8個（${q.length}）`);
  ok(q.slice(0, 4).map((x) => `${x.label}:${x.amount}:${x.category}`).join('|') === 'テスト飲み物:150:food|テストコンビニ:200:food|テスト夕飯:null:food|テスト新規:null:daily', `並び・金額・カテゴリが保存された：${q.slice(0, 4).map((x) => `${x.label}:${x.amount}:${x.category}`).join('|')}`);
  ok(q[0].id === 'q-2' && q[1].id === 'q-1' && q[2].id === 'q-3', '残したボタンの id は変わらない');
  ok(q.length === new Set(q.map((x) => x.id)).size, '新しいボタンにも、重ならない id が付く');
  ok((await e.toastText()) === 'ボタンを保存しました', `トースト：${await e.toastText()}`);
}
ok((await ep.locator('.qk-btn').count()) === 8, '画面に8つのボタンが出る');
ok((await ep.locator('.qk-btn .qk-name').allInnerTexts()).slice(0, 2).join('/') === 'テスト飲み物/テストコンビニ', '画面の並びも変わる');
await ep.locator('.qk-btn', { hasText: 'テストコンビニ' }).click();
ok((await e.stored()).budget.spends.some((s) => s.memo === 'テストコンビニ' && s.amount === 200), '直した金額（200円）で記録される');
ok(await noOverflow(ep), '8個でも、横にはみ出さない');
await shot('w393-light-month-8buttons', ep);
// 金額を空にして保存 → そのボタンはシートが開く
await ep.click('[data-action="b-quick-edit"]');
await e.sheetOpen();
await ep.fill('#qk-a-1', '');
await ep.click('#b-quick-form button[type="submit"]');
await e.sheetClosed();
ok((await e.stored()).budget.quick[1].amount === null, '金額を空にして保存できる（null）');
await ep.locator('.qk-btn', { hasText: 'テストコンビニ' }).click();
await e.sheetOpen();
ok((await ep.inputValue('#sp-memo')) === 'テストコンビニ', '金額が空のボタンは、押すとシートが開く');
await E.context.close();

// ===============================================================
// E. ホーム画面のアイコンの長押し（?open=spend）
// ===============================================================
step('manifest の shortcuts：「出費を記録」（./?open=spend）。id は変えない');
{
  const c = await newPage();
  const m = await (await c.context.request.get(`${BASE}manifest.webmanifest`)).json();
  ok(Array.isArray(m.shortcuts) && m.shortcuts.length === 1, 'shortcuts が1つ');
  ok(m.shortcuts[0].name === '出費を記録' && m.shortcuts[0].url === './?open=spend', `名前「${m.shortcuts[0].name}」・URL ${m.shortcuts[0].url}`);
  ok(m.id === '/app_dev/', `manifest の id は変えていない：${m.id}`);
  ok(m.shortcuts[0].icons?.[0]?.src && (await c.context.request.get(`${BASE}${m.shortcuts[0].icons[0].src}`)).ok(), 'ショートカットのアイコンが読める');
  await c.context.close();
}

step('?open=spend：ロックなし → 家計の「今月」が開く（最後に開いていたのが、ホームや履歴でも）');
{
  const c = await newPage();
  const p = c.page;
  await openApp(p, baseData(), { tab: 'home', sub: 'history', url: `${BASE}?open=spend` });
  ok((await p.locator('.tabbar [data-tab="budget"][aria-current="page"]').count()) === 1, '家計のタブが開く');
  ok((await p.locator('.subtabs [data-key="month"][aria-pressed="true"]').count()) === 1, '小タブは「今月」');
  ok((await p.evaluate(() => location.search)) === '', 'URL の ?open=spend は消える（読み込み直しで開き直さない）');
  ok((await p.locator('.qk-btn').count()) === 4, '1タップのボタンが見える');
  await p.click('.tabbar [data-tab="home"]');
  await p.reload();
  await p.waitForSelector('#app:not([hidden])');
  ok((await p.locator('.tabbar [data-tab="home"][aria-current="page"]').count()) === 1, '読み込み直すと、普通の起動（最後に開いていたホーム）に戻る');
  await c.context.close();
}

step('?open=spend：ロックあり → パスコードを解除したあとに、家計の「今月」が開く');
{
  const c = await newPage();
  const p = c.page;
  const x = mk(p);
  await openApp(p, baseData(), { tab: 'home', sub: 'items', waitToday: false });
  await p.waitForSelector('#app:not([hidden])');
  await p.click('[data-action="open-settings"]');
  await p.click('[data-action="lock-setup"]');
  await p.waitForFunction(() => document.getElementById('pinpad').open);
  await x.typePin('#pinpad', '1234');
  await p.waitForFunction(() => document.querySelector('#pinpad .pin-title')?.textContent === 'もう一度入力');
  await x.typePin('#pinpad', '1234');
  await p.waitForFunction(() => document.getElementById('modal').open);
  await x.answer(false); // 指紋・顔認証は使わない
  await p.goto(`${BASE}?open=spend`);
  await p.waitForSelector('#lock:not([hidden])');
  ok(await p.locator('#app').isHidden(), 'ロック画面が出る（中身は見えない）');
  ok((await p.locator('#today-card').count()) === 0, 'ロック中は、今月の中身が描かれていない');
  ok((await p.evaluate(() => location.search)) === '', 'ロック中に、URL の ?open=spend は消える');
  await x.typePin('#lock', '1234');
  await p.waitForSelector('#app:not([hidden])');
  await p.waitForSelector('#today-card');
  ok((await p.locator('.tabbar [data-tab="budget"][aria-current="page"]').count()) === 1 && (await p.locator('.subtabs [data-key="month"][aria-pressed="true"]').count()) === 1, '解除したあと、家計の「今月」が開く');
  ok((await p.locator('.qk-btn').count()) === 4, '1タップのボタンが見える');
  await c.context.close();
}

// ===============================================================
// F. 見た目：幅393・360、ライト・ダーク、44px、横はみ出しなし
// ===============================================================
step('見た目：幅393・360、ライト・ダーク（目で確認する）');
const LONG = [
  { id: 'q-1', label: 'あいうえおかきくけこ', amount: 1234567, category: 'food' }, // 10字・大きい金額
  { id: 'q-2', label: 'テスト飲み物', amount: 150, category: 'food' },
  { id: 'q-3', label: 'テスト夕飯', amount: null, category: 'food' },
  { id: 'q-4', label: 'ABCDEFGHIJ', amount: 4000, category: 'social' },
  { id: 'q-5', label: 'テスト5', amount: 100, category: '' },
  { id: 'q-6', label: 'テスト6', amount: null, category: '' },
  { id: 'q-7', label: 'テスト7', amount: 700, category: 'fun' },
  { id: 'q-8', label: 'テスト8', amount: 800, category: 'daily' },
];
async function review(label, opts, width, hhmm) {
  const c = await newPage({ viewport: { width, height: 800 }, now: at(hhmm), ...opts });
  const p = c.page;
  await openApp(p, baseData({ quick: LONG }));
  ok(await noOverflow(p), `${label}：今月は横にはみ出さない`);
  const clipped = await p.evaluate(() => [...document.querySelectorAll('.qk-btn, .qk-name, .qk-foot, .qk-status, .qk-more .btn, .qk-ask-btns .btn, .today-card .stat')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className));
  ok(clipped.length === 0, `${label}：文字が切れていない${clipped.length ? `（${clipped.join(',')}）` : ''}`);
  const small = await p.evaluate(() => [...document.querySelectorAll('.qk-btn, .qk-more .btn, .qk-status .btn, .qk-ask-btns .btn')].map((e) => ({ c: e.className, h: e.getBoundingClientRect().height, w: e.getBoundingClientRect().width })).filter((r) => r.h < 44 || r.w < 44));
  ok(small.length === 0, `${label}：ボタンはすべて44px以上${small.length ? `（${JSON.stringify(small)}）` : ''}`);
  await shot(`${label}-month`, p);
  // 押して、トーストの「取り消す」を見る
  await p.locator('.qk-btn', { hasText: 'テスト8' }).click();
  const tb = await p.locator('#toast .toast-btn').boundingBox();
  ok(tb.height >= 44 && tb.width >= 44, `${label}：トーストの「取り消す」は44px以上（${Math.round(tb.width)}×${Math.round(tb.height)}）`);
  const tt = await p.evaluate(() => { const r = document.getElementById('toast').getBoundingClientRect(); return { l: r.left, r: r.right, w: innerWidth }; });
  ok(tt.l >= 0 && tt.r <= tt.w, `${label}：トーストが画面に収まる（${Math.round(tt.l)}〜${Math.round(tt.r)} / ${tt.w}）`);
  await p.screenshot({ path: `${OUT}/${String(++n).padStart(2, '0')}-${label}-toast.png` });
  // 編集のシート
  await p.click('[data-action="b-quick-edit"]');
  await p.waitForFunction(() => document.getElementById('sheet').open);
  ok(await noOverflow(p), `${label}：編集のシートも横にはみ出さない`);
  const sheetClip = await p.evaluate(() => [...document.querySelectorAll('#b-quick-form .qk-row, #b-quick-form .qk-row-tools .btn, #b-quick-form .input')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className));
  ok(sheetClip.length === 0, `${label}：編集のシートの文字が切れていない${sheetClip.length ? `（${sheetClip.join(',')}）` : ''}`);
  await shot(`${label}-edit`, p, false);
  await c.context.close();
}
await review('w393-light', {}, 393, '10:00');
await review('w393-dark', { colorScheme: 'dark' }, 393, '10:00');
await review('w360-light', {}, 360, '21:00');
await review('w360-dark', { colorScheme: 'dark' }, 360, '21:00');

console.log('\n---- コンソールのエラー・警告 ----');
console.log(problems.length ? problems.join('\n') : '（なし）');
if (problems.length) throw new Error('NG: コンソールにエラー・警告が出ている');
await browser.close();
server.close();
console.log('\nALL DONE');
