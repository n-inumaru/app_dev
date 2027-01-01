// 強化（習慣づくり）フェーズ2〜5の通しテスト（フェーズ5＝夜のプッシュ通知は K）：1タップの記録・取り消し・記録し忘れのお知らせ（アプリの中）・?open=spend（フェーズ2）、借り直しの記録・連続日数・後払い（フェーズ3）
// 実行：npm run e2e（単独なら node tests/e2e/e2e-habit.mjs [スクリーンショットのフォルダー]）
// 「今日」は 2026-12-20（日）の10時に固定する（時間の判定のテストは 19:59・20:00・21:00 も使う）。
//   給料日15日・前倒しあり：今の期間 12月15日〜2027年1月14日（31日間。今日を含む残り26日）
//   前の期間 11月13日〜12月14日（11/15 が日曜なので前倒し）、その前 10月15日〜11月12日
// 保存データは localStorage に直接入れる（架空のデータだけ）。数字は、テスト側で手計算した答えと照らし合わせる。
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, PREFIX } from './serve.mjs';
import { tab, currentTab, currentVaultTab, inBudget } from './nav.mjs';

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
/** 夜の通知のための「今日の記録の状況」（Cache Storage の kanzai-flags）。書き込みは非同期なので、条件を満たすまで待てる */
const readFlags = (p) =>
  p.evaluate(async () => {
    const res = await (await caches.open('kanzai-flags')).match(new URL('kanzai-flags.json', location.href).href);
    return res ? res.json() : null;
  });
const waitFlags = async (p, want) => {
  await p.waitForFunction(
    async (w) => {
      const res = await (await caches.open('kanzai-flags')).match(new URL('kanzai-flags.json', location.href).href);
      const f = res ? await res.json() : null;
      return f && Object.entries(w).every(([k, v]) => f[k] === v);
    },
    want,
    { timeout: 5000 },
  );
  return readFlags(p);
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

/**
 * 保存データを入れて開く。tab・sub は 1.x の形で保存する（起動時に 2.0.0 の形へ読み替えられる。その読み替えも、ここで毎回通る）。
 * tab がプランの小タブ（home など）なら、起動（家計の「今月」）のあと、プラン（ロック未設定）のその小タブへ入る（enter: false で入らない）
 */
async function openApp(p, data, { tab: startTab = 'budget', sub = 'month', url = BASE, waitToday = true, enter = !url.includes('?') } = {}) {
  const tab0 = startTab;
  await p.addInitScript(
    ({ key, json, tab, sub }) => {
      if (localStorage.getItem(key)) return;
      localStorage.setItem(key, json);
      localStorage.setItem('kanzai-navi:tab', tab);
      localStorage.setItem('kanzai-navi:budget-tab', sub);
    },
    { key: DATA_KEY, json: JSON.stringify(data), tab: tab0, sub },
  );
  await p.goto(url);
  if (enter && ['home', 'plan', 'forecast', 'records'].includes(tab0)) {
    await p.waitForSelector('#app:not([hidden])');
    await tab(p, tab0);
    return;
  }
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

step('?open=spend：家計の「今月」が開く（最後に開いていたのが、プランのホームや履歴でも）');
{
  const c = await newPage();
  const p = c.page;
  await openApp(p, baseData(), { tab: 'budget', sub: 'history', url: `${BASE}?open=spend` });
  ok((await currentTab(p)) === 'month', '「今月」のタブが開く');
  ok((await p.evaluate(() => location.search)) === '', 'URL の ?open=spend は消える（読み込み直しで開き直さない）');
  ok((await p.locator('.qk-btn').count()) === 4, '1タップのボタンが見える');
  await tab(p, 'history');
  await tab(p, 'home');
  await p.reload();
  await p.waitForSelector('#app:not([hidden])');
  ok((await currentTab(p)) === 'history', '読み込み直すと、普通の起動（最後に開いていた家計のタブ＝履歴。プランは起動時に開かない）');
  await c.context.close();
}

step('1.x の保存の読み替え：最後がホームなら、起動は「今月」で、プランの小タブはホーム');
{
  const c = await newPage();
  const p = c.page;
  await openApp(p, baseData(), { tab: 'forecast', sub: 'items', enter: false });
  ok((await currentTab(p)) === 'month', '起動は「今月」');
  const prefs = await p.evaluate(() => ['tab', 'vault-tab', 'budget-tab'].map((k) => localStorage.getItem(`kanzai-navi:${k}`)).join('/'));
  ok(prefs === 'month/forecast/', `tab=month・vault-tab=forecast・budget-tab は消える（${prefs}）`);
  await tab(p, 'vault');
  ok((await currentVaultTab(p)) === 'forecast', 'プランを押すと、予測が開く');
  await c.context.close();
}

step('?open=spend：ロックあり → ロックを待たずに、すぐ家計の「今月」が開く');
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
  await p.waitForSelector('#app:not([hidden])');
  await p.waitForSelector('#today-card');
  ok((await currentTab(p)) === 'month' && (await p.locator('.vault-lock').count()) === 0, 'ロックの欄は出ず、すぐ「今月」が開く');
  ok((await p.evaluate(() => location.search)) === '', 'URL の ?open=spend は消える');
  ok((await p.locator('.qk-btn').count()) === 4, '1タップのボタンが見える');
  await tab(p, 'vault');
  await p.waitForSelector('.vault-lock');
  ok(true, 'プランはロックの欄になる');
  await x.typePin('.vault-lock', '1234');
  await p.waitForSelector('[data-vtab]');
  ok((await currentVaultTab(p)) === 'home', 'パスコードで開くと、プランのホーム');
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

// ===============================================================
// G. 強化フェーズ3：借り直しの記録・借り直しなし ○日連続・後払い・後払いの名前の設定・バックアップ
// ===============================================================
// 数え始めは 12/14（今日 12/20 は7日目）。会社：A社（返済中・残高10万・年15%・毎月1万）、B社（完済済み・解約していない）、C社（解約済み）。
// 手計算（月ごとに数え直した答え）：A社 10万円 → 11か月・利息 7,497円（2027年11月）、15万円 → 17か月・利息 17,152円（2028年5月）。差は＋6か月・＋9,655円
// 家計：収入25万 − 家賃7万 − A社の返済1万 ＝ 毎期 17万円。1/15〜2/14 の期間に後払い2万円が入ると 15万円
const DA = { id: 'd-a', name: 'テストA社', balance: 100000, rate: 15, payment: 10000, startBalance: 100000, closedAt: null, createdAt: T0, updatedAt: T0 };
const DB = { id: 'd-b', name: 'テストB社', balance: 0, rate: 18, payment: 8000, startBalance: 50000, closedAt: null, createdAt: T0, updatedAt: T0 };
const DC = { id: 'd-c', name: 'テストC社', balance: 0, rate: 18, payment: 5000, startBalance: 30000, closedAt: '2026-11-30', createdAt: T0, updatedAt: T0 };
const REPAY = { id: 'r-1', debtId: 'd-a', date: '2026-12-18', type: 'regular', amount: 10000, interest: 1250, principal: 8750, balanceAfter: 100000, createdAt: T0 };
function hData({ debts = [DA, DB, DC], since = '2026-12-14', celebrated = 0, borrows = [], records = [REPAY], sources } = {}) {
  const d = baseData({ spends: [] });
  d.debts = structuredClone(debts);
  d.records = structuredClone(records);
  d.borrows = structuredClone(borrows);
  d.habit = { since, celebrated, order: 'recommended', ...(sources ? { laterSources: sources } : {}) };
  return d;
}
const flat = (s) => s.replace(/\s+/g, ' ').trim();
const modalText = (p) => p.locator('#modal').innerText().then(flat);
const streakText = (p) => p.locator('#hb-streak .hb-streak-text').first().innerText().then(flat);
const submitSheet = (p) => p.click('#h-borrow-form button[type="submit"]');
const txt = async (p, sel) => flat(await p.locator(sel).first().innerText());
const hero = (p) => p.locator('.card.summary .hero-value').first().innerText().then((s) => s.replace(/\s/g, ''));
async function openHome(p, data) {
  await openApp(p, data, { tab: 'home', waitToday: false });
  await p.waitForSelector('#app:not([hidden])');
  await tab(p, 'home'); // 起動は家計の「今月」。プラン（ロック未設定）のホームへ
  await p.waitForSelector('[data-vtab="home"][aria-pressed="true"]');
  await p.waitForSelector('.view .card');
}

step('G1 ホームの一番上：「借り直しなし ○日連続」と、節目のお祝い（1回だけ）');
const G1 = await newPage();
const g = G1.page;
const gm = mk(g);
await openHome(g, hData());
ok(await g.evaluate(() => document.querySelector('#view .subtabs').nextElementSibling.id === 'hb-streak'), '連続日数のカードが、ホームの一番上');
{
  const f = await waitFlags(g, { date: '2026-12-20' });
  ok(f.count === 0 && f.zero === false && !('streak' in f), `開いたとき、通知用の状況（kanzai-flags）に連続日数は入らない（2.0.0）：${JSON.stringify(f)}`);
}
ok((await streakText(g)) === '借り直しなし 7日連続（最長 7日）', `数え始め 12/14 → 今日 12/20 は7日目：${await streakText(g)}`);
await g.waitForSelector('#toast.show');
ok((await gm.toastText()).includes('7日連続') && (await gm.toastText()).includes('おめでとう'), `節目（7日）のお祝いのトースト：${flat(await gm.toastText())}`);
ok((await gm.stored()).habit.celebrated === 7, 'お祝いした節目（7）が保存された');
await g.reload();
await g.waitForSelector('#app:not([hidden])');
await tab(g, 'home');
await g.waitForSelector('#hb-streak');
await g.waitForTimeout(900);
ok((await g.locator('#toast.show').count()) === 0, 'もう一度開いても、お祝いは出ない（1回だけ）');
await shot('w393-light-home-streak', g);

step('G1 借入：記録のシート（解約済みの会社は出ない・今日より後は選べない）→ 確認ダイアログ（影響）→ 記録');
await g.click('#hb-streak [data-action="h-borrow-add"]');
await gm.sheetOpen();
{
  const opts = (await g.locator('#hb-debt option').allInnerTexts()).map(flat);
  ok(opts.length === 2 && opts[0] === 'テストA社（残高 100,000円）' && opts[1] === 'テストB社（完済済み）', `会社の選択肢：${opts.join(' / ')}（解約済みのC社は出ない）`);
  ok((await g.inputValue('#hb-date')) === '2026-12-20' && (await g.getAttribute('#hb-date', 'max')) === '2026-12-20', '日付の初期値は今日。今日より後は選べない（max）');
  ok(await g.evaluate(() => !document.activeElement || !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)), '入力欄にカーソルが入っていない（キーボードが勝手に出ない）');
  ok((await g.locator('#h-borrow-form .segmented [data-v="loan"]').getAttribute('aria-pressed')) === 'true', '会社があるので、初めは「借入」');
  ok((await gm.text('#h-borrow-form')).includes('借りたお金そのものは、家計の収入にも出費にも入れません'), '借入のシートに「収入にも出費にも入れない」の一言');
}
await submitSheet(g);
ok((await g.locator('#modal[open]').count()) === 0 && (await g.textContent('#hb-amount-err')) === '金額を入れてください', '金額が空だと、確認の前にエラー');
await g.fill('#hb-amount', '5万');
await g.fill('#hb-date', '2026-12-21');
await submitSheet(g);
ok((await g.textContent('#hb-date-err')) === '今日より後の日付にはできません', '未来の日付はエラー');
await g.fill('#hb-date', '2026-12-20');
await submitSheet(g);
await g.waitForFunction(() => document.getElementById('modal').open);
{
  const t = await modalText(g);
  ok(t.includes('記録するだけで大丈夫です'), '責めない言葉：「記録するだけで大丈夫です」');
  ok(t.includes('テストA社 の残高 100,000円 → 150,000円'), '残高 100,000円 → 150,000円');
  ok(t.includes('完済の見込み 2027年11月 → 2028年5月（6か月のびます）'), '完済の見込み 2027年11月 → 2028年5月（6か月のびます）');
  ok(t.includes('利息の合計 ＋9,655円'), '利息の合計 ＋9,655円（17,152 − 7,497）');
  ok(t.includes('借り直しなしの連続は、今日から数え直しになります（これまでの最長 6日は残ります）'), '連続は今日から数え直し。最長は、今日を除いた 12/14〜12/19 の6日が残る');
  ok(t.includes('記録する') && t.includes('やめる'), 'ボタンは「記録する」「やめる」');
  await shot('w393-light-borrow-dialog', g, false);
}
await gm.answer(false);
ok((await gm.stored()).borrows.length === 0 && (await gm.stored()).debts[0].balance === 100000, '「やめる」なら、何も記録されない（残高もそのまま）');
ok(await g.evaluate(() => document.getElementById('sheet').open), '記録のシートは開いたまま（直せる）');
await submitSheet(g);
await gm.answer(true);
await gm.sheetClosed();
{
  const s = await gm.stored();
  ok(s.borrows.length === 1 && s.borrows[0].kind === 'loan' && s.borrows[0].debtId === 'd-a' && s.borrows[0].date === '2026-12-20' && s.borrows[0].amount === 50000, '借入の記録が1件できた（A社・今日・50,000円）');
  ok(s.debts[0].balance === 150000 && s.debts[0].startBalance === 150000, '残高が 150,000円になり、登録時の残高（進み具合の元）も 150,000円に上がった');
  ok((await gm.toastText()) === '記録しました', `トースト：${await gm.toastText()}`);
  ok((await streakText(g)) === '今日は借り直しがありました。明日からまた数えます（最長 6日）', `連続は0日になり、責めない言葉：${await streakText(g)}`);
  ok(s.habit.celebrated === 0, 'お祝い済みは0に戻る（また7日続いたら、もう一度祝える）');
  ok(!('streak' in (await readFlags(g))), '借り直しを記録しても、通知用の状況に連続日数は入らない（2.0.0）');
  ok((await g.locator('.debt', { hasText: 'テストA社' }).innerText()).replace(/\s/g, '').includes('150,000円'), 'ホームのA社の残高が 150,000円');
}
await shot('w393-light-home-zero', g);

step('G1 記録のタブ：返済と同じ時系列に、赤＋「＋」＋「借入」の文字で並ぶ');
await tab(g, 'records');
{
  const order = await g.locator('.rec').evaluateAll((els) => els.map((e) => e.classList.contains('hb-rec')));
  ok(order.length === 2 && order[0] === true && order[1] === false, '12/20 の借入が、12/18 の返済より上に並ぶ（同じ時系列）');
  const row = flat(await g.locator('.hb-rec').innerText());
  ok(row.includes('借入') && row.includes('＋50,000円') && row.includes('テストA社'), `借入の行：${row}`);
  ok((await gm.text('.rec-group-head')).replace(/\s+/g, ' ').includes('合計 10,000円（うち利息 1,250円）・借り直し 1件（＋50,000円）'), '月の見出し：返済の合計と、借り直しの件数');
  const colors = await g.evaluate(() => [getComputedStyle(document.querySelector('.hb-amt')).color, getComputedStyle(document.querySelector('.rec:not(.hb-rec) .rec-amt')).color]);
  ok(colors[0] !== colors[1], `借り直しの金額は、返済と別の色（赤）：${colors[0]} / ${colors[1]}`);
  ok((await g.locator('.hb-add').count()) === 1, '記録のタブにも「借り直しを記録」');
  const tools = await g.locator('.hb-rec-tools .icon-btn').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }));
  ok(tools.length === 2 && tools.every(([w, h]) => w >= 44 && h >= 44), `編集・削除のボタンは44px以上：${JSON.stringify(tools)}`);
}
await g.selectOption('#record-filter', 'd-b');
ok((await g.locator('.hb-rec').count()) === 0 && (await g.locator('.rec').count()) === 0, '会社で絞る（B社）と、A社の借入は出ない');
await g.selectOption('#record-filter', 'd-a');
ok((await g.locator('.hb-rec').count()) === 1 && (await g.locator('.rec').count()) === 2, '会社で絞る（A社）と、A社の返済と借入が出る');
await g.selectOption('#record-filter', 'all');
await shot('w393-light-records', g);

step('G1 完済した会社から借りると、返済中に戻る（残高が増え、進み具合の元は 5万のまま）');
await g.click('.hb-add');
await gm.sheetOpen();
await g.selectOption('#hb-debt', 'd-b');
await g.fill('#hb-amount', '3万');
await submitSheet(g);
await g.waitForFunction(() => document.getElementById('modal').open);
{
  const t = await modalText(g);
  ok(t.includes('テストB社 の残高 0円 → 30,000円') && t.includes('完済していた会社 返済中に戻ります'), `B社：0円 → 30,000円・「返済中に戻ります」：${t.slice(0, 120)}`);
  ok(t.includes('毎月の返済の合計 10,000円 → 18,000円'), '完済していた会社が戻るので、毎月の返済の合計も変わる（10,000円 → 18,000円）');
  ok(t.includes('2028年5月 → 2027年11月（毎月の返済が増える前提で、6か月早まります）'), '返済が増える分で早まる場合は、その前提を書く（借りると早く終わる、とは読ませない）');
}
await gm.answer(true);
await gm.sheetClosed();
{
  const s = await gm.stored();
  const b = s.debts.find((d) => d.id === 'd-b');
  ok(b.balance === 30000 && b.startBalance === 50000 && b.closedAt === null, 'B社：残高 30,000円・登録時の残高 50,000円のまま（超えていないので上げない）・解約の印なし');
  ok(s.borrows.length === 2, '借り直しは2件');
}
await tab(g, 'home');
ok((await g.locator('.debt.is-done', { hasText: 'テストB社' }).count()) === 0 && (await g.locator('.debt', { hasText: 'テストB社' }).locator('.debt-balance').innerText()).replace(/\s/g, '') === '30,000円', 'ホームのB社は「完済」の表示ではなく、返済中（残高 30,000円）');
ok((await g.locator('.debt', { hasText: 'テストB社' }).locator('[data-action="add-record"]').count()) === 1, 'B社に「返済を記録」ボタンが出る');

step('G1 バックアップの読み込み確認：借り直しの件数');
{
  const s = await gm.stored();
  const wrap = (format, data) => JSON.stringify({ app: 'kanzai-navi', format, exportedAt: '2026-12-20T00:00:00.000Z', data });
  const withBorrows = { debts: s.debts, records: s.records, plan: s.plan, budget: s.budget, borrows: s.borrows, bonuses: s.bonuses, habit: s.habit };
  writeFileSync(`${OUT}/backup-hb3.json`, wrap(3, withBorrows));
  writeFileSync(`${OUT}/backup-hb2.json`, wrap(2, { debts: s.debts, records: s.records, plan: s.plan, budget: s.budget }));
  writeFileSync(`${OUT}/backup-hb3-none.json`, wrap(3, { ...withBorrows, borrows: [] }));
}
await g.setInputFiles('#import-file', `${OUT}/backup-hb3.json`);
await g.waitForFunction(() => document.getElementById('modal').open);
{
  const t = await modalText(g);
  ok(t.includes('借り直し 2件（借入 2件・後払い 0件）を読み込みます。'), '読み込むファイルの借り直しの件数');
  ok(t.includes('今の借り直し 2件（借入 2件・後払い 0件）は消えて、入れ替わります。'), '今の借り直しの件数（消えて入れ替わる）');
  await shot('w393-light-import-dialog', g, false);
}
await gm.answer(false);
await g.setInputFiles('#import-file', `${OUT}/backup-hb2.json`);
await g.waitForFunction(() => document.getElementById('modal').open);
ok((await modalText(g)).includes('古い形式で、借り直しの記録が入っていません。読み込むと、今の借り直しの記録は空になります。'), 'format 2 のファイルは「借り直しが入っていない・今の借り直しは空になる」と知らせる');
await gm.answer(false);
await g.setInputFiles('#import-file', `${OUT}/backup-hb3-none.json`);
await g.waitForFunction(() => document.getElementById('modal').open);
ok((await modalText(g)).includes('借り直し 0件（借入 0件・後払い 0件）を読み込みます。'), '借り直しが0件のファイルも、0件と見せる（今のデータに借り直しがあるとき）');
await gm.answer(false);
ok((await gm.stored()).borrows.length === 2, 'やめると、借り直しはそのまま');

step('G1 記録の削除で元に戻る（借入の削除で、残高を戻す）');
await tab(g, 'records');
await g.locator('.hb-rec', { hasText: 'テストB社' }).locator('[data-action="h-borrow-delete"]').click();
await g.waitForFunction(() => document.getElementById('modal').open);
{
  const t = await modalText(g);
  ok(t.includes('テストB社') && t.includes('残高が 30,000円 → 0円 に戻ります。'), `削除の確認：残高が 30,000円 → 0円 に戻る：${t.slice(0, 100)}`);
}
await gm.answer(false);
ok((await gm.stored()).borrows.length === 2, '「キャンセル」なら消えない');
await g.locator('.hb-rec', { hasText: 'テストB社' }).locator('[data-action="h-borrow-delete"]').click();
await gm.answer(true);
ok((await gm.stored()).debts.find((d) => d.id === 'd-b').balance === 0 && (await gm.stored()).borrows.length === 1, 'B社の借入を削除：残高 0円に戻り、記録は1件');
ok((await g.locator('.hb-rec').count()) === 1, '一覧からも消えた');
await g.locator('.hb-rec').first().locator('[data-action="h-borrow-delete"]').click();
await g.waitForFunction(() => document.getElementById('modal').open);
ok((await modalText(g)).includes('残高が 150,000円 → 100,000円 に戻ります。'), 'A社：残高が 150,000円 → 100,000円 に戻る');
await gm.answer(true);
{
  const s = await gm.stored();
  ok(s.debts.find((d) => d.id === 'd-a').balance === 100000 && s.borrows.length === 0, 'A社の借入を削除：残高 100,000円に戻り、記録は0件');
  await tab(g, 'home');
  ok((await streakText(g)) === '借り直しなし 7日連続（最長 7日）', `全部消すと、連続も 7日に戻る：${await streakText(g)}`);
  await g.waitForFunction(() => document.getElementById('toast').classList.contains('show') && document.getElementById('toast').textContent.includes('おめでとう'));
  ok(true, '7日に戻ったので、お祝いがもう一度出る（一度リセットしたため）');
}
await G1.context.close();

step('G2 数え始めより前の記録は、連続にも最長にも数えない。数え始めの日は設定で変えられる');
const G2 = await newPage();
const g2 = G2.page;
const m2 = mk(g2);
await openHome(g2, hData({ celebrated: 7 }));
ok((await streakText(g2)) === '借り直しなし 7日連続（最長 7日）', '初めは7日連続');
await g2.click('#hb-streak [data-action="h-borrow-add"]');
await m2.sheetOpen();
await g2.fill('#hb-date', '2026-12-10');
await g2.fill('#hb-amount', '1万');
await submitSheet(g2);
await g2.waitForFunction(() => document.getElementById('modal').open);
{
  const t = await modalText(g2);
  ok(t.includes('数え始めの日（12月14日）より前の日付なので、連続日数は変わりません。'), '数え始め（12/14）より前の日付：連続は変わらないと伝える');
  ok(!t.includes('数え直し'), '「数え直し」とは言わない');
}
await m2.answer(true);
await m2.sheetClosed();
ok((await streakText(g2)) === '借り直しなし 7日連続（最長 7日）', `12/10 の借入を記録しても、連続は 7日のまま：${await streakText(g2)}`);
ok((await m2.stored()).borrows.length === 1 && (await m2.stored()).debts[0].balance === 110000, '記録は残り、残高は増える（10万 → 11万）');
// 数え始めのあとの過去の日付：その日で切れる
await g2.click('#hb-streak [data-action="h-borrow-add"]');
await m2.sheetOpen();
await g2.fill('#hb-date', '2026-12-17');
await g2.fill('#hb-amount', '1000');
await submitSheet(g2);
await g2.waitForFunction(() => document.getElementById('modal').open);
ok((await modalText(g2)).includes('借り直しなしの連続は、7日 → 3日になります。最長も 7日 → 3日になります。'), '12/17 の記録：連続 7日 → 3日、最長も 7日 → 3日（12/14〜12/16 と 12/18〜12/20 が各3日）');
await m2.answer(true);
ok((await streakText(g2)) === '借り直しなし 3日連続（最長 3日）', `連続 3日・最長 3日：${await streakText(g2)}`);
ok((await m2.stored()).habit.celebrated === 0, '連続が短くなったので、お祝い済みは 0 に戻る');
// 設定：数え始めの日
await g2.click('[data-action="open-settings"]');
await g2.waitForSelector('#hb-settings');
ok((await txt(g2, '#hb-settings .hb-since')) === '2026年12月14日', '設定：数え始め 2026年12月14日');
await g2.click('[data-action="h-since-edit"]');
await g2.fill('#hs-date', '2026-12-21');
await g2.click('#h-since-form button[type="submit"]');
ok((await g2.textContent('#hs-date-err')) === '今日より後の日にはできません' && (await g2.locator('#h-since-form').count()) === 1, '今日より後の日はエラー（シートは開いたまま）');
await g2.fill('#hs-date', '2026-12-12');
await g2.click('#h-since-form button[type="submit"]');
await g2.waitForSelector('#hb-settings');
ok((await txt(g2, '#hb-settings .hb-since')) === '2026年12月12日' && (await m2.stored()).habit.since === '2026-12-12', '変えると設定の画面に戻り、2026年12月12日になった');
await g2.click('[data-action="close-sheet"]');
ok((await streakText(g2)) === '借り直しなし 3日連続（最長 5日）', `12/12〜12/16 の5日が最長になる：${await streakText(g2)}`);
await G2.context.close();

step('G3 後払い：名前ごとの支払う日が初期値。支払う期間の自由に使える額が減る（次の期間を見て数字まで）');
const SRC = [
  { id: 'ls-1', name: 'テスト後払いA', payDay: 20 },
  { id: 'ls-2', name: 'テスト後払いB', payDay: 0 },
];
const G3 = await newPage();
const g3 = G3.page;
const m3 = mk(g3);
await openApp(g3, hData({ sources: SRC }));
ok((await hero(g3)) === '170,000円', '今の期間（12/15〜1/14）の自由に使える額：170,000円（25万 − 7万 − 1万）');
ok((await g3.locator('#hb-streak, [data-action="h-borrow-add"]').count()) === 0 && !flat(await txt(g3, '#today-card')).includes('借り直し'), '今日のカードに、連続日数と「借り直しを記録」は出ない（2.0.0。プランのホームだけ）');
await tab(g3, 'records');
await g3.click('.hb-add');
await m3.sheetOpen();
await g3.click('[data-action="h-borrow-kind"][data-v="later"]');
{
  const opts = (await g3.locator('#hb-source option').allInnerTexts()).map(flat);
  ok(opts.join('/') === 'テスト後払いA/テスト後払いB/ほかの名前（入力する）', `名前の選択肢：${opts.join('/')}`);
  ok((await g3.inputValue('#hb-due')) === '2027-01-20', '支払う日の初期値：買った日 12/20 の翌月の、名前ごとの支払う日（20日）＝ 2027-01-20');
  await g3.selectOption('#hb-source', 'ls-2');
  ok((await g3.inputValue('#hb-due')) === '2027-01-31', '「月末」の名前に変えると、2027-01-31');
  await g3.selectOption('#hb-source', 'ls-1');
  ok((await g3.inputValue('#hb-due')) === '2027-01-20', '名前を戻すと 2027-01-20');
  ok((await g3.locator('#hb-other-wrap').isHidden()) === true, '名前の入力欄は、「ほかの名前」を選ぶまで出ない');
  await g3.selectOption('#hb-source', '__other');
  ok((await g3.locator('#hb-other-wrap').isVisible()) === true, '「ほかの名前」を選ぶと入力欄が出る');
  await g3.click('#h-borrow-form [data-action="h-borrow-kind"][data-v="loan"]');
  ok((await g3.locator('#hb-source').isHidden()) === true, '「借入」に切り替えると、後払いの項目は隠れる');
  await g3.click('#h-borrow-form [data-action="h-borrow-kind"][data-v="later"]');
  await g3.selectOption('#hb-source', 'ls-1');
  ok((await m3.text('#h-borrow-form')).includes('買ったものは、出費として記録しません'), '後払いのシートに「出費として記録しません」の一言');
}
await g3.fill('#hb-due', '2026-12-19');
await g3.fill('#hb-amount', '2万');
await submitSheet(g3);
ok((await g3.textContent('#hb-due-err')) === '買った日より前にはできません', '支払う日が買った日より前だとエラー');
await g3.fill('#hb-due', '2027-01-20');
await g3.fill('#hb-memo', 'テストの買い物');
await submitSheet(g3);
await g3.waitForFunction(() => document.getElementById('modal').open);
{
  const t = await modalText(g3);
  ok(t.includes('1月20日（支払う日）を含む期間（1月15日〜2月14日）の、自由に使える額が 20,000円 減ります（170,000円 → 150,000円）。'), `支払う期間の自由に使える額：170,000円 → 150,000円：${t.slice(0, 200)}`);
  ok(t.includes('今日から数え直しになります'), '連続も今日から数え直し');
  await shot('w393-light-later-dialog', g3, false);
}
await m3.answer(true);
await m3.sheetClosed();
{
  const s = await m3.stored();
  const b = s.borrows[0];
  ok(s.borrows.length === 1 && b.kind === 'later' && b.source === 'テスト後払いA' && b.date === '2026-12-20' && b.dueDate === '2027-01-20' && b.amount === 20000 && b.payWith === 'budget' && b.debtId === null, '後払いの記録：名前・買った日・支払う日・金額');
  ok(s.debts[0].balance === 100000, '後払いは、会社の残高を変えない');
  const row = flat(await g3.locator('.hb-rec').innerText());
  ok(row.includes('後払い') && row.includes('＋20,000円') && row.includes('テスト後払いA') && row.includes('支払う日 1月20日') && row.includes('テストの買い物'), `記録の一覧：${row}`);
}
await tab(g3, 'budget');
ok((await hero(g3)) === '170,000円', '今の期間は、変わらない（170,000円。支払う日は次の期間）');
ok((await g3.locator('#hb-streak').count()) === 0, '借り直しのあとも、今日のカードに連続日数は出ない');
await g3.click('[data-action="b-next"]');
ok((await txt(g3, '.pnav-range')) === '1月15日〜2月14日' && (await hero(g3)) === '150,000円', '次の期間（1/15〜2/14）の自由に使える額：150,000円');
ok(!flat(await txt(g3, '.view')).includes('後払い'), '今月に「後払い」の語は出ない（積み上げ棒の下のヒントもない）');
await g3.click('details.breakdown summary');
{
  const bl = flat(await txt(g3, '.breakdown'));
  ok(bl.includes('その他の固定費 30,000円') && !bl.includes('後払い') && !bl.includes('件'), `今月の内訳：借入の返済 1万＋後払い 2万を「その他の固定費 30,000円」の1行に（件数なし）：${bl}`);
  ok((await g3.locator('.breakdown button, .breakdown [data-goto]').count()) === 0, '内訳の行はタップできない');
}
await tab(g3, 'items');
{
  const row = flat(await txt(g3, '#b-fixed-other'));
  ok(row.includes('その他の固定費') && row.includes('30,000円') && !row.includes('件'), `収支の固定費に「その他の固定費」の1行：${row}`);
  ok((await txt(g3, '#b-totals')).includes('自由に使える額 150,000円'), '収支の合計：自由に使える額 150,000円（次の期間）');
  await g3.click('#b-fixed-other');
  ok((await currentTab(g3)) === 'items' && !(await g3.evaluate(() => document.getElementById('sheet').open)), '収支の「その他の固定費」を押しても、どこへも移らない');
  await tab(g3, 'records');
}
step('G3 後払いの編集と削除：自由に使える額が連動して変わり、削除で元に戻る');
await g3.locator('.hb-rec [data-action="h-borrow-edit"]').click();
await m3.sheetOpen();
ok((await txt(g3, '#sheet h2')) === '借り直しの記録を編集' && (await g3.locator('#h-borrow-form .segmented').count()) === 0, '編集のシート（種類の切り替えは出ない）');
ok((await g3.inputValue('#hb-amount')) === '20,000' && (await g3.inputValue('#hb-due')) === '2027-01-20', '今の値が入っている');
await g3.fill('#hb-amount', '3万');
await submitSheet(g3);
await m3.sheetClosed();
ok((await m3.stored()).borrows[0].amount === 30000, '金額を直した（確認ダイアログは出ない）');
await tab(g3, 'budget');
await tab(g3, 'month');
ok((await hero(g3)) === '140,000円', '次の期間の自由に使える額：140,000円（17万 − 3万）');
await tab(g3, 'records');
await g3.locator('.hb-rec [data-action="h-borrow-delete"]').click();
await g3.waitForFunction(() => document.getElementById('modal').open);
ok(!(await modalText(g3)).includes('に戻ります。'), '後払いの削除では、残高は戻さない（会社がないので）');
await m3.answer(true);
await tab(g3, 'budget');
ok((await hero(g3)) === '170,000円' && (await m3.stored()).borrows.length === 0, '削除すると、次の期間も 170,000円に戻る');

step('G3 確定した期間の支払う日：自由に使える額は変わらない（履歴は作り直さない）');
await g3.click('[data-action="b-now"]');
await tab(g3, 'records');
await g3.click('.hb-add');
await m3.sheetOpen();
await g3.click('[data-action="h-borrow-kind"][data-v="later"]');
await g3.fill('#hb-date', '2026-12-01');
await g3.fill('#hb-due', '2026-12-05');
await g3.fill('#hb-amount', '1万');
await submitSheet(g3);
await g3.waitForFunction(() => document.getElementById('modal').open);
{
  const t = await modalText(g3);
  ok(t.includes('12月5日（支払う日）を含む期間（11月13日〜12月14日）は、すでに確定しているので、自由に使える額は変わりません。'), `確定した期間：${t.slice(0, 160)}`);
  ok(t.includes('数え始めの日（12月14日）より前の日付なので、連続日数は変わりません。'), '買った日が数え始めより前なら、連続は変わらないと伝える');
}
await m3.answer(false);
await G3.context.close();

step('G4 設定：後払いの名前（初期3つ・追加・編集・削除・10件まで・同じ名前は不可）');
const G4 = await newPage();
const g4 = G4.page;
const m4 = mk(g4);
await openHome(g4, hData());
await g4.click('[data-action="open-settings"]');
await g4.waitForSelector('#hb-settings');
const srcRows = async () => (await g4.locator('#hb-settings .brow').allInnerTexts()).map(flat);
ok((await srcRows()).join('/') === 'キャリア決済 支払う日：毎月 月末/後払いサービス 支払う日：毎月 月末/カードの分割・リボ 支払う日：毎月 月末', `初めの名前3つ（支払う日は月末）：${(await srcRows()).join('/')}`);
ok((await txt(g4, '#hb-settings .hb-since')) === '2026年12月14日', '数え始めの日が出ている');
async function addSource(name, day) {
  await g4.click('[data-action="h-source-add"]');
  await g4.waitForSelector('#h-source-form');
  await g4.fill('#hn-name', name);
  await g4.selectOption('#hn-day', String(day));
  await g4.click('#h-source-form button[type="submit"]');
  await g4.waitForSelector('#hb-settings');
}
await addSource('テスト新規', 5);
{
  const rows = await srcRows();
  ok(rows.length === 4 && rows[3] === 'テスト新規 支払う日：毎月 5日', `名前を追加（毎月5日）：${rows[3]}`);
  const s = await m4.stored();
  ok(s.habit.laterSources.length === 4 && s.habit.laterSources[3].name === 'テスト新規' && s.habit.laterSources[3].payDay === 5, '保存された');
}
await g4.click('[data-action="h-source-add"]');
await g4.waitForSelector('#h-source-form');
await g4.fill('#hn-name', 'テスト新規');
await g4.click('#h-source-form button[type="submit"]');
ok((await g4.textContent('#hn-name-err')) === '同じ名前がすでにあります' && (await g4.locator('#h-source-form').count()) === 1, '同じ名前はエラー');
await g4.fill('#hn-name', '');
await g4.click('#h-source-form button[type="submit"]');
ok((await g4.textContent('#hn-name-err')) === '名前を入れてください', '名前が空はエラー');
await g4.click('[data-action="close-sheet"]');
// 編集
await g4.click('[data-action="open-settings"]');
await g4.waitForSelector('#hb-settings');
await g4.locator('#hb-settings .brow', { hasText: 'テスト新規' }).click();
await g4.waitForSelector('#h-source-form');
ok((await g4.inputValue('#hn-name')) === 'テスト新規' && (await g4.inputValue('#hn-day')) === '5', '編集のシートに今の値');
await g4.selectOption('#hn-day', '0');
await g4.click('#h-source-form button[type="submit"]');
await g4.waitForSelector('#hb-settings');
ok((await srcRows())[3] === 'テスト新規 支払う日：毎月 月末', '支払う日を月末に直した');
// 名前の支払う日が、記録の初期値になる（5日）
await g4.locator('#hb-settings .brow', { hasText: 'テスト新規' }).click();
await g4.waitForSelector('#h-source-form');
await g4.selectOption('#hn-day', '5');
await g4.click('#h-source-form button[type="submit"]');
await g4.waitForSelector('#hb-settings');
await g4.click('[data-action="close-sheet"]');
await g4.click('#hb-streak [data-action="h-borrow-add"]');
await m4.sheetOpen();
await g4.click('[data-action="h-borrow-kind"][data-v="later"]');
await g4.selectOption('#hb-source', { label: 'テスト新規' });
ok((await g4.inputValue('#hb-due')) === '2027-01-05', '記録の支払う日の初期値：買った日 12/20 の翌月の 5日 ＝ 2027-01-05');
await g4.selectOption('#hb-source', '__other');
await g4.fill('#hb-other', 'ほかの名前テスト');
await g4.fill('#hb-amount', '500');
await submitSheet(g4);
await g4.waitForFunction(() => document.getElementById('modal').open);
await m4.answer(true);
ok((await m4.stored()).borrows[0].source === 'ほかの名前テスト' && (await m4.stored()).borrows[0].dueDate === '2027-01-20', '「ほかの名前」で記録できる（支払う日は翌月の同じ日 2027-01-20）');
// 削除と、10件まで
await g4.click('[data-action="open-settings"]');
await g4.waitForSelector('#hb-settings');
await g4.locator('#hb-settings .brow', { hasText: 'テスト新規' }).click();
await g4.waitForSelector('#h-source-form');
await g4.click('[data-action="h-source-delete"]');
await m4.answer(true);
await g4.waitForSelector('#hb-settings');
ok((await srcRows()).length === 3, '名前を削除：3つに戻る');
ok((await m4.stored()).borrows.length === 1, '記録済みの後払いは、そのまま残る');
for (let i = 1; i <= 7; i += 1) await addSource(`テスト名${i}`, i);
ok((await srcRows()).length === 10, '10件まで追加できる');
ok((await g4.locator('[data-action="h-source-add"]').isDisabled()) && (await txt(g4, '[data-action="h-source-add"]')).includes('10/10'), '10件になったら、追加のボタンは押せない（10/10）');
{
  const sizes = await g4.locator('#hb-settings .btn, #hb-settings .brow').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
  ok(sizes.every((h) => h >= 44), `設定の借り直しの節：ボタン・行は44px以上（最小 ${Math.min(...sizes)}px）`);
}
await G4.context.close();

// ===============================================================
// H. 見た目：幅393・360、ライト・ダーク、44px、はみ出しなし
// ===============================================================
step('H 見た目：借り直し（長い名前・長いメモ）を幅393・360、ライト・ダークで（目で確認する）');
const LONGNAME = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほ'; // 30字
const longBorrows = (zero) => [
  { id: 'b-1', kind: 'later', debtId: null, source: LONGNAME, date: '2026-12-15', amount: 1234567, memo: 'メモ'.repeat(40), dueDate: '2027-01-20', payWith: 'budget', bonusId: null, createdAt: T0, updatedAt: T0 },
  { id: 'b-2', kind: 'loan', debtId: 'd-a', source: '', date: '2026-12-16', amount: 987654, memo: 'ABCDEFGHIJ'.repeat(10), dueDate: null, payWith: 'budget', bonusId: null, createdAt: T0, updatedAt: T0 },
  ...(zero ? [{ id: 'b-3', kind: 'loan', debtId: 'd-a', source: '', date: '2026-12-20', amount: 3000, memo: '', dueDate: null, payWith: 'budget', bonusId: null, createdAt: '2026-12-20T00:00:00.000Z', updatedAt: T0 }] : []),
];
async function reviewHb(label, opts, width, zero) {
  const c = await newPage({ viewport: { width, height: 800 }, ...opts });
  const p = c.page;
  const mm = mk(p);
  const small = (sel) => p.evaluate((q) => [...document.querySelectorAll(q)].filter((e) => e.getClientRects().length > 0).map((e) => ({ c: e.className || e.tagName, h: Math.round(e.getBoundingClientRect().height), w: Math.round(e.getBoundingClientRect().width) })).filter((r) => r.h < 44 || r.w < 44), sel);
  const clipped = (sel) => p.evaluate((q) => [...document.querySelectorAll(q)].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.tagName), sel);
  const data = hData({ debts: [{ ...DA, name: LONGNAME }, DB, DC], borrows: longBorrows(zero), sources: [{ id: 'ls-1', name: LONGNAME, payDay: 20 }], celebrated: 7 });
  await openHome(p, data);
  // ホーム
  ok(await noOverflow(p), `${label}：ホームは横にはみ出さない`);
  ok((await clipped('.hb-streak, .hb-streak-main, .hb-streak-text')).length === 0, `${label}：連続日数の文字が切れていない`);
  ok((await small('.hb-streak .btn')).length === 0, `${label}：「借り直しを記録」は44px以上`);
  await shot(`${label}-home`, p);
  // 家計「今月」の今日のカード
  await tab(p, 'budget');
  await p.waitForSelector('#today-card');
  ok(await noOverflow(p) && (await p.locator('#hb-streak').count()) === 0, `${label}：今月ははみ出さず、連続日数は出ない`);
  await shot(`${label}-month`, p, false);
  // 記録タブ
  await tab(p, 'records');
  ok(await noOverflow(p), `${label}：記録タブは横にはみ出さない`);
  {
    const cl = await clipped('.hb-rec, .hb-rec .rec-main, .hb-rec .rec-name, .hb-rec .rec-sub');
    ok(cl.length === 0, `${label}：借り直しの行の文字が切れていない（長い名前・長いメモ）${cl.length ? `：${cl.join(',')}` : ''}`);
  }
  ok((await small('.hb-rec-tools .icon-btn, .hb-add')).length === 0, `${label}：編集・削除・「借り直しを記録」は44px以上`);
  await shot(`${label}-records`, p);
  // 記録のシート（借入）→ 確認ダイアログ
  await p.click('.hb-add');
  await mm.sheetOpen();
  await p.fill('#hb-amount', '12345');
  ok(await noOverflow(p), `${label}：借入のシートも横にはみ出さない`);
  {
    const sm = await small('#h-borrow-form .btn, #h-borrow-form .segmented button, #h-borrow-form .input');
    ok(sm.length === 0, `${label}：シートの入力欄・ボタンは44px以上${sm.length ? JSON.stringify(sm) : ''}`);
  }
  await shot(`${label}-sheet-loan`, p, false);
  await submitSheet(p);
  await p.waitForFunction(() => document.getElementById('modal').open);
  const box = await p.evaluate(() => { const r = document.getElementById('modal').getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: innerWidth, h: innerHeight }; });
  ok(box.l >= 0 && box.r <= box.w && box.t >= 0 && box.b <= box.h, `${label}：確認ダイアログが画面に収まる（${Math.round(box.l)}〜${Math.round(box.r)} / ${box.w}、${Math.round(box.t)}〜${Math.round(box.b)} / ${box.h}）`);
  ok((await small('#modal .btn')).length === 0, `${label}：ダイアログのボタンは44px以上`);
  ok((await p.evaluate(() => [...document.querySelectorAll('#modal .hb-impact li')].filter((e) => e.scrollWidth > e.clientWidth + 1).length)) === 0, `${label}：ダイアログの各行（長い会社名）が、はみ出さない`);
  await shot(`${label}-dialog-loan`, p, false);
  await mm.answer(false);
  // 後払い
  await p.click('#h-borrow-form [data-action="h-borrow-kind"][data-v="later"]');
  await p.fill('#hb-amount', '12345');
  ok(await noOverflow(p) && (await small('#h-borrow-form .btn, #h-borrow-form .segmented button, #h-borrow-form .input')).length === 0, `${label}：後払いのシート：はみ出しなし・44px以上`);
  await shot(`${label}-sheet-later`, p, false);
  await submitSheet(p);
  await p.waitForFunction(() => document.getElementById('modal').open);
  await shot(`${label}-dialog-later`, p, false);
  await mm.answer(false);
  await p.click('#sheet [data-action="close-sheet"]');
  // 設定
  await p.click('[data-action="open-settings"]');
  await p.waitForSelector('#hb-settings');
  await p.locator('#hb-settings').scrollIntoViewIfNeeded();
  ok(await noOverflow(p) && (await clipped('#hb-settings .brow, #hb-settings .brow-name, #hb-settings .brow-sub')).length === 0, `${label}：設定の借り直しの節：はみ出し・切れなし`);
  await shot(`${label}-settings`, p, false);
  await c.context.close();
}
await reviewHb('w393-light', {}, 393, false);
await reviewHb('w393-dark', { colorScheme: 'dark' }, 393, true);
await reviewHb('w360-light', {}, 360, true);
await reviewHb('w360-dark', { colorScheme: 'dark' }, 360, false);


// ===============================================================
// I. 強化フェーズ4：ボーナスの使い道・返す順番・解約の手続き・バックアップ・空の状態
// ===============================================================
// 会社：P社（残高3万・年12%・毎月5千）、Q社（8万・年18%・8千）、R社（15万・年15%・8千）、S社（完済済み・解約していない）、T社（解約済み）
// 家計：収入25万 − 家賃7万 − 返済 2.1万（5千＋8千＋8千）− 後払い2万（12/28 払い。今の期間 12/15〜1/14）＝ 139,000円。
//   後払いを「ボーナスから払う」にすると固定費から外れて 159,000円。
// 返す順番「おすすめ」＝利率の高い順（Q → R → P。この残高では、2つの順番で利息の合計が同じなので、同点なら利率の高い順）。
// 「残高の少ない順」は P → Q → R。ボーナス20万 − 取り分け3万 ＝ 17万：
//   おすすめ：Q 8万（完済）→ R 9万 → P 0。 残高の少ない順：P 3万（完済）→ Q 8万（完済）→ R 6万。
const IP = { id: 'd-p', name: 'テストP社', balance: 30000, rate: 12, payment: 5000, startBalance: 30000, closedAt: null, createdAt: T0, updatedAt: T0 };
const IQ = { id: 'd-q', name: 'テストQ社', balance: 80000, rate: 18, payment: 8000, startBalance: 80000, closedAt: null, createdAt: T0, updatedAt: T0 };
const IR = { id: 'd-r', name: 'テストR社', balance: 150000, rate: 15, payment: 8000, startBalance: 150000, closedAt: null, createdAt: T0, updatedAt: T0 };
const IS = { id: 'd-s', name: 'テストS社', balance: 0, rate: 15, payment: 6000, startBalance: 40000, closedAt: null, createdAt: T0, updatedAt: T0 };
const IT = { id: 'd-t', name: 'テストT社', balance: 0, rate: 15, payment: 6000, startBalance: 40000, closedAt: '2026-11-30', createdAt: T0, updatedAt: T0 };
const CAND = { id: 'b-cand', kind: 'later', debtId: null, source: 'テストキャリア', date: '2026-12-10', amount: 20000, memo: '', dueDate: '2026-12-28', payWith: 'budget', bonusId: null, createdAt: T0, updatedAt: T0 };
function iData({ debts = [IP, IQ, IR, IS, IT], borrows = [CAND], bonuses = [], order = 'recommended', lump = 0, records = [] } = {}) {
  const d = hData({ debts, borrows, records });
  d.habit.order = order;
  d.plan.lumpSum = lump;
  d.bonuses = structuredClone(bonuses);
  return d;
}
const bonusRec = (o) => ({ id: 'bn-1', date: '2026-12-18', amount: 300000, memo: '', setAside: [], allocation: [], createdAt: T0, doneAt: null, ...o });

/** 独立の検算：月ごとに数え直す（利息 → 返済 → 余りを優先順に。毎月の返済の総額は変えない） */
function simDebts(list, mode = 'avalanche', totalBudget = null) {
  const ds = list.filter((d) => d.balance > 0).map((d) => ({ ...d, start: d.balance }));
  const budget = totalBudget ?? ds.reduce((s, d) => s + d.payment, 0);
  let months = 0;
  let interest = 0;
  while (ds.some((d) => d.balance > 0) && months < 600) {
    months += 1;
    for (const d of ds) {
      if (d.balance > 0) {
        const i = Math.floor((d.balance * d.rate) / 1200);
        d.balance += i;
        interest += i;
      }
    }
    let used = 0;
    for (const d of ds) {
      if (d.balance > 0) {
        const x = Math.min(d.payment, d.balance);
        d.balance -= x;
        used += x;
      }
    }
    let pool = budget - used;
    const order = [...ds].sort((a, b) => (mode === 'avalanche' ? b.rate - a.rate : a.start - b.start));
    for (const d of order) {
      if (pool <= 0) break;
      if (d.balance <= 0) continue;
      const x = Math.min(pool, d.balance);
      d.balance -= x;
      pool -= x;
    }
  }
  return { months, interest };
}
const payoffYM = (months) => {
  const t = 2026 * 12 + 11 + months;
  return `${Math.floor(t / 12)}年${(t % 12) + 1}月`;
};
const nf = (n) => n.toLocaleString('en-US');
const budgetFree = async (p) => {
  await tab(p, 'budget');
  await p.waitForSelector('#today-card');
  return hero(p);
};
const rowAmts = (p) => p.locator('[data-bn-amt]').evaluateAll((els) => els.map((e) => Number(e.value.replace(/,/g, '') || 0).toLocaleString('en-US')));
const closeItems = (p) => p.locator('#hb-close .hb-cl-name').evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ').trim().split(' ')[0]));
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

step('I1 ボーナスの使い道：入口・シート（取り分け・返済に回す額・入れ先・効果）');
const I1 = await newPage();
const ip = I1.page;
const im = mk(ip);
await openApp(ip, iData(), { tab: 'plan', waitToday: false });
await ip.waitForSelector('#hb-bonus-entry');
ok((await txt(ip, '#hb-bonus-entry')).includes('返す順番：おすすめ') && !(await ip.locator('[data-action="h-bonus-open"]').isDisabled()), '提案画面の上に入口。返済中の会社があるので押せる。「返す順番：おすすめ」');
ok(await ip.evaluate(() => document.querySelector('#view .subtabs').nextElementSibling.id === 'hb-bonus-entry'), '入口は提案画面の一番上');
ok((await budgetFree(ip)) === '139,000円', '今の期間の自由に使える額：139,000円（後払い2万が12/28払いで入っている）');
await tab(ip, 'plan');
await ip.click('[data-action="h-bonus-open"]');
await im.sheetOpen();
ok(await ip.evaluate(() => !document.activeElement || !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName)), '入力欄にカーソルが入っていない');
{
  const names = (await ip.locator('.hb-bn-name').allInnerTexts()).map((t) => flat(t).split(' ')[0]);
  ok(names.join('/') === 'テストQ社/テストR社/テストP社', `入れ先の並び（おすすめ＝利率の高い順）：${names.join('/')}`);
  const cand = await txt(ip, '.hb-bn-cand');
  ok((await ip.locator('.hb-bn-cand').count()) === 1 && cand.includes('テストキャリア') && cand.includes('20,000円'), '取り分けの候補：支払う日が今日以降の後払い');
  const t = await im.text('#h-bonus-form');
  ok(t.includes('家計の収入には入れません') && t.includes('今日返すといくらで完済か'), '「収入には入れません」と、完済の額の注意');
}
await ip.fill('#bn-amount', '20万');
ok((await txt(ip, '#bn-avail')).includes('200,000円') && (await rowAmts(ip)).join('/') === '80,000/120,000/0', `額だけ入れると、返済に回す額 200,000円：${(await rowAmts(ip)).join('/')}`);
await ip.check('input[data-bn-cand]');
ok((await txt(ip, '#bn-avail')).includes('180,000円') && (await txt(ip, '#bn-avail')).includes('取り分け 20,000円'), '後払いにチェック：返済に回す額 180,000円');
await ip.click('#bn-free-add');
await ip.fill('#bn-f-name-0', 'テスト予備');
await ip.fill('#bn-f-amt-0', '1万');
ok((await txt(ip, '#bn-avail')).includes('170,000円'), '自由な行 1万円：返済に回す額 170,000円');
ok((await rowAmts(ip)).join('/') === '80,000/90,000/0' && (await ip.locator('.hb-bn-row').nth(0).innerText()).includes('完済') && !(await ip.locator('.hb-bn-row').nth(1).innerText()).includes('完済'), '入れ先：Q 8万（完済の印）・R 9万・P 0');
// 手で直す：R を 6万 → 残りの P に 3万が入って完済
await ip.fill('#bn-a-1', '60000');
ok((await rowAmts(ip)).join('/') === '80,000/60,000/30,000', `R を手で 6万にすると、残りが P に入る：${(await rowAmts(ip)).join('/')}`);
{
  const t = flat(await ip.locator('#bn-sum').innerText());
  const bs = simDebts([IP, IQ, IR]);
  const as = simDebts([{ ...IR, balance: 90000 }], 'avalanche', 21000); // 毎月の返済の総額（5千＋8千＋8千）は変えない
  ok(t.includes('入れ先の合計 170,000円') && t.includes('完済する会社 2社') && t.includes('毎月の返済が浮く額 13,000円'), `まとめ：合計 17万・完済 2社・毎月 13,000円浮く：${t.slice(0, 90)}`);
  ok(t.includes(`${payoffYM(bs.months)} → ${payoffYM(as.months)}（${bs.months - as.months}か月早まります）`), `完済の見込み（独立に数えた答え）：${bs.months}か月 → ${as.months}か月：${t}`);
  ok(t.includes(`−${nf(bs.interest - as.interest)}円`), `利息の合計 −${nf(bs.interest - as.interest)}円（${nf(bs.interest)} → ${nf(as.interest)}）`);
  await shot('w393-light-bonus-sheet', ip, false);
}
// 入れ先の合計が多すぎる／取り分けが多すぎる
await ip.fill('#bn-a-0', '80000');
await ip.fill('#bn-a-1', '150000');
ok((await txt(ip, '#bn-sum')).includes('60,000円 超えています'), '入れ先の合計が返済に回す額を超えると、エラーの文');
await ip.click('#h-bonus-form button[type="submit"]');
ok((await im.stored()).bonuses.length === 0 && (await im.toastText()).includes('超えています'), '超えたままでは保存できない');
await ip.fill('#bn-a-0', '');
await ip.fill('#bn-a-1', '');
await ip.locator('#bn-a-1').blur();
ok((await rowAmts(ip)).join('/') === '80,000/90,000/0', `手で直した額を空にすると、自動の額に戻る：${(await rowAmts(ip)).join('/')}`);
await ip.fill('#bn-f-amt-0', '200000');
ok((await txt(ip, '#bn-avail')).includes('多くなっています'), '取り分けがボーナスの額を超えると、エラーの文');
await ip.fill('#bn-f-amt-0', '1万');
await ip.fill('#bn-a-1', '60000');
await ip.click('#h-bonus-form button[type="submit"]');
await im.sheetClosed();
{
  const s = await im.stored();
  const b = s.bonuses[0];
  ok(s.bonuses.length === 1 && b.date === '2026-12-20' && b.amount === 200000 && b.doneAt === null, 'ボーナスが1件保存された（20万・今日）');
  ok(b.setAside.length === 2 && b.setAside[0].name === 'テストキャリア' && b.setAside[0].amount === 20000 && b.setAside[0].borrowId === 'b-cand' && b.setAside[1].name === 'テスト予備' && b.setAside[1].borrowId === null, '取り分け：後払い（borrowId つき）と自由な行');
  ok(b.allocation.map((a) => `${a.debtId}:${a.amount}:${a.recordId}`).join(',') === 'd-q:80000:null,d-r:60000:null,d-p:30000:null', `入れ先：${b.allocation.map((a) => `${a.debtId}:${a.amount}`).join(',')}`);
  ok(s.borrows[0].payWith === 'bonus' && s.borrows[0].bonusId === b.id, '後払いは「ボーナスから払う」になった');
}
ok((await budgetFree(ip)) === '159,000円', '取り分けた後払いが家計の固定費から消えて、自由に使える額は 159,000円');

step('I2 ホームの「ボーナスの返済計画」：「返した」で返済の記録 → 残高 → 完済のお祝い → 完了');
await tab(ip, 'home');
await ip.waitForSelector('#hb-bonus-plan');
ok(await ip.evaluate(() => [...document.querySelector('#view').children].slice(1, 4).map((e) => e.id).join() === 'hb-streak,hb-bonus-plan,hb-close'), 'ホームの並び（小タブの下）：連続日数 → ボーナスの返済計画 → 解約の手続き');
ok((await ip.locator('.hb-bn-prow').count()) === 3 && (await txt(ip, '#hb-bonus-plan')).includes('あと 3社'), '計画の行は3社。「あと 3社」');
// 計画は1つずつ：新しいボーナスを入れるとき、前の計画の残りを足せる
await tab(ip, 'plan');
await ip.click('[data-action="h-bonus-open"]');
await im.sheetOpen();
ok((await txt(ip, '.hb-bn-carry')).includes('3社') && (await txt(ip, '.hb-bn-carry')).includes('170,000円') && (await ip.locator('#bn-carry').isChecked()), '計画が残っているので「前の計画の残り（3社・170,000円）を足す」が出る（初めからチェック）');
await ip.fill('#bn-amount', '10万');
ok((await txt(ip, '#bn-avail')).includes('270,000円'), '足すと、返済に回す額は 10万 ＋ 17万 ＝ 270,000円');
await ip.click('#sheet [data-action="close-sheet"]');
await im.sheetClosed();
ok((await im.stored()).bonuses.length === 1, 'シートを閉じただけでは何も変わらない');
await tab(ip, 'home');
// Q を返した
await ip.locator('.hb-bn-prow', { hasText: 'テストQ社' }).locator('[data-action="h-bonus-paid"]').click();
await im.sheetOpen();
ok((await txt(ip, '#sheet h2')) === 'テストQ社 に返した' && (await ip.inputValue('#bp-amount')) === '80,000' && (await ip.inputValue('#bp-date')) === '2026-12-20', '「返した」のシート：日付は今日・額は計画の額');
ok((await txt(ip, '#bp-preview')).includes('80,000円 → 0円'), 'プレビュー：残高 80,000円 → 0円');
await ip.fill('#bp-amount', '90000');
await ip.click('#h-paid-form button[type="submit"]');
ok((await ip.textContent('#bp-amount-err')).includes('残高（80,000円）を超えています'), '残高より多いとエラー');
await ip.fill('#bp-amount', '80000');
await ip.click('#h-paid-form button[type="submit"]');
await ip.waitForFunction(() => document.getElementById('modal').open);
{
  const t = await modalText(ip);
  ok(t.includes('テストQ社 を完済しました！') && t.includes('解約がまだなら、ホームの「解約の手続き」から進められます。'), '完済のお祝いの最後に、解約の一言');
}
await im.answer(false);
{
  const s = await im.stored();
  const rec = s.records[s.records.length - 1];
  ok(rec.debtId === 'd-q' && rec.type === 'extra' && rec.amount === 80000 && rec.interest === 0 && rec.balanceAfter === 0 && rec.date === '2026-12-20', '返済の記録：Q社・追加の返済・80,000円・残高 0円');
  ok(s.debts.find((d) => d.id === 'd-q').balance === 0 && s.bonuses[0].allocation[0].recordId === rec.id, 'Q社の残高が 0円になり、計画の行に記録が結びついた');
}
ok((await txt(ip, '#hb-bonus-plan')).includes('あと 2社') && (await txt(ip, '.hb-bn-prow:has-text("テストQ社")')).includes('返した（12月20日）'), '計画カード：Q社は「返した（12月20日）」、あと 2社');
// R を返した（利息 500円を分けて入れる）
await ip.locator('.hb-bn-prow', { hasText: 'テストR社' }).locator('[data-action="h-bonus-paid"]').click();
await im.sheetOpen();
await ip.fill('#bp-amount', '60500');
await ip.fill('#bp-interest', '500');
ok((await txt(ip, '#bp-preview')).includes('元金に充てる額：60,000円') && (await txt(ip, '#bp-preview')).includes('150,000円 → 90,000円'), 'うち利息を入れると、元金 60,000円・残高 150,000円 → 90,000円');
await ip.click('#h-paid-form button[type="submit"]');
await im.sheetClosed();
ok((await im.stored()).debts.find((d) => d.id === 'd-r').balance === 90000, 'R社の残高 90,000円');
// P を返した → 全部返したので「完了」
await ip.locator('.hb-bn-prow', { hasText: 'テストP社' }).locator('[data-action="h-bonus-paid"]').click();
await im.sheetOpen();
await ip.click('#h-paid-form button[type="submit"]');
await ip.waitForFunction(() => document.getElementById('modal').open);
await im.answer(true);
{
  const s = await im.stored();
  ok(s.bonuses[0].doneAt !== null && s.bonuses[0].allocation.every((a) => a.recordId), '全部返した：doneAt が入り、3行とも記録に結びついた');
  ok(s.plan.monthlyExtra === 5000, '完済のお祝いで「余剰金に足す」を選んだので、毎月の余剰金 5,000円（P社の返済額）');
}
ok((await txt(ip, '#hb-bonus-plan')).includes('完了') && (await ip.locator('#hb-bonus-plan [data-action="h-bonus-paid"]').count()) === 0, '計画カードは「完了」（返したボタンは消える）');
await shot('w393-light-bonus-done', ip);
// 次の日からは、カードは出ない。設定の「ボーナスの記録」に残る
await I1.context.clock.setFixedTime(new Date('2026-12-21T10:00:00+09:00'));
await ip.reload();
await ip.waitForSelector('#app:not([hidden])');
await tab(ip, 'home'); // 起動は家計の「今月」
await ip.waitForSelector('.view .card');
ok((await ip.locator('#hb-bonus-plan').count()) === 0, '次の日は、計画カードは出ない');
await ip.click('[data-action="open-settings"]');
await ip.waitForSelector('#hb-bonus-settings');
{
  const t = flat(await ip.locator('#hb-bonus-settings').innerText());
  ok(t.includes('完了') && t.includes('テストキャリア 20,000円') && t.includes('テスト予備 10,000円') && t.includes('テストQ社 80,000円（返した）'), `ボーナスの記録に残る：${t}`);
}
await ip.click('#sheet [data-action="close-sheet"]');
await I1.context.clock.setFixedTime(NOW);

step('I3 解約の手続き：カード・解約した・あとで（7日後にまた出る）・借入の選択肢・取り消し');
await ip.reload();
await ip.waitForSelector('#app:not([hidden])');
await tab(ip, 'home'); // 起動は家計の「今月」
await ip.waitForSelector('#hb-close');
ok((await closeItems(ip)).join('/') === 'テストP社/テストQ社/テストS社', `解約の手続きカード（完済して、まだ解約していない会社。解約済みのT社は出ない）：${(await closeItems(ip)).join('/')}`);
{
  const t = await txt(ip, '#hb-close');
  ok(t.includes('残高が0円になったか確かめる') && t.includes('解約を申し出る') && t.includes('カードを使えなくする'), '共通の手順3つ');
  const sizes = await ip.locator('#hb-close .btn').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
  ok(sizes.length === 6 && sizes.every((h) => h >= 44), `ボタンは44px以上（最小 ${Math.min(...sizes)}px）`);
  await shot('w393-light-close-card', ip);
}
// 借入の選択肢：S社はまだ「完済済み」として出る
await tab(ip, 'records');
await ip.click('.hb-add');
await im.sheetOpen();
ok((await ip.locator('#hb-debt option').allInnerTexts()).map(flat).some((t) => t.startsWith('テストS社')), '解約前は、S社も借入の選択肢に出る');
await ip.click('#sheet [data-action="close-sheet"]');
await tab(ip, 'home');
await ip.locator('#hb-close .hb-cl-item', { hasText: 'テストS社' }).locator('[data-action="h-close-open"]').click();
await im.sheetOpen();
ok((await ip.inputValue('#hc-date')) === '2026-12-20', '解約した日の初期値は今日');
await ip.click('#h-close-form button[type="submit"]');
await im.sheetClosed();
ok((await im.stored()).debts.find((d) => d.id === 'd-s').closedAt === '2026-12-20', 'S社の closedAt が入った');
ok((await closeItems(ip)).join('/') === 'テストP社/テストQ社', '解約したS社は、カードから消える');
ok((await txt(ip, '.debt.is-done:has-text("テストS社")')).includes('解約済み') && (await ip.locator('.debt.is-done:has-text("テストS社") [data-action="h-close-undo"]').count()) === 1, '一覧のS社に「解約済み」の印と「解約を取り消す」');
await tab(ip, 'records');
await ip.click('.hb-add');
await im.sheetOpen();
{
  const opts = (await ip.locator('#hb-debt option').allInnerTexts()).map(flat);
  ok(!opts.some((t) => /テストS社|テストT社/.test(t)) && opts.length === 3, `解約済みの会社（S・T）は借入の選択肢から消える：${opts.join(' / ')}`);
}
await ip.click('#sheet [data-action="close-sheet"]');
await tab(ip, 'home');
// あとで → 7日間隠れる
await ip.locator('#hb-close .hb-cl-item', { hasText: 'テストP社' }).locator('[data-action="h-close-snooze"]').click();
ok((await closeItems(ip)).join('/') === 'テストQ社', '「あとで」を押したP社は、カードから隠れる');
for (const [day, shown] of [['2026-12-26', false], ['2026-12-27', true]]) {
  await I1.context.clock.setFixedTime(new Date(`${day}T10:00:00+09:00`));
  await ip.reload();
  await ip.waitForSelector('#app:not([hidden])');
  await tab(ip, 'home'); // 起動は家計の「今月」
  await ip.waitForSelector('.view .card');
  ok((await closeItems(ip)).includes('テストP社') === shown, `${day}（押した日から${day === '2026-12-26' ? 6 : 7}日目）：P社は${shown ? 'また出る' : 'まだ隠れている'}`);
}
await I1.context.clock.setFixedTime(NOW);
await ip.reload();
await ip.waitForSelector('#app:not([hidden])');
await tab(ip, 'home'); // 起動は家計の「今月」
await ip.waitForSelector('.view .card');
// 取り消し
await ip.locator('.debt.is-done:has-text("テストS社") [data-action="h-close-undo"]').click();
await im.answer(true);
ok((await im.stored()).debts.find((d) => d.id === 'd-s').closedAt === null && (await closeItems(ip)).includes('テストS社'), '解約を取り消すと、S社はカードに戻る');
await I1.context.close();

step('I4 計画の残りを足す／足さない（計画は1つずつ）');
const planRows = [
  { debtId: 'd-p', amount: 30000, recordId: null },
  { debtId: 'd-r', amount: 60000, recordId: null },
];
for (const carry of [true, false]) {
  const C = await newPage();
  const cp = C.page;
  const cm = mk(cp);
  await openApp(cp, iData({ borrows: [], bonuses: [bonusRec({ allocation: planRows })], debts: [IP, IQ, IR] }), { tab: 'plan', waitToday: false });
  await cp.waitForSelector('#hb-bonus-entry');
  await cp.click('[data-action="h-bonus-open"]');
  await cm.sheetOpen();
  await cp.fill('#bn-amount', '10万');
  if (!carry) await cp.uncheck('#bn-carry');
  const expectAvail = carry ? '190,000円' : '100,000円';
  ok((await txt(cp, '#bn-avail')).includes(expectAvail), `前の計画の残り（9万）を${carry ? '足す' : '足さない'}：返済に回す額 ${expectAvail}`);
  await cp.click('#h-bonus-form button[type="submit"]');
  await cm.sheetClosed();
  const s = await cm.stored();
  ok(s.bonuses.length === 2 && s.bonuses[0].doneAt !== null && s.bonuses[0].allocation.length === 0, '前の計画は終わりにして、返していない行を外す');
  const total = s.bonuses[1].allocation.reduce((t, a) => t + a.amount, 0);
  ok(total === (carry ? 190000 : 100000) && s.bonuses[1].doneAt === null, `新しい計画の入れ先の合計 ${nf(total)}円`);
  await C.context.close();
}

step('I5 返す順番の切り替え：提案画面・ボーナスの入れ先・一括返済の記録が従う');
const I5 = await newPage();
const op = I5.page;
const om = mk(op);
await openApp(op, iData({ borrows: [], lump: 100000 }), { tab: 'plan', waitToday: false });
await op.waitForSelector('.reco');
const allocItems = async () => (await op.locator('.reco .alloc li').allInnerTexts()).map((t) => flat(t).replace(/^[0-9]+ /, ''));
{
  const t = await txt(op, '.reco');
  ok(t.includes('利率の高い順に返す') && t.includes('おすすめ') && !t.includes('設定した順番'), '初期（おすすめ）：「利率の高い順に返す」');
  const items = await allocItems();
  ok(items.length === 2 && items[0].startsWith('テストQ社') && items[0].includes('80,000円') && items[0].includes('完済') && items[1].startsWith('テストR社') && items[1].includes('20,000円'), `一括の入れ先：Q 8万（完済）→ R 2万：${items.join(' | ')}`);
}
await op.click('.hb-od-note [data-action="open-settings"]');
await op.waitForSelector('#hb-order-settings');
{
  const rows = await op.locator('#hb-order-settings .hb-od-row').evaluateAll((els) => els.map((e) => [e.innerText.replace(/\s+/g, ' ').trim(), e.getAttribute('aria-pressed')]));
  ok(rows.length === 3 && rows[0][1] === 'true' && rows[0][0].includes('選択中') && rows[1][1] === 'false', '返す順番の設定：3つ・「おすすめ」が選択中（文字つき）');
}
await op.locator('#hb-order-settings .hb-od-row', { hasText: '残高の少ない順' }).click();
await op.waitForFunction(() => document.querySelector('#hb-order-settings .hb-od-row[aria-pressed="true"]')?.innerText.includes('残高の少ない順'));
ok((await om.stored()).habit.order === 'snowball', '保存：habit.order = snowball');
{
  const t = await op.locator('#sheet').innerText();
  ok(t.includes('提案の画面・一括返済の記録・ボーナスの使い道が、この順番に従います') && t.includes('もしも'), '設定に説明（返す順番／計算について）');
}
await op.click('#sheet [data-action="close-sheet"]');
{
  const t = await txt(op, '.reco');
  ok(t.includes('残高の少ない順に返す') && t.includes('設定した順番') && t.includes('設定で選んだ順番です'), '提案画面：「残高の少ない順に返す」「設定した順番」');
  const items = await allocItems();
  ok(items[0].startsWith('テストP社') && items[0].includes('30,000円') && items[0].includes('完済') && items[1].startsWith('テストQ社') && items[1].includes('70,000円'), `一括の入れ先が変わる：P 3万（完済）→ Q 7万：${items.join(' | ')}`);
  const rec = await txt(op, '.compare tr.is-rec');
  ok(rec.includes('残高の少ない順') && rec.includes('設定した順番'), '比べる表の印も、設定の順番');
}
await tab(op, 'forecast');
ok((await txt(op, '.legend')).includes('残高の少ない順（設定した順番）'), '予測の凡例も、設定の順番');
await tab(op, 'plan');
await op.click('[data-action="h-bonus-open"]');
await om.sheetOpen();
await op.fill('#bn-amount', '20万');
ok((await rowAmts(op)).join('/') === '30,000/80,000/90,000' && (await op.locator('.hb-bn-name').first().innerText()).includes('テストP社'), `ボーナスの入れ先も、残高の少ない順（P → Q → R）：${(await rowAmts(op)).join('/')}`);
await op.click('#sheet [data-action="close-sheet"]');
await op.click('[data-action="record-lump"]');
await op.waitForFunction(() => document.getElementById('modal').open);
{
  const t = await modalText(op);
  ok(t.indexOf('テストP社') < t.indexOf('テストQ社') && t.includes('30,000円') && t.includes('70,000円'), `一括返済の記録の確認も、同じ順番：${t.slice(0, 120)}`);
}
await op.click('#modal [data-answer="yes"]');
await op.waitForFunction(() => document.getElementById('modal').open && document.getElementById('modal').innerText.includes('完済しました'));
await om.answer(false);
{
  const s = await om.stored();
  ok(s.records.map((r) => `${r.debtId}:${r.amount}:${r.type}`).join(',') === 'd-p:30000:extra,d-q:70000:extra' && s.plan.lumpSum === 0, '記録：P 3万・Q 7万（追加の返済）。今ある余剰金は 0円に戻る');
}
await I5.context.close();

step('I6 完済のお祝い（すべて完済）にも、解約の一言');
{
  const C = await newPage();
  const cp = C.page;
  const cm = mk(cp);
  await openApp(cp, iData({ debts: [{ ...IP, balance: 5000, payment: 10000 }], borrows: [] }), { tab: 'records', waitToday: false });
  await cp.waitForSelector('[data-action="add-record"]');
  await cp.click('[data-action="add-record"]');
  await cm.sheetOpen();
  await cp.click('#record-form button[type="submit"]');
  await cp.waitForFunction(() => document.getElementById('modal').open);
  const t = await modalText(cp);
  ok(t.includes('すべての会社を完済しました') && t.includes('解約がまだなら、ホームの「解約の手続き」から進められます。'), `全社完済のお祝いの最後：${t.slice(0, 90)}`);
  await cm.answer(true);
  await tab(cp, 'home');
  ok((await closeItems(cp)).join('/') === 'テストP社', 'ホームに「解約の手続き」');
  await C.context.close();
}

step('I7 バックアップ：書き出し（format 3）→ すべて消す → 読み込み で、全部が戻る');
{
  const doneRows = [
    { debtId: 'd-q', amount: 80000, recordId: 'rec-bn' },
    { debtId: 'd-r', amount: 60000, recordId: null },
  ];
  const recBn = { id: 'rec-bn', debtId: 'd-q', date: '2026-12-19', type: 'extra', amount: 80000, interest: 0, principal: 80000, balanceAfter: 0, createdAt: T0 };
  const src = iData({
    order: 'snowball',
    borrows: [{ ...CAND, payWith: 'bonus', bonusId: 'bn-1' }],
    records: [recBn],
    bonuses: [bonusRec({ allocation: doneRows, setAside: [{ name: 'テストキャリア', amount: 20000, borrowId: 'b-cand' }] })],
    debts: [IP, { ...IQ, balance: 0, closedAt: '2026-12-19' }, IR, IT],
  });
  const C = await newPage();
  const bp = C.page;
  const bm = mk(bp);
  await openApp(bp, src, { tab: 'home', waitToday: false });
  await bp.waitForSelector('#hb-bonus-plan');
  await bp.click('[data-action="open-settings"]');
  await bp.waitForSelector('#hb-bonus-settings');
  const [dl] = await Promise.all([bp.waitForEvent('download'), bp.click('#sheet [data-action="export"]')]);
  const file = join(OUT, 'backup-phase4.json');
  await dl.saveAs(file);
  const bk = readJson(file);
  ok(bk.format === 3 && bk.data.bonuses.length === 1 && bk.data.habit.order === 'snowball' && bk.data.debts.find((d) => d.id === 'd-q').closedAt === '2026-12-19' && bk.data.bonuses[0].allocation[0].recordId === 'rec-bn', '書き出し：format 3。ボーナス・返す順番・解約日・結びつきが入っている');
  await bp.click('#sheet [data-action="wipe"]');
  await bm.answer(true);
  ok((await bp.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('kanzai-navi:')).length)) === 0, '消したあと、保存データは何も残らない');
  ok((await currentTab(bp)) === 'month', '消したあとは、家計の「今月」');
  await tab(bp, 'home');
  ok((await bp.locator('#hb-bonus-plan').count()) === 0 && (await bp.locator('#hb-close').count()) === 0, '画面からも、ボーナスの計画・解約のカードが消える');
  await bp.click('[data-action="open-settings"]');
  await bp.waitForSelector('#hb-bonus-settings');
  ok((await txt(bp, '#hb-bonus-settings')).includes('まだありません'), '空の状態：ボーナスの記録は「まだありません」');
  await bp.setInputFiles('#import-file', file);
  await bp.waitForFunction(() => document.getElementById('modal').open);
  ok((await modalText(bp)).includes('ボーナスの記録 1件を読み込みます。'), '読み込みの確認に、ボーナスの記録の件数');
  await bm.answer(true);
  const back = await bm.stored();
  const pick = (d) => JSON.stringify({ debts: d.debts, records: d.records, plan: d.plan, budget: d.budget, borrows: d.borrows, bonuses: d.bonuses, habit: d.habit });
  ok(pick(back) === pick(bk.data), '読み込み後：会社・記録・家計・借り直し・ボーナス・設定（返す順番）が、書き出したときと全部同じ');
  await tab(bp, 'home');
  await bp.waitForSelector('#hb-bonus-plan');
  ok((await txt(bp, '#hb-bonus-plan')).includes('あと 1社'), '画面も戻る：ボーナスの返済計画「あと 1社」');
  await C.context.close();
}

step('I8 空の状態：会社なし・家計なし');
{
  const C = await newPage();
  const ep = C.page;
  await ep.goto(BASE);
  await ep.waitForSelector('#app:not([hidden])');
  await ep.waitForSelector('.view .card');
  ok((await ep.locator('#hb-bonus-plan, #hb-close, #hb-streak').count()) === 0, '会社なし：ホームに新しいカードは出ない');
  await tab(ep, 'plan');
  await ep.waitForSelector('#hb-bonus-entry');
  ok((await ep.locator('[data-action="h-bonus-open"]').isDisabled()) && (await txt(ep, '#hb-bonus-entry')).includes('返済中の会社がないので、使えません'), '会社なし：ボーナスの使い道は押せない。理由が書いてある');
  await ep.click('.hb-od-note [data-action="open-settings"]');
  await ep.waitForSelector('#hb-order-settings');
  ok((await txt(ep, '#hb-bonus-settings')).includes('まだありません'), '会社なし：設定の「ボーナスの記録」は「まだありません」');
  await C.context.close();
  // 家計なし（会社だけ）：ボーナスの使い道は使える。後払いの候補は「ありません」
  const D = await newPage();
  const dp = D.page;
  const dm = mk(dp);
  const noBudget = iData({ borrows: [], debts: [IP, IQ] });
  noBudget.budget.incomes = [];
  noBudget.budget.fixed = [];
  await openApp(dp, noBudget, { tab: 'plan', waitToday: false });
  await dp.waitForSelector('#hb-bonus-entry');
  await dp.click('[data-action="h-bonus-open"]');
  await dm.sheetOpen();
  await dp.fill('#bn-amount', '5万');
  ok((await txt(dp, '#h-bonus-form')).includes('支払う日が今日以降の後払いは、ありません') && (await rowAmts(dp)).join('/') === '50,000/0', `家計なし：候補は「ありません」・入れ先は動く（${(await rowAmts(dp)).join('/')}）`);
  await dp.click('#h-bonus-form button[type="submit"]');
  await dm.sheetClosed();
  ok((await dm.stored()).bonuses.length === 1, '家計なしでも、計画を保存できる');
  await D.context.close();
}

step('J 見た目：ボーナス・解約・返す順番を幅393・360、ライト・ダークで（長い名前。目で確認する）');
async function reviewBn(label, opts, width) {
  const c = await newPage({ viewport: { width, height: 800 }, ...opts });
  const p = c.page;
  const mm = mk(p);
  const small = (sel) => p.evaluate((q) => [...document.querySelectorAll(q)].filter((e) => e.getClientRects().length > 0).map((e) => ({ c: e.className || e.tagName, h: Math.round(e.getBoundingClientRect().height), w: Math.round(e.getBoundingClientRect().width) })).filter((r) => r.h < 44 || r.w < 44), sel);
  const clipped = (sel) => p.evaluate((q) => [...document.querySelectorAll(q)].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.className || e.tagName), sel);
  const LP = { ...IP, name: LONGNAME };
  const LQ = { ...IQ, name: LONGNAME.split('').reverse().join('') };
  const LS = { ...IS, name: `${LONGNAME.slice(0, 29)}S` };
  const cand = { ...CAND, source: LONGNAME, memo: 'メモ'.repeat(40) };
  const plan = bonusRec({ setAside: [{ name: LONGNAME, amount: 30000, borrowId: null }], allocation: [{ debtId: 'd-p', amount: 30000, recordId: null }, { debtId: 'd-q', amount: 80000, recordId: null }] });
  await openApp(p, iData({ debts: [LP, LQ, IR, LS, IT], borrows: [cand], bonuses: [plan] }), { tab: 'home', waitToday: false });
  await p.waitForSelector('#hb-bonus-plan');
  ok(await noOverflow(p), `${label}：ホームは横にはみ出さない`);
  ok((await clipped('#hb-bonus-plan *, #hb-close *')).length === 0, `${label}：計画・解約のカードの文字が切れていない`);
  ok((await small('#hb-bonus-plan .btn, #hb-close .btn, .debt.is-done .btn')).length === 0, `${label}：ホームのボタンは44px以上`);
  await shot(`${label}-bn-home`, p);
  await tab(p, 'plan');
  ok((await noOverflow(p)) && (await small('#hb-bonus-entry .btn')).length === 0, `${label}：提案画面の入口：はみ出しなし・44px以上`);
  await p.click('[data-action="h-bonus-open"]');
  await mm.sheetOpen();
  await p.fill('#bn-amount', '30万');
  await p.check('input[data-bn-cand]');
  await p.click('#bn-free-add');
  await p.fill('#bn-f-name-0', LONGNAME);
  await p.fill('#bn-f-amt-0', '12345');
  ok(await noOverflow(p), `${label}：ボーナスのシートも横にはみ出さない`);
  {
    const sm = await small('#h-bonus-form .btn, #h-bonus-form .input, #h-bonus-form .hb-bn-cand, #h-bonus-form .hb-bn-carry, #h-bonus-form .icon-btn');
    ok(sm.length === 0, `${label}：シートの入力欄・ボタン・チェックの行は44px以上${sm.length ? JSON.stringify(sm) : ''}`);
    const cl = await clipped('#h-bonus-form .hb-bn-row, #h-bonus-form .hb-bn-body, #h-bonus-form .hb-bn-cand, #h-bonus-form .hb-bn-free, #h-bonus-form .hb-bn-avail, #h-bonus-form .hb-bn-line');
    ok(cl.length === 0, `${label}：シートの文字が切れていない${cl.length ? cl.join(',') : ''}`);
  }
  await shot(`${label}-bn-sheet`, p, false);
  await p.locator('#h-bonus-form button[type="submit"]').scrollIntoViewIfNeeded();
  await shot(`${label}-bn-sheet-bottom`, p, false);
  await p.click('#sheet [data-action="close-sheet"]');
  await tab(p, 'home');
  await p.locator('.hb-bn-prow [data-action="h-bonus-paid"]').first().click();
  await mm.sheetOpen();
  ok((await noOverflow(p)) && (await small('#h-paid-form .btn, #h-paid-form .input')).length === 0, `${label}：「返した」のシート：はみ出しなし・44px以上`);
  await shot(`${label}-bn-paid`, p, false);
  await p.click('#sheet [data-action="close-sheet"]');
  await p.click('[data-action="open-settings"]');
  await p.waitForSelector('#hb-order-settings');
  await p.locator('#hb-order-settings').scrollIntoViewIfNeeded();
  ok((await noOverflow(p)) && (await small('#hb-order-settings .hb-od-row, #hb-bonus-settings .icon-btn')).length === 0 && (await clipped('#hb-order-settings *, #hb-bonus-settings *')).length === 0, `${label}：設定の返す順番・ボーナスの記録：はみ出し・切れなし・44px以上`);
  await shot(`${label}-bn-settings`, p, false);
  await c.context.close();
}
await reviewBn('w393-light', {}, 393);
await reviewBn('w393-dark', { colorScheme: 'dark' }, 393);
await reviewBn('w360-light', {}, 360);
await reviewBn('w360-dark', { colorScheme: 'dark' }, 360);

// ===============================================================
// K. 出費の記録の通知（定期実行。docs/periodic-notify-design.md）
//   定期実行は、DevTools の ServiceWorker.dispatchPeriodicSyncEvent で、サービスワーカーの periodicsync を直接起こす。
//   登録（periodicSync.register）はインストールしたアプリでないとできないので、設定の画面のテストでは登録だけ差し替える。
// ===============================================================
const ORIGIN = new URL(BASE).origin;
const NO_RECORD_PREV = { title: '昨日の出費の記録がありません', body: '押すと記録の画面を開きます' };
const NO_RECORD = { title: '今日の出費を記録した？', body: '押すと記録の画面を開きます' };

/** 通知の許可を与えたページを開き、サービスワーカー（と、その中の時計）を用意する */
async function notifyPage({ now = NOW, data = baseData(), tab = 'budget', viewport, colorScheme, fakeSync = false, denied = false, notInstalled = false, swTime = '20:00' } = {}) {
  const c = await newPage({ now, ...(viewport ? { viewport } : {}), ...(colorScheme ? { colorScheme } : {}) });
  if (!denied) await c.context.grantPermissions(['notifications'], { origin: ORIGIN });
  if (fakeSync || denied) {
    await c.page.addInitScript(
      ({ denied, notInstalled }) => {
        // 定期実行の登録の差し替え。oldPush＝前の方式（プッシュ）の購読が残っている端末のつもり
        const state = { tags: [], interval: null, unsubscribed: 0 };
        window.__sync = state;
        PeriodicSyncManager.prototype.register = async function (tag, opts) {
          if (notInstalled) throw new DOMException('Permission denied.', 'NotAllowedError');
          state.tags = [tag];
          state.interval = opts.minInterval;
        };
        PeriodicSyncManager.prototype.getTags = async () => state.tags;
        PeriodicSyncManager.prototype.unregister = async (tag) => {
          state.tags = state.tags.filter((t) => t !== tag);
        };
        PushManager.prototype.getSubscription = async () => (state.unsubscribed ? null : { unsubscribe: async () => Boolean(++state.unsubscribed) });
        if (denied) {
          Object.defineProperty(Notification, 'permission', { get: () => 'denied' });
          Notification.requestPermission = async () => 'denied';
        }
      },
      { denied, notInstalled },
    );
  }
  const p = c.page;
  await openApp(p, data, { tab, waitToday: tab === 'budget' });
  await p.waitForSelector('#app:not([hidden])');
  await p.evaluate(() => navigator.serviceWorker.ready);
  const sw = c.context.serviceWorkers()[0] || (await c.context.waitForEvent('serviceworker'));
  // サービスワーカーの時計を決める（'20:00' なら 2026-12-20 の20時）
  const setTime = (hhmm) =>
    sw.evaluate((t) => {
      const Real = self.__RealDate || (self.__RealDate = Date);
      self.Date = class extends Real {
        constructor(...a) {
          super(...(a.length ? a : [t]));
        }
        static now() {
          return t;
        }
      };
    }, at(hhmm).getTime());
  await setTime(swTime);
  const cdp = await c.context.newCDPSession(p);
  const regs = [];
  cdp.on('ServiceWorker.workerRegistrationUpdated', (e) => regs.push(...e.registrations));
  await cdp.send('ServiceWorker.enable');
  for (let i = 0; i < 30 && !regs.length; i++) await p.waitForTimeout(100);
  const notices = () => sw.evaluate(async () => (await self.registration.getNotifications()).map((x) => ({ title: x.title, body: x.body, tag: x.tag, data: x.data })));
  const lastNotice = async () => {
    for (let i = 0; i < 50; i++) {
      const list = await notices();
      if (list.length) return { ...list[list.length - 1], count: list.length };
      await p.waitForTimeout(100);
    }
    return null;
  };
  const readLog = () =>
    p.evaluate(async () => {
      const res = await (await caches.open('kanzai-synclog')).match(new URL('kanzai-synclog.json', location.href).href);
      return res ? res.json() : [];
    });
  /** 定期実行を直接起こし、動いた記録が増えるのを待って、出た通知を返す（なければ null。前の通知は先に閉じる） */
  const fire = async (hhmm) => {
    if (hhmm) await setTime(hhmm);
    await sw.evaluate(async () => {
      for (const x of await self.registration.getNotifications()) x.close();
    });
    const before = JSON.stringify(await readLog());
    await cdp.send('ServiceWorker.dispatchPeriodicSyncEvent', { origin: ORIGIN, registrationId: regs[0].registrationId, tag: 'kanzai-remind' });
    for (let i = 0; i < 50 && JSON.stringify(await readLog()) === before; i++) await p.waitForTimeout(100);
    const log = await readLog();
    ok(JSON.stringify(log) !== before, `（定期実行が動いた：${hhmm || swTime}・${log[0]?.shown}）`);
    const list = await notices();
    return list.length ? { ...list[list.length - 1], count: list.length } : null;
  };
  return { ...c, p, sw, fire, setTime, readLog, lastNotice, notices };
}

step('K1 知らせる文：時刻（今日／昨日）と、記録の状況（定期実行を直接起こす）');
const K1 = await notifyPage();
{
  const { p, fire } = K1;
  const km = mk(p);
  const same = (n, want) => Boolean(n) && n.title === want.title && n.body === want.body;
  const f0 = await waitFlags(p, { date: '2026-12-20' });
  ok(JSON.stringify(f0) === JSON.stringify({ date: '2026-12-20', count: 0, zero: false, prevMissing: true }), `開いたときの状況：${JSON.stringify(f0)}（金額・名前は入らない）`);
  let nt = await fire('20:01');
  ok(same(nt, NO_RECORD), `夜・今日の記録なし：「${nt?.title}」`);
  ok(nt.tag === 'kanzai-remind' && nt.data?.url === './?open=spend', `tag は kanzai-remind、押したら ./?open=spend（${nt.tag}・${nt.data?.url}）`);
  ok(same(await fire('18:00'), NO_RECORD), '18:00 ちょうどからは「今日」');
  ok(same(await fire('17:59'), NO_RECORD_PREV), '17:59 までは「昨日」');
  ok(same(await fire('00:05'), NO_RECORD_PREV), '0時すぎも「昨日」');
  // 1タップで記録 → 夜は通知しない
  await km.qkBtn('テストコンビニ').click();
  await waitFlags(p, { count: 1 });
  ok((await fire('21:00')) === null, '夜・今日の記録あり：通知しない');
  ok(same(await fire('09:00'), NO_RECORD_PREV), '朝・今日だけ記録して昨日はなし：「昨日」を知らせる');
  await p.click('#toast .toast-btn').catch(() => {});
  // 状況を直接入れて、残りの組み合わせを確かめる
  const put = (f) => p.evaluate(async (f) => (await caches.open('kanzai-flags')).put(new URL('kanzai-flags.json', location.href).href, new Response(JSON.stringify(f))), f);
  await put({ date: '2026-12-20', count: 0, zero: true, prevMissing: false });
  ok((await fire('22:00')) === null, '夜・「出費なし」の日：通知しない');
  ok((await fire('08:00')) === null, '朝・昨日の記録あり：通知しない');
  await put({ date: '2026-12-19', count: 3, zero: false, prevMissing: true });
  ok((await fire('08:30')) === null, '朝・今日はまだ開いていないが、昨日は記録ずみ：通知しない');
  ok(same(await fire('20:30'), NO_RECORD), '夜・今日はまだ開いていない：「今日」を知らせる');
  await put({ date: '2026-12-19', count: 0, zero: false, prevMissing: false });
  ok(same(await fire('08:10'), NO_RECORD_PREV), '朝・昨日は開いたが記録なし：「昨日」を知らせる');
  await put({ date: '2026-12-17', count: 2, zero: false, prevMissing: false });
  ok(same(await fire('08:20'), NO_RECORD_PREV), '朝・3日前から開いていない：「昨日」を知らせる');
  await put({ date: '2026-12-19', count: 2, zero: false, streak: 20 });
  nt = await fire('20:40');
  ok(same(nt, NO_RECORD), '古い版の状況（streak）が残っていても、連続の言葉は出ない');
  // 動いた記録：20件まで。金額・名前は入らない
  for (let m = 10; m < 20; m++) await fire(`21:${m}`);
  const log = await K1.readLog();
  ok(log.length === 20 && log[0].at > log[1].at && Object.keys(log[0]).sort().join() === 'at,shown', `動いた記録は新しい順に20件まで（${log.length}件。中身は時刻と種類だけ）`);
}

step('K2 通知を押す：開いているアプリは家計の「今月」へ。開いていなければ ./?open=spend で開く');
{
  const { p, sw } = K1;
  await tab(p, 'home');
  await p.waitForSelector('[data-vtab="home"][aria-pressed="true"]');
  ok((await p.locator('#today-card').count()) === 0, '（前提）今はホームを見ている');
  await K1.fire('20:00');
  await sw.evaluate(async () => {
    const [x] = await self.registration.getNotifications({ tag: 'kanzai-remind' });
    await openFromNotification(x);
  });
  await p.waitForSelector('#today-card');
  ok((await currentTab(p)) === 'month', '開いている画面がプランのホームでも、通知を押すと家計の「今月」に移る');
  // 開いていないとき：openWindow に渡す URL（テスト用のブラウザでは、本当に押した通知でないと窓を開けないので、渡す URL を確かめる）
  const url = await sw.evaluate(async () => {
    const real = { m: self.clients.matchAll, o: self.clients.openWindow };
    let opened = null;
    self.clients.matchAll = async () => [];
    self.clients.openWindow = async (u) => {
      opened = u;
      return null;
    };
    try {
      await openFromNotification({ data: { url: './?open=spend' } });
    } finally {
      self.clients.matchAll = real.m;
      self.clients.openWindow = real.o;
    }
    return opened;
  });
  ok(url === `${BASE}?open=spend`, `開いていなければ ${url} を開く`);
  const q = await newPage();
  await openApp(q.page, baseData(), { tab: 'home', url, waitToday: false });
  await q.page.waitForSelector('#today-card');
  ok((await currentTab(q.page)) === 'month' && !q.page.url().includes('open='), `その URL で開くと（最後にホームを開いていても）家計の「今月」。URL から ?open=spend は消える（${q.page.url()}）`);
  await q.context.close();
  await K1.context.close();
}

step('K3 プランがロック中に通知を押す：ロックを待たずに、すぐ家計の「今月」');
{
  const c = await notifyPage({ tab: 'home' });
  const { p, sw } = c;
  const km = mk(p);
  await p.click('[data-action="open-settings"]');
  await p.click('[data-action="lock-setup"]');
  await p.waitForFunction(() => document.getElementById('pinpad').open);
  await km.typePin('#pinpad', '1234');
  await p.waitForFunction(() => document.querySelector('#pinpad .pin-title')?.textContent === 'もう一度入力');
  await km.typePin('#pinpad', '1234');
  await p.waitForFunction(() => document.getElementById('modal').open);
  await km.answer(false); // 指紋・顔認証は使わない
  await p.reload();
  await p.waitForSelector('#app:not([hidden])');
  await tab(p, 'vault');
  await p.waitForSelector('.vault-lock'); // プランのロックの欄を見ている
  await c.fire();
  await sw.evaluate(async () => openFromNotification((await self.registration.getNotifications())[0]));
  await p.waitForSelector('#today-card');
  ok((await currentTab(p)) === 'month' && (await p.locator('.vault-lock').count()) === 0, 'プランのロックの欄を見ていても、通知を押すとすぐ家計の「今月」');
  await tab(p, 'vault');
  await p.waitForSelector('.vault-lock');
  ok((await p.locator('[data-vtab]').count()) === 0, 'プランはロックのまま');
  await km.typePin('.vault-lock', '1234');
  await p.waitForSelector('[data-vtab]');
  ok(true, 'パスコードでプランが開く');
  await c.context.close();
}

step('K4 設定の「記録の通知」：使う → テスト通知 → 動いた記録 → 開き直し → やめる');
{
  const c = await notifyPage({ fakeSync: true, tab: 'home' });
  const { p } = c;
  const km = mk(p);
  ok((await p.evaluate(() => window.__sync.unsubscribed)) === 1, '前の方式（プッシュ）の購読が残っていたら、起動のときに外す');
  await p.click('[data-action="open-settings"]');
  await p.waitForSelector('#nt-settings');
  let t = flat(await p.locator('#nt-settings').innerText());
  ok(t.includes('記録の通知 オフ') && t.includes('データは外に出ません') && t.includes('時刻は選べません') && !t.includes('GitHub'), 'オフのとき：説明・データは出ない・時刻は選べない、の一言');
  await p.click('#nt-settings [data-action="nt-on"]');
  await p.waitForSelector('#nt-settings [data-action="nt-off"]');
  t = flat(await p.locator('#nt-settings').innerText());
  ok(t.includes('記録の通知 オン') && t.includes('動いた記録（0件）'), '使うと「オン」になり、動いた記録は0件');
  const st = await p.evaluate(() => window.__sync);
  ok(st.tags.join() === 'kanzai-remind' && st.interval === 12 * 3600 * 1000, `定期実行に登録した（${st.tags}・${st.interval / 3600000}時間）`);
  await p.click('#nt-settings [data-action="nt-test"]');
  const nt = await c.lastNotice();
  ok(nt && nt.title === NO_RECORD.title && nt.tag === 'kanzai-remind', `テスト通知：今の時刻の文（「${nt?.title}」）`);
  ok((await c.readLog()).length === 0, 'テスト通知は、動いた記録に残らない');
  await c.fire('21:30');
  await c.fire('07:05');
  await p.click('#sheet [data-action="close-sheet"]');
  await p.click('[data-action="open-settings"]');
  await p.click('#nt-settings summary');
  t = flat(await p.locator('#nt-settings').innerText());
  ok(t.includes('動いた記録（2件）') && /7:05：「昨日の出費」を通知/.test(t) && /21:30：「今日の出費」を通知/.test(t), `動いた記録に時刻と内容が出る（${flat(await p.locator('.nt-log').innerText())}）`);
  ok(await noOverflow(p), '設定は横にはみ出さない');
  const small = await p.evaluate(() => [...document.querySelectorAll('#nt-settings .btn, #nt-settings summary')].map((e) => ({ c: e.textContent.trim(), h: Math.round(e.getBoundingClientRect().height) })).filter((r) => r.h < 44));
  ok(small.length === 0, `ボタンは44px以上${small.length ? JSON.stringify(small) : ''}`);
  await p.locator('.nt-log').scrollIntoViewIfNeeded();
  await shot('w393-light-notify-on', p, false);
  // 登録が消えていても（差し替えは開き直すと空になる）、「使う」にしてあれば入れ直す
  await p.reload();
  await p.waitForSelector('#app:not([hidden])');
  await p.waitForFunction(() => window.__sync.tags.length === 1);
  ok(true, '定期実行の登録が消えていたら、開いたときに入れ直す');
  await p.click('[data-action="open-settings"]');
  await p.click('#nt-settings [data-action="nt-off"]');
  await p.waitForSelector('#nt-settings [data-action="nt-on"]');
  ok((await p.evaluate(() => window.__sync.tags.length)) === 0 && (await km.toastText()) === '記録の通知をやめました', 'やめると登録が外れて「オフ」に戻る');

  step('K5 すべてのデータを消す：記録の状況と動いた記録も消え、通知も止まる');
  await p.click('#nt-settings [data-action="nt-on"]');
  await p.waitForSelector('#nt-settings [data-action="nt-off"]');
  const keys = () => p.evaluate(async () => (await caches.keys()).filter((k) => k === 'kanzai-flags' || k === 'kanzai-synclog').length);
  ok((await keys()) === 2, '消す前：kanzai-flags と kanzai-synclog がある');
  await p.click('[data-action="wipe"]');
  await p.waitForFunction(() => document.getElementById('modal').open);
  ok((await modalText(p)).includes('記録の通知も止めます'), '確認に「記録の通知も止めます」');
  await km.answer(true);
  await p.waitForFunction(() => document.getElementById('toast').textContent.includes('すべてのデータを消しました'));
  ok((await keys()) === 0, 'どちらも消えた');
  ok((await p.evaluate(() => window.__sync.tags.length)) === 0 && (await p.evaluate(() => localStorage.getItem('kanzai-navi:notify-on'))) === null, '登録も「使う」の印も消えた');
  await c.context.close();
}

step('K6 通知が許可されていない・インストールしていないとき。幅360・ダークの見た目');
{
  const c = await notifyPage({ denied: true, tab: 'home', viewport: { width: 360, height: 800 }, colorScheme: 'dark' });
  const { p } = c;
  await p.click('[data-action="open-settings"]');
  await p.waitForSelector('#nt-settings');
  const t = flat(await p.locator('#nt-settings').innerText());
  ok(t.includes('オフ（許可されていません）') && t.includes('「アプリ情報」→「通知」をオン') && (await p.locator('#nt-settings [data-action="nt-on"]').count()) === 0, '許可されていない：「オフ（許可されていません）」と直し方。使うボタンは出さない');
  ok(await noOverflow(p), '幅360でも横にはみ出さない');
  await p.locator('#nt-settings').scrollIntoViewIfNeeded();
  await shot('w360-dark-notify-denied', p, false);
  await c.context.close();
}
{
  const c = await notifyPage({ fakeSync: true, notInstalled: true, tab: 'home', viewport: { width: 360, height: 800 }, colorScheme: 'dark' });
  const { p } = c;
  await p.click('[data-action="open-settings"]');
  await p.click('#nt-settings [data-action="nt-on"]');
  await p.waitForFunction(() => document.getElementById('modal').open);
  ok((await modalText(p)).includes('アイコンから開いて'), 'インストールしていない：アイコンから開くように案内する');
  await c.context.close();
}
{
  const c = await notifyPage({ fakeSync: true, tab: 'home', viewport: { width: 360, height: 800 }, colorScheme: 'dark' });
  const { p } = c;
  await c.fire('21:30');
  await p.click('[data-action="open-settings"]');
  await p.click('#nt-settings [data-action="nt-on"]');
  await p.waitForSelector('#nt-settings [data-action="nt-off"]');
  await p.click('#nt-settings summary');
  ok(await noOverflow(p), '幅360・ダーク：オンのときも横にはみ出さない');
  const clipped = await p.evaluate(() => [...document.querySelectorAll('#nt-settings .btn, #nt-settings .set-row, #nt-settings .tag')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent.trim()));
  ok(clipped.length === 0, `文字が切れていない${clipped.length ? clipped.join(',') : ''}`);
  await p.locator('.nt-log').scrollIntoViewIfNeeded();
  await shot('w360-dark-notify-on', p, false);
  await c.context.close();
}

// ===============================================================
// L. 家計側から借金を消す（2.0.0 フェーズ3。docs/finance-design.md の「5」）
// ===============================================================
step('L1 家計側の画面に「借」「返済」「完済」「上乗せ」「会社」の文字が出ない（今月・収支・履歴・もしも・設定〔ロック中〕・空の状態）');
{
  const DEBT_WORDS = ['借', '返済', '完済', '上乗せ', '会社'];
  // 画面に見える文字と、読み上げ用の名前（aria-label・title）を集める
  const screenText = (p, sel) =>
    p.evaluate((q) => {
      const root = document.querySelector(q);
      if (!root) return '';
      const attrs = [...root.querySelectorAll('[aria-label], [title]')].map((e) => `${e.getAttribute('aria-label') || ''} ${e.getAttribute('title') || ''}`);
      return `${root.innerText} ${attrs.join(' ')}`;
    }, sel);
  const noDebtWords = async (p, sel, label) => {
    const t = flat(await screenText(p, sel));
    const found = DEBT_WORDS.filter((w) => t.includes(w));
    ok(t.length > 0 && found.length === 0, `${label}：借金の語が出ない${found.length ? `（出ている：${found.join('・')}）` : ''}`);
  };
  const lockWith = async (p, pin) => {
    const x = mk(p);
    await p.click('[data-action="open-settings"]');
    await p.click('[data-action="lock-setup"]');
    await p.waitForFunction(() => document.getElementById('pinpad').open);
    await x.typePin('#pinpad', pin);
    await p.waitForFunction(() => document.querySelector('#pinpad .pin-title')?.textContent === 'もう一度入力');
    await x.typePin('#pinpad', pin);
    await p.waitForFunction(() => document.getElementById('modal').open);
    await x.answer(false); // 指紋・顔認証は使わない
    await p.reload(); // 読み直すとプランはロックに戻る
    await p.waitForSelector('#app:not([hidden])');
  };
  const checkAll = async (p, label) => {
    // 今月（内訳・表も開く）
    await tab(p, 'month');
    await p.waitForSelector('#today-card, .empty');
    for (const sel of ['details.breakdown summary', '.table-view summary']) if (await p.locator(sel).count()) await p.click(sel);
    await noDebtWords(p, '#view', `${label}：今月`);
    await noDebtWords(p, '.topbar', `${label}：上のバー`);
    // 収支
    await tab(p, 'items');
    await noDebtWords(p, '#view', `${label}：収支`);
    // 履歴
    await tab(p, 'history');
    await noDebtWords(p, '#view', `${label}：履歴`);
    // もしも（変更を1つ足した結果も）
    await tab(p, 'whatif');
    await noDebtWords(p, '#view', `${label}：もしも`);
    await p.click('[data-action="b-wi-add"]');
    await p.waitForFunction(() => document.getElementById('sheet').open);
    await noDebtWords(p, '#sheet', `${label}：もしもの仮の項目のシート`);
    await p.fill('#wd-name', 'テスト習い事');
    await p.fill('#wd-amount', '8000');
    await p.click('#sheet form button[type="submit"]');
    await p.waitForFunction(() => !document.getElementById('sheet').open);
    await noDebtWords(p, '#view', `${label}：もしも（変更を足したあと）`);
    // 設定（ロック中）
    await p.click('[data-action="open-settings"]');
    await p.waitForSelector('#settings-root');
    await noDebtWords(p, '#settings-root', `${label}：設定（ロック中）`);
    await p.click('[data-action="close-sheet"]');
    await p.waitForFunction(() => !document.getElementById('sheet').open);
  };

  // 借入・後払い（今の期間に支払う日）・上乗せ・返済の記録・終わった期間の履歴がそろったデータ
  const d = hData({ borrows: [CAND], sources: [{ id: 'ls-1', name: 'テストキャリア', payDay: 28 }] });
  d.budget.spends = baseData().budget.spends;
  d.plan.monthlyExtra = 5000;
  const c = await newPage();
  const p = c.page;
  await openApp(p, d);
  await lockWith(p, '1234');
  ok((await p.locator('.vault-lock').count()) === 0 && (await currentTab(p)) === 'month', '（前提）ロックを設定して読み直した。起動は今月');
  {
    // 金額は伏せずに出す：その他の固定費 ＝ 借入の返済＋後払い＋上乗せ（数字は budget.js の publicAmounts と照らし合わせる）
    await tab(p, 'items');
    const other = flat(await txt(p, '#b-fixed-other'));
    const a = await p.evaluate(async () => {
      const b = await import('./js/budget.js');
      const data = JSON.parse(localStorage.getItem('kanzai-navi:data'));
      const per = b.periodOf(data.budget.settings, '2026-12-20');
      const raw = b.periodAmounts(data, per);
      const pub = b.publicAmounts(raw);
      return { raw: { fixed: raw.fixed, extra: raw.extra, free: raw.free }, pub: { fixed: pub.fixed, free: pub.free, other: pub.fixedLines.find((l) => l.id === 'auto-other')?.amount } };
    });
    ok(a.pub.other > 0 && other.includes(`${a.pub.other.toLocaleString('ja-JP')}円`), `収支の「その他の固定費」：${other}（計算：${a.pub.other}円）`);
    ok(a.pub.fixed === a.raw.fixed + a.raw.extra && a.pub.free === a.raw.free, `固定費の合計は上乗せを含み（${a.pub.fixed}）、自由に使える額は変わらない（${a.pub.free}）`);
  }
  await checkAll(p, 'データあり');
  await shot('w393-light-finance-items', p, false);
  // プランは、ロックのまま
  await tab(p, 'vault');
  await p.waitForSelector('.vault-lock');
  ok((await p.locator('[data-vtab]').count()) === 0, '家計を全部見ても、プランはロックのまま');
  await c.context.close();

  // 空の状態（家計に何も入れていない。借入だけある）
  const e = hData();
  e.budget.incomes = [];
  e.budget.fixed = [];
  e.budget.spends = [];
  e.plan.monthlyExtra = 5000;
  const c2 = await newPage();
  const p2 = c2.page;
  await openApp(p2, e, { waitToday: false });
  await p2.waitForSelector('#app:not([hidden])');
  await lockWith(p2, '1234');
  await tab(p2, 'month');
  await p2.waitForSelector('.empty');
  ok((await txt(p2, '.empty')).includes('収入と固定費を入れましょう'), '（前提）空の状態の案内が出ている');
  await noDebtWords(p2, '#view', '空の状態：今月');
  await tab(p2, 'items');
  ok((await p2.locator('#b-fixed-other').count()) === 1, '空の状態でも、借入・上乗せの分は「その他の固定費」として収支に入る');
  await noDebtWords(p2, '#view', '空の状態：収支');
  for (const t of ['history', 'whatif']) {
    await tab(p2, t);
    await noDebtWords(p2, '#view', `空の状態：${t === 'history' ? '履歴' : 'もしも'}`);
  }
  await p2.click('[data-action="open-settings"]');
  await p2.waitForSelector('#settings-root');
  await noDebtWords(p2, '#settings-root', '空の状態：設定（ロック中）');
  await c2.context.close();
}

console.log('\n---- コンソールのエラー・警告 ----');
console.log(problems.length ? problems.join('\n') : '（なし）');
if (problems.length) throw new Error('NG: コンソールにエラー・警告が出ている');
await browser.close();
server.close();
console.log('\nALL DONE');
