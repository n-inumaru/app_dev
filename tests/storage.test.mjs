// 保存データの検証（sanitize）とバックアップのテスト。実行：npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BACKUP_FORMAT, BUDGET_LIMITS, BUDGET_TABS, VAULT_TABS, migrateTabPrefs, HABIT_LIMITS, cascadeDeleteBonus, cascadeDeleteBorrow, cascadeDeleteDebt, cascadeDeleteRecord, countDebtLinks, emptyBudget, emptyData, emptyHabit, initialLaterSources, initialQuick, loadData, makeBackup, readBackup, saveData, sanitizeBudget, sanitizeData, sanitizeHabit } from '../js/storage.js';
import { FIXED_CATEGORIES, SPEND_CATEGORIES } from '../js/budget.js';
import { bonusRecord, debt, deepFreeze, entry, fixed, income, later, loan, NOW, resetIds, scenario, spend } from './fixtures.mjs';

const clone = (o) => JSON.parse(JSON.stringify(o));

/** 保存・バックアップに載るものをすべて入れたデータ */
function fullData() {
  const { data, bonus, rent, lunch } = scenario();
  data.budget.spends.push(spend({ date: '2026-12-01', amount: 3000, category: 'food', memo: 'テストの昼' }), spend({ date: '2026-12-02', amount: 800 }));
  data.budget.overrides['2026-11-25'] = { income: { [bonus.id]: 550000 }, fixed: { [rent.id]: 82000 }, uses: { [lunch.id]: 20 } };
  data.budget.snapshots['2026-10-23'] = { start: '2026-10-23', end: '2026-11-24', income: 250000, fixed: 100000, savings: 20000, extra: 5000, free: 125000, spent: 130000, leftover: -5000, closedAt: NOW };
  data.records = [];
  // 習慣づくり（format 3）
  const [a] = data.debts;
  data.borrows = [loan({ debtId: a.id, date: '2026-12-02', amount: 20000, memo: 'テストの借入' }), later({ date: '2026-12-03', amount: 4000, dueDate: '2027-01-31' })];
  data.bonuses = [bonusRecord({ date: '2026-12-10', amount: 300000, setAside: [{ name: 'テストの予備', amount: 30000, borrowId: null }, { name: 'キャリア決済', amount: 4000, borrowId: data.borrows[1].id }], allocation: [{ debtId: a.id, amount: 100000, recordId: null }] })];
  data.habit = { since: '2026-12-01', celebrated: 7, order: 'snowball', laterSources: [{ id: 'later-x', name: 'テスト後払い', payDay: 10 }] };
  data.budget.quick = [{ id: 'q1', label: 'テスト', amount: 500, category: 'food' }, { id: 'q2', label: '金額なし', amount: null, category: '' }];
  data.budget.zeroDays = ['2026-12-04', '2026-12-06'];
  return data;
}

// ---------------- 初期値 ----------------

test('初期値：家計（budget）は空で、給料日25日・前倒しON・貯金0円', () => {
  assert.deepEqual(emptyBudget(), {
    settings: { payday: 25, shiftEarly: true, savings: { mode: 'amount', value: 0 }, since: null },
    incomes: [],
    fixed: [],
    entries: [],
    overrides: {},
    spends: [],
    snapshots: {},
    quick: [
      { id: 'quick-konbini', label: 'コンビニ', amount: null, category: 'food' },
      { id: 'quick-drink', label: '飲み物', amount: null, category: 'food' },
      { id: 'quick-dinner', label: '夕飯', amount: null, category: 'food' },
      { id: 'quick-party', label: '飲み会', amount: null, category: 'social' },
    ],
    zeroDays: [],
  });
  assert.deepEqual(emptyData().budget, emptyBudget());
  assert.notEqual(emptyBudget(), emptyBudget()); // 毎回新しいもの（使い回さない）
});

test('budget がない古い保存データを読むと、家計は初期値になり、借入のデータはそのまま', () => {
  resetIds();
  const old = { version: 1, debts: [debt({ name: 'テストA社' })], records: [], plan: { lumpSum: 1000, monthlyExtra: 2000 }, meta: { createdAt: NOW, updatedAt: NOW, lastBackupAt: null } };
  const d = sanitizeData(old);
  assert.deepEqual(d.budget, emptyBudget());
  assert.equal(d.debts.length, 1);
  assert.deepEqual(d.plan, { lumpSum: 1000, monthlyExtra: 2000 });
});

// ---------------- sanitize：正しいものは変えない ----------------

test('正しい家計のデータは、そのまま通る（往復しても同じ）', () => {
  const data = fullData();
  const once = sanitizeData(clone(data));
  assert.deepEqual(once.budget, data.budget);
  assert.deepEqual(sanitizeData(clone(once)).budget, once.budget); // 2回通しても同じ
});

test('sanitize は、渡されたデータを書き換えない', () => {
  const data = deepFreeze(fullData());
  sanitizeData(data);
  sanitizeBudget(data.budget, NOW);
});

// ---------------- sanitize：壊れた行は捨てる ----------------

test('壊れた行は捨てる（収入・固定費）', () => {
  resetIds();
  const ok = income({ amount: 1000 });
  const b = sanitizeBudget(
    {
      incomes: [
        ok,
        null,
        'x',
        42,
        [],
        income({ name: '' }),
        income({ name: '   ' }),
        income({ name: 123 }),
        income({ amount: -1 }),
        income({ amount: 1.5 }),
        income({ amount: 'abc' }),
        income({ amount: NaN }),
        income({ amount: null }),
        income({ amount: undefined }),
        income({ amount: BUDGET_LIMITS.yen + 1 }),
        income({ kind: 'months', months: [] }), // 支給の月がない
        income({ kind: 'months', months: [0, 13, 'x'] }), // 使える月がない
      ],
      fixed: [fixed({ amount: 500 }), undefined, fixed({ amount: -5 }), fixed({ name: '' }), fixed({ amount: {} })],
    },
    NOW,
  );
  assert.deepEqual(b.incomes.map((i) => i.id), [ok.id]);
  assert.equal(b.fixed.length, 1);
});

test('壊れた行は捨てる（変わる収入・出費は、日付が実在しないものも捨てる）', () => {
  resetIds();
  const b = sanitizeBudget(
    {
      entries: [entry({ date: '2026-12-05', amount: 100 }), entry({ date: '2026-02-30' }), entry({ date: '2026/12/05' }), entry({ date: 20261205 }), entry({ amount: -1 }), entry({ amount: '' }), null],
      spends: [spend({ amount: 100 }), spend({ date: '2026-13-01', amount: 1 }), spend({ date: '', amount: 1 }), spend({ amount: 0.5 }), spend({ amount: Infinity }), 'x'],
    },
    NOW,
  );
  assert.equal(b.entries.length, 1);
  assert.equal(b.spends.length, 1);
  assert.equal(b.spends[0].amount, 100);
});

test('配列でないものが来ても止まらない', () => {
  for (const bad of [null, undefined, 'x', 5, [], { incomes: 'x', fixed: 3, entries: {}, spends: null, overrides: [], snapshots: 'x', settings: 'x' }]) {
    assert.deepEqual(sanitizeBudget(bad, NOW), emptyBudget());
  }
});

// ---------------- sanitize：直せるものは直す ----------------

test('設定：給料日・前倒し・貯金・since。範囲外は初期値に戻す', () => {
  const s = (settings) => sanitizeBudget({ settings }, NOW).settings;
  assert.deepEqual(s({ payday: 0, shiftEarly: false, savings: { mode: 'percent', value: 10 }, since: '2026-11-25' }), { payday: 0, shiftEarly: false, savings: { mode: 'percent', value: 10 }, since: '2026-11-25' });
  assert.equal(s({ payday: 31 }).payday, 31);
  assert.equal(s({ payday: 32 }).payday, 25);
  assert.equal(s({ payday: -1 }).payday, 25);
  assert.equal(s({ payday: 15.5 }).payday, 25);
  assert.equal(s({ payday: 'x' }).payday, 25);
  assert.equal(s({ payday: '10' }).payday, 10); // 数字の文字列は読める
  assert.equal(s({ shiftEarly: 'no' }).shiftEarly, true);
  assert.equal(s({ since: '2026-02-30' }).since, null);
  assert.equal(s({ since: '2026-11-25T00:00' }).since, null);
  assert.deepEqual(s({ savings: { mode: 'percent', value: 101 } }).savings, { mode: 'percent', value: 0 }); // 100%を超える
  assert.deepEqual(s({ savings: { mode: 'percent', value: 100 } }).savings, { mode: 'percent', value: 100 });
  assert.deepEqual(s({ savings: { mode: 'amount', value: 123456 } }).savings, { mode: 'amount', value: 123456 });
  assert.deepEqual(s({ savings: { mode: 'weird', value: 5 } }).savings, { mode: 'amount', value: 5 });
  assert.deepEqual(s({ savings: { mode: 'amount', value: -5 } }).savings, { mode: 'amount', value: 0 });
});

test('項目の種類・カテゴリ・間隔・月・曜日。使えない値は初期値に直る', () => {
  resetIds();
  const b = sanitizeBudget(
    {
      incomes: [income({ kind: 'weird', amount: 1, months: [12, 6, 6, 99, '3'], day: 40 })],
      fixed: [
        fixed({ amount: 1, category: 'nope', kind: 'weird', every: 5, dueMonth: 13, dueDay: 0, mode: 'weird', uses: { by: 'weird', days: [1, 1, 9, 'x', 6], skipHolidays: 'yes', count: 400 } }),
        fixed({ amount: 2, kind: 'uses', uses: undefined }),
        fixed({ amount: 3, kind: 'uses', uses: { by: 'count', days: [], skipHolidays: false, count: 4 } }),
        fixed({ amount: 4, kind: 'periodic', every: 6, dueMonth: 11, dueDay: 30, mode: 'spread', category: 'insurance' }),
      ],
    },
    NOW,
  );
  const i = b.incomes[0];
  assert.deepEqual([i.kind, i.months, i.day], ['monthly', [3, 6, 12], 1]);
  const [f1, f2, f3, f4] = b.fixed;
  assert.deepEqual([f1.category, f1.kind, f1.every, f1.dueMonth, f1.dueDay, f1.mode], ['other', 'monthly', 12, 1, 1, 'lump']);
  assert.deepEqual(f1.uses, { by: 'weekdays', days: [1, 6], skipHolidays: true, count: 0 });
  assert.deepEqual(f2.uses, { by: 'weekdays', days: [1, 2, 3, 4, 5], skipHolidays: true, count: 0 }); // 月〜金・祝日を除く
  assert.deepEqual(f3.uses, { by: 'count', days: [], skipHolidays: false, count: 4 });
  assert.deepEqual([f4.kind, f4.every, f4.dueMonth, f4.dueDay, f4.mode, f4.category], ['periodic', 6, 11, 30, 'spread', 'insurance']);
});

test('カテゴリ：固定費は一覧にあるものだけ（なければ「その他」）、出費は一覧にあるものだけ（なければ「なし」）', () => {
  resetIds();
  const b = sanitizeBudget(
    {
      fixed: FIXED_CATEGORIES.map((c) => fixed({ amount: 1, category: c.key })).concat([fixed({ amount: 1, category: '住居' })]),
      spends: SPEND_CATEGORIES.map((c) => spend({ amount: 1, category: c.key })).concat([spend({ amount: 1, category: 'x' }), spend({ amount: 1, category: undefined }), spend({ amount: 1 })]),
    },
    NOW,
  );
  assert.deepEqual(b.fixed.map((f) => f.category), [...FIXED_CATEGORIES.map((c) => c.key), 'other']);
  assert.deepEqual(b.spends.map((s) => s.category), [...SPEND_CATEGORIES.map((c) => c.key), '', '', '']);
});

test('文字：前後の空白を取り、長さを制限する（絵文字を途中で切らない）', () => {
  resetIds();
  const b = sanitizeBudget(
    {
      incomes: [income({ name: '  テスト給与  ', amount: 1 }), income({ name: 'あ'.repeat(50), amount: 1 }), income({ name: '😀'.repeat(40), amount: 1 })],
      entries: [entry({ amount: 1, memo: 'メ'.repeat(150) }), entry({ amount: 1, memo: 5 })],
    },
    NOW,
  );
  assert.equal(b.incomes[0].name, 'テスト給与');
  assert.equal(b.incomes[1].name, 'あ'.repeat(30));
  assert.equal(b.incomes[2].name, '😀'.repeat(30)); // 30文字（サロゲートペアの途中で切れない）
  assert.equal(b.entries[0].memo, 'メ'.repeat(100));
  assert.equal(b.entries[1].memo, '');
  // HTML の記号は、保存では変えない（画面に出すときに esc() で無害にする）
  assert.equal(sanitizeBudget({ fixed: [fixed({ name: '<b>"A"&\'B\'</b>', amount: 1 })] }, NOW).fixed[0].name, '<b>"A"&\'B\'</b>');
});

test('id：使えない・重なった id は新しく振る（__proto__ も使わせない）', () => {
  resetIds();
  const b = sanitizeBudget(
    {
      incomes: [income({ id: 'same', amount: 1 }), income({ id: 'same', amount: 2 }), income({ id: 'bad id!', amount: 3 }), income({ id: '__proto__', amount: 4 }), income({ id: '', amount: 5 }), income({ id: 'a'.repeat(65), amount: 6 }), income({ id: 123, amount: 7 })],
    },
    NOW,
  );
  const ids = b.incomes.map((i) => i.id);
  assert.equal(ids[0], 'same');
  assert.equal(new Set(ids).size, 7);
  assert.ok(ids.slice(1).every((id) => id !== 'same' && id !== '__proto__' && /^[A-Za-z0-9_-]{1,64}$/.test(id)));
  assert.equal(Object.getPrototypeOf(b.incomes[3]), Object.prototype);
});

test('日時（createdAt など）が壊れていたら、読み込んだ時刻に直す', () => {
  resetIds();
  const b = sanitizeBudget({ incomes: [income({ amount: 1, createdAt: 'あした', updatedAt: undefined })], spends: [spend({ amount: 1, createdAt: 5 })] }, NOW);
  assert.equal(b.incomes[0].createdAt, NOW);
  assert.equal(b.incomes[0].updatedAt, NOW);
  assert.equal(b.spends[0].createdAt, NOW);
});

// ---------------- sanitize：上書きと履歴 ----------------

test('上書き：見つからない項目・形の違う値・実在しない期間キーは捨て、空になった期間は残さない', () => {
  resetIds();
  const inc = income({ amount: 1 });
  const fx = fixed({ amount: 1 });
  const uses = fixed({ amount: 1, kind: 'uses' });
  const b = sanitizeBudget(
    {
      incomes: [inc],
      fixed: [fx, uses],
      overrides: {
        '2026-11-25': { income: { [inc.id]: 5, ghost: 9, [fx.id]: 7 }, fixed: { [fx.id]: '6', [uses.id]: 1, [inc.id]: 3 }, uses: { [uses.id]: 20, [fx.id]: 2, ghost: 1 } },
        '2026-12-25': { income: { [inc.id]: -1 }, fixed: { [fx.id]: 1.5 }, uses: { [uses.id]: 400 } }, // どれも使えない → 期間ごと捨てる
        '2026-02-30': { income: { [inc.id]: 1 }, fixed: {}, uses: {} },
        '2027-01-25': 'x',
        '2027-02-25': null,
        '2027-03-25': { fixed: { [fx.id]: 0 } }, // 0円への上書きは有効。income・uses がなくてもよい
      },
    },
    NOW,
  );
  assert.deepEqual(b.overrides, {
    '2026-11-25': { income: { [inc.id]: 5 }, fixed: { [fx.id]: 6, [uses.id]: 1 }, uses: { [uses.id]: 20 } },
    '2027-03-25': { income: {}, fixed: { [fx.id]: 0 }, uses: {} },
  });
});

test('履歴：正しいものは通し、必要な数字が欠けた・期間が逆・日付が実在しないものは捨てる。マイナスの使えた額・余りは残す', () => {
  // 開始日（キー）から1か月後の前日までの、正しい履歴の1行
  const snap = (start, end, over = {}) => ({ start, end, income: 1, fixed: 2, savings: 3, extra: 4, free: -5, spent: 6, leftover: -11, closedAt: NOW, ...over });
  const ok = snap('2026-10-23', '2026-11-24');
  const b = sanitizeBudget(
    {
      snapshots: {
        '2026-10-23': ok,
        '2026-11-25': snap('ignored', '2026-12-24'), // start は、キーに合わせる
        '2026-12-25': snap('2026-12-25', '2026-12-01'), // 終了日が開始日より前
        '2027-01-25': snap('2027-01-25', '2027-02-30'), // 終了日が実在しない
        '2027-02-25': snap('2027-02-25', '2027-03-24', { income: undefined }),
        '2027-03-25': snap('2027-03-25', '2027-04-24', { spent: -1 }), // 使った額はマイナスにならない
        '2027-04-25': snap('2027-04-25', '2027-05-24', { free: 'x' }),
        '2027-05-25': snap('2027-05-25', '2027-06-24', { closedAt: 'broken' }), // 日時は直せる
        '2027-13-25': snap('2027-13-25', '2027-14-24'), // キーが実在しない
        '2027-06-25': null,
        '2027-07-25': 'x',
      },
    },
    NOW,
  );
  assert.deepEqual(Object.keys(b.snapshots), ['2026-10-23', '2026-11-25', '2027-05-25']);
  assert.deepEqual(b.snapshots['2026-10-23'], ok);
  assert.equal(b.snapshots['2026-11-25'].start, '2026-11-25');
  assert.equal(b.snapshots['2027-05-25'].closedAt, NOW);
});

// ---------------- sanitize：上限 ----------------

test('上限：収入・固定費は200件まで（先頭を残す）', () => {
  resetIds();
  const many = Array.from({ length: 250 }, (_, i) => income({ name: `テスト${i}`, amount: 1 }));
  const b = sanitizeBudget({ incomes: many, fixed: Array.from({ length: 250 }, () => fixed({ amount: 1 })) }, NOW);
  assert.equal(b.incomes.length, 200);
  assert.equal(b.incomes[0].name, 'テスト0');
  assert.equal(b.incomes[199].name, 'テスト199');
  assert.equal(b.fixed.length, 200);
});

test('上限：変わる収入は2000件、出費は20000件まで（記録は新しい方＝後ろを残す）。25000件でも速い', () => {
  resetIds();
  const entries = Array.from({ length: 2100 }, (_, i) => entry({ date: '2026-12-05', amount: i, memo: `${i}` }));
  const spends = Array.from({ length: 25000 }, (_, i) => spend({ date: '2026-12-05', amount: i % 5000, memo: `${i}` }));
  const t0 = performance.now();
  const b = sanitizeBudget({ entries, spends }, NOW);
  const ms = performance.now() - t0;
  assert.equal(b.entries.length, 2000);
  assert.equal(b.entries[0].memo, '100');
  assert.equal(b.entries.at(-1).memo, '2099');
  assert.equal(b.spends.length, 20000);
  assert.equal(b.spends[0].memo, '5000');
  assert.equal(b.spends.at(-1).memo, '24999');
  assert.ok(ms < 5000, `25,000件の検証に ${Math.round(ms)}ms かかった`);
});

test('上限：上書き・履歴は600期間まで（新しい期間を残す）', () => {
  resetIds();
  const inc = income({ amount: 1 });
  const overrides = {};
  const snapshots = {};
  const snap = (start, end) => ({ start, end, income: 1, fixed: 1, savings: 0, extra: 0, free: 0, spent: 0, leftover: 0, closedAt: NOW });
  for (let i = 0; i < 700; i += 1) {
    const y = 1980 + Math.floor(i / 12);
    const m = String((i % 12) + 1).padStart(2, '0');
    overrides[`${y}-${m}-25`] = { income: { [inc.id]: 1 }, fixed: {}, uses: {} };
    snapshots[`${y}-${m}-25`] = snap(`${y}-${m}-25`, `${y}-${m}-26`);
  }
  const b = sanitizeBudget({ incomes: [inc], overrides, snapshots }, NOW);
  assert.equal(Object.keys(b.overrides).length, 600);
  assert.equal(Object.keys(b.snapshots).length, 600);
  assert.ok(!('1980-01-25' in b.overrides) && '2037-12-25' in b.overrides); // 1980年1月が古い方から消え、最後の月は残る
});

test('金額の上限は10億円まで', () => {
  resetIds();
  const b = sanitizeBudget({ incomes: [income({ amount: BUDGET_LIMITS.yen }), income({ amount: BUDGET_LIMITS.yen + 1 })] }, NOW);
  assert.equal(b.incomes.length, 1);
});

// ---------------- バックアップ ----------------

test('バックアップ：format 3。家計・借り直し・ボーナス・習慣の設定を含み、ロックの設定・保存時の情報（meta）は含まない', () => {
  assert.equal(BACKUP_FORMAT, 3);
  const data = fullData();
  const obj = JSON.parse(makeBackup(data));
  assert.equal(obj.app, 'kanzai-navi');
  assert.equal(obj.format, 3);
  assert.deepEqual(Object.keys(obj.data).sort(), ['bonuses', 'borrows', 'budget', 'debts', 'habit', 'plan', 'records']);
  assert.deepEqual(obj.data.budget, data.budget);
  assert.ok(!/passcode|passkey|credential|lock|salt|hash/i.test(makeBackup(data).replace(/"app": "kanzai-navi"/, '')));
});

test('バックアップ：書き出して読み込むと、同じ家計・借入に戻る', () => {
  const data = fullData(); // 会社は scenario() の2社（借入・ボーナスの記録がその会社を指している）
  data.plan = { lumpSum: 30000, monthlyExtra: 5000 };
  const read = readBackup(makeBackup(data));
  assert.equal(read.format, 3); // 画面が「format 1 のファイルには家計が入っていない」と知らせるのに使う
  const back = read.data;
  assert.deepEqual(back.budget, data.budget);
  assert.deepEqual(back.borrows, data.borrows);
  assert.deepEqual(back.bonuses, data.bonuses);
  assert.deepEqual(back.habit, data.habit);
  assert.deepEqual(back.debts, data.debts);
  assert.deepEqual(back.plan, data.plan);
});

test('バックアップ：format 1（家計なし）のファイルも読める。家計は初期値になる', () => {
  resetIds();
  const v1 = {
    app: 'kanzai-navi',
    format: 1,
    exportedAt: '2026-11-20T12:00:00.000Z',
    data: { debts: [debt({ name: 'テストA社', balance: 80000, payment: 5000 })], records: [], plan: { lumpSum: 0, monthlyExtra: 3000 } },
  };
  const r = readBackup(JSON.stringify(v1));
  assert.equal(r.format, 1);
  assert.equal(r.exportedAt, '2026-11-20T12:00:00.000Z');
  assert.equal(r.data.debts.length, 1);
  assert.equal(r.data.debts[0].name, 'テストA社');
  assert.equal(r.data.plan.monthlyExtra, 3000);
  assert.deepEqual(r.data.budget, emptyBudget());
});

test('バックアップ：format の数字がないファイルも読める（今までどおり）', () => {
  const r = readBackup(JSON.stringify({ app: 'kanzai-navi', data: { debts: [], records: [], plan: {} } }));
  assert.equal(r.format, 1); // 数字がなければ 1 とみなす
  assert.deepEqual(r.data.budget, emptyBudget());
});

test('バックアップ：新しい format（4以上）・別のアプリ・壊れたファイルは、わかる言葉のエラーにする', () => {
  assert.throws(() => readBackup(JSON.stringify({ app: 'kanzai-navi', format: 4, data: {} })), /新しいバージョン/);
  assert.throws(() => readBackup(JSON.stringify({ app: 'other', format: 2, data: {} })), /Finance のバックアップファイルではありません/);
  assert.throws(() => readBackup(JSON.stringify({ app: 'kanzai-navi', format: 2 })), /Finance のバックアップファイルではありません/);
  assert.throws(() => readBackup('これはJSONではない'), /読み取れませんでした/);
  assert.throws(() => readBackup('null'), /Finance のバックアップファイルではありません/);
});

test('バックアップ：format 2 でも、家計が壊れていれば直して読む（止まらない）', () => {
  const r = readBackup(JSON.stringify({ app: 'kanzai-navi', format: 2, data: { debts: [], records: [], plan: {}, budget: { incomes: 'x', spends: [{ amount: 'x' }], settings: { payday: 99 } } } }));
  assert.deepEqual(r.data.budget, emptyBudget());
});

// ---------------- 保存と読み込み（localStorage の代わりの入れ物で） ----------------

function withFakeStorage(fn) {
  const store = new Map();
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      key: (i) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    },
  });
  try {
    return fn(store);
  } finally {
    if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
    else delete globalThis.localStorage;
  }
}

test('保存して読み込むと、家計も同じに戻る', () => {
  withFakeStorage(() => {
    const data = fullData();
    saveData(data);
    assert.deepEqual(loadData().budget, data.budget);
  });
});

test('今まで保存されていたデータ（家計なし）を読んでも、そのまま使える', () => {
  withFakeStorage((store) => {
    resetIds();
    store.set('kanzai-navi:data', JSON.stringify({ version: 1, debts: [debt({ name: 'テストA社' })], records: [], plan: { lumpSum: 0, monthlyExtra: 0 }, meta: { createdAt: NOW, updatedAt: NOW, lastBackupAt: null } }));
    const d = loadData();
    assert.equal(d.debts[0].name, 'テストA社');
    assert.deepEqual(d.budget, emptyBudget());
  });
});

// =====================================================================
// 習慣づくり（format 3）：会社の closedAt・borrows・bonuses・habit・家計の quick／zeroDays
// =====================================================================

/** 会社 A・B と、その id を持つデータ（検証の入口に渡す、生のデータ） */
function rawWithDebts(extra = {}) {
  resetIds();
  const a = debt({ id: 'dA', name: 'テストA社', balance: 50000 });
  const b = debt({ id: 'dB', name: 'テストB社', balance: 0, startBalance: 80000 });
  return { debts: [a, b], records: [], plan: {}, ...extra };
}

test('初期値：習慣の設定は「おすすめ」の順番・数え始めなし・後払いの名前3つ。1タップの初期ボタンは金額なし', () => {
  const h = emptyHabit();
  assert.deepEqual(h, { since: null, celebrated: 0, order: 'recommended', laterSources: initialLaterSources() });
  assert.deepEqual(h.laterSources.map((s) => s.name), ['キャリア決済', '後払いサービス', 'カードの分割・リボ']);
  assert.ok(h.laterSources.every((s) => s.payDay === 0 && /^[A-Za-z0-9_-]+$/.test(s.id)));
  assert.equal(initialQuick().length, 4);
  assert.deepEqual(initialQuick().map((q) => q.label), ['コンビニ', '飲み物', '夕飯', '飲み会']);
  assert.ok(initialQuick().every((q) => q.amount === null)); // ユーザーの金額を作らない
  assert.deepEqual(initialQuick().map((q) => q.category), ['food', 'food', 'food', 'social']);
  const d = emptyData();
  assert.deepEqual([d.borrows, d.bonuses, d.habit], [[], [], emptyHabit()]);
  assert.notEqual(emptyHabit().laterSources, emptyHabit().laterSources); // 毎回新しいもの
});

test('古いデータ（借り直し・ボーナス・習慣・quick がない）を読むと、空と初期値になり、ほかはそのまま', () => {
  const raw = rawWithDebts({ budget: { settings: { payday: 15 }, spends: [spend({ amount: 100 })] } });
  const d = sanitizeData(raw);
  assert.deepEqual(d.borrows, []);
  assert.deepEqual(d.bonuses, []);
  assert.deepEqual(d.habit, emptyHabit());
  assert.deepEqual(d.budget.quick, initialQuick());
  assert.deepEqual(d.budget.zeroDays, []);
  assert.equal(d.budget.settings.payday, 15);
  assert.equal(d.budget.spends.length, 1);
  assert.equal(d.debts.length, 2);
  assert.ok(d.debts.every((x) => x.closedAt === null));
});

test('正しい習慣のデータは、そのまま通る（往復しても同じ）', () => {
  const data = fullData();
  const once = sanitizeData(clone(data));
  for (const k of ['debts', 'borrows', 'bonuses', 'habit']) assert.deepEqual(once[k], data[k], k);
  assert.deepEqual(sanitizeData(clone(once)), { ...once, meta: once.meta });
});

test('会社の解約した日（closedAt）：残高0の会社だけ。日付の形が正しいものだけ', () => {
  const raw = rawWithDebts();
  raw.debts = [
    debt({ id: 'd1', name: 'テスト1', balance: 0, closedAt: '2026-12-05' }),
    debt({ id: 'd2', name: 'テスト2', balance: 100, closedAt: '2026-12-05' }), // 残高があるのに解約済み → 外す
    debt({ id: 'd3', name: 'テスト3', balance: 0, closedAt: '2026-02-30' }),
    debt({ id: 'd4', name: 'テスト4', balance: 0, closedAt: 20261205 }),
    debt({ id: 'd5', name: 'テスト5', balance: 0 }),
  ];
  delete raw.debts[4].closedAt;
  assert.deepEqual(sanitizeData(raw).debts.map((d) => d.closedAt), ['2026-12-05', null, null, null, null]);
});

test('1タップのボタン：金額なし・0円・壊れた金額は「金額なし」、名前は10字まで、8個まで、カテゴリは一覧にあるものだけ', () => {
  const q = (o) => ({ id: undefined, label: 'テスト', amount: 500, category: 'food', ...o });
  const b = sanitizeBudget(
    {
      quick: [
        q({ id: 'q1' }),
        q({ id: 'q2', amount: null }),
        q({ id: 'q3', amount: 0 }),
        q({ id: 'q4', amount: -5 }),
        q({ id: 'q5', amount: 1.5 }),
        q({ id: 'q6', amount: '700' }),
        q({ id: 'q7', label: 'あ'.repeat(30), category: 'nope' }),
        q({ id: 'q8', label: '   ' }), // 名前がない → 捨てる
        null,
        'x',
        q({ id: 'q9' }),
        q({ id: 'q10' }),
        q({ id: 'q11' }),
      ],
    },
    NOW,
  );
  assert.equal(b.quick.length, 8); // 捨てた行は数えず、8個まで
  assert.deepEqual(b.quick.slice(0, 7).map((x) => x.amount), [500, null, null, null, null, 700, 500]);
  assert.equal(b.quick[6].label, 'あ'.repeat(10));
  assert.equal(b.quick[6].category, '');
  assert.equal(b.quick[0].id, 'q1');
});

test('1タップのボタン：配列でなければ初期の4つ。配列なら、空でも（ユーザーが全部消した状態）そのまま', () => {
  assert.deepEqual(sanitizeBudget({}, NOW).quick, initialQuick());
  assert.deepEqual(sanitizeBudget({ quick: 'x' }, NOW).quick, initialQuick());
  assert.deepEqual(sanitizeBudget({ quick: null }, NOW).quick, initialQuick());
  assert.deepEqual(sanitizeBudget({ quick: [] }, NOW).quick, []);
  assert.deepEqual(sanitizeBudget({ quick: [null, 'x'] }, NOW).quick, []);
});

test('出費0円の日：実在する日付だけ。重なりを除いて日付順。2000件を超えたら新しい方を残す', () => {
  const b = sanitizeBudget({ zeroDays: ['2026-12-06', '2026-12-04', '2026-12-06', '2026-02-30', 'x', 5, null, '2026/12/05'] }, NOW);
  assert.deepEqual(b.zeroDays, ['2026-12-04', '2026-12-06']);
  assert.deepEqual(sanitizeBudget({ zeroDays: 'x' }, NOW).zeroDays, []);
  const many = Array.from({ length: 2100 }, (_, i) => new Date(Date.UTC(2000, 0, 1 + i)).toISOString().slice(0, 10));
  const c = sanitizeBudget({ zeroDays: many }, NOW);
  assert.equal(c.zeroDays.length, HABIT_LIMITS.zeroDays);
  assert.equal(c.zeroDays.at(-1), many.at(-1)); // 新しい方が残る
  assert.ok(!c.zeroDays.includes(many[0]));
});

test('習慣の設定：数え始め・お祝い済み・順番。使えない値は初期値に戻す', () => {
  assert.deepEqual(sanitizeHabit({ since: '2026-12-01', celebrated: 30, order: 'snowball', laterSources: [] }), { since: '2026-12-01', celebrated: 30, order: 'snowball', laterSources: [] });
  const bad = sanitizeHabit({ since: '2026-02-30', celebrated: -1, order: 'weird' });
  assert.deepEqual([bad.since, bad.celebrated, bad.order], [null, 0, 'recommended']);
  assert.equal(sanitizeHabit({ celebrated: 1.5 }).celebrated, 0);
  assert.equal(sanitizeHabit({ order: 'avalanche' }).order, 'avalanche');
  for (const x of [null, undefined, 'x', 5, []]) assert.deepEqual(sanitizeHabit(x), emptyHabit());
});

test('後払いの名前：配列でなければ初期の3つ。配列なら（空でも）そのまま。名前なしは捨て、支払う日は0〜31、10個まで', () => {
  assert.deepEqual(sanitizeHabit({}).laterSources, initialLaterSources());
  assert.deepEqual(sanitizeHabit({ laterSources: 'x' }).laterSources, initialLaterSources());
  const s = sanitizeHabit({
    laterSources: [
      { id: 'a', name: '  テスト後払い  ', payDay: 27 },
      { id: 'b', name: 'テスト2', payDay: 32 }, // 範囲外 → 月末（0）
      { id: 'c', name: 'テスト3', payDay: 'x' },
      { id: 'd', name: '', payDay: 5 },
      { id: 'a', name: 'テスト4', payDay: 31 }, // id の重なり → 新しい id
      null,
      'x',
      ...Array.from({ length: 12 }, (_, i) => ({ id: `z${i}`, name: `テスト${i + 10}`, payDay: 1 })),
    ],
  }).laterSources;
  assert.equal(s.length, 10);
  assert.deepEqual(s.slice(0, 3).map((x) => [x.name, x.payDay]), [['テスト後払い', 27], ['テスト2', 0], ['テスト3', 0]]);
  assert.equal(new Set(s.map((x) => x.id)).size, 10);
});

test('借り直しの記録：会社が見つからない借入・名前のない後払い・種類不明・金額0・日付が壊れた行は捨てる', () => {
  const raw = rawWithDebts();
  raw.borrows = [
    loan({ id: 'ok-loan', debtId: 'dA', amount: 10000 }),
    loan({ debtId: 'ghost' }), // 会社がない
    loan({ debtId: undefined }),
    later({ id: 'ok-later', source: 'テスト後払い' }),
    later({ source: '   ' }),
    later({ source: undefined }),
    { ...later(), kind: 'weird' },
    { ...later(), kind: undefined },
    loan({ debtId: 'dA', amount: 0 }),
    loan({ debtId: 'dA', amount: -1 }),
    loan({ debtId: 'dA', amount: 1.5 }),
    loan({ debtId: 'dA', amount: BUDGET_LIMITS.yen + 1 }),
    loan({ debtId: 'dA', date: '2026-02-30' }),
    loan({ debtId: 'dA', date: 20261205 }),
    null,
    'x',
    [],
  ];
  assert.deepEqual(sanitizeData(raw).borrows.map((b) => b.id), ['ok-loan', 'ok-later']);
});

test('借り直しの記録：借入には会社だけ・後払いには名前と支払う日だけが入る（形がそろう）', () => {
  const raw = rawWithDebts();
  raw.borrows = [
    loan({ id: 'l1', debtId: 'dA', source: 'いらない', dueDate: '2027-01-01', payWith: 'bonus', bonusId: 'zzz', memo: '  メモ  ' }),
    later({ id: 'p1', debtId: 'dA', source: '  テスト後払い  ' }),
  ];
  const [l, p] = sanitizeData(raw).borrows;
  assert.deepEqual([l.kind, l.debtId, l.source, l.dueDate, l.payWith, l.bonusId, l.memo], ['loan', 'dA', '', null, 'budget', null, 'メモ']);
  assert.deepEqual([p.kind, p.debtId, p.source, p.dueDate], ['later', null, 'テスト後払い', '2027-01-05']);
});

test('後払いの支払う日：壊れていたら買った月の翌月のその日、買った日より前なら買った日に直す', () => {
  const raw = rawWithDebts();
  raw.borrows = [
    later({ id: 'a', date: '2026-12-31', dueDate: undefined }),
    later({ id: 'b', date: '2026-12-10', dueDate: '2026-02-30' }),
    later({ id: 'c', date: '2026-12-10', dueDate: '2026-12-01' }),
    later({ id: 'd', date: '2026-12-10', dueDate: '2026-12-10' }),
  ];
  assert.deepEqual(sanitizeData(raw).borrows.map((b) => b.dueDate), ['2027-01-31', '2027-01-10', '2026-12-10', '2026-12-10']);
});

test('ボーナスから払う後払い：そのボーナスがあるときだけ。なければ家計の固定費に戻す', () => {
  const raw = rawWithDebts();
  raw.borrows = [
    later({ id: 'x1', payWith: 'bonus', bonusId: 'bn1' }),
    later({ id: 'x2', payWith: 'bonus', bonusId: 'ghost' }),
    later({ id: 'x3', payWith: 'bonus', bonusId: null }),
    later({ id: 'x4', payWith: 'weird' }),
  ];
  raw.bonuses = [bonusRecord({ id: 'bn1' })];
  const b = sanitizeData(raw).borrows;
  assert.deepEqual(b.map((x) => [x.payWith, x.bonusId]), [['bonus', 'bn1'], ['budget', null], ['budget', null], ['budget', null]]);
});

test('借り直しの記録は5000件まで（新しい方＝後ろを残す）', () => {
  const raw = rawWithDebts();
  raw.borrows = Array.from({ length: 5100 }, (_, i) => later({ id: `b${i}`, source: 'テスト', memo: `${i}` }));
  const b = sanitizeData(raw).borrows;
  assert.equal(b.length, HABIT_LIMITS.borrows);
  assert.equal(b[0].memo, '100');
  assert.equal(b.at(-1).memo, '5099');
});

test('ボーナスの記録：入れ先は会社が見つかる行だけ（会社ごとに1行）、取り分けは名前と金額がある行だけ。記録 id・後払い id は見つかるときだけ残す', () => {
  const raw = rawWithDebts();
  raw.records = [{ id: 'rec1', debtId: 'dA', date: '2026-12-05', type: 'extra', amount: 1000, interest: 0, balanceAfter: 49000 }];
  raw.borrows = [later({ id: 'lt1' })];
  raw.bonuses = [
    bonusRecord({
      id: 'bn1',
      amount: 200000,
      memo: '  テストのボーナス  ',
      setAside: [
        { name: 'テストの予備', amount: 20000, borrowId: null },
        { name: 'キャリア決済', amount: 5000, borrowId: 'lt1' },
        { name: '見つからない後払い', amount: 3000, borrowId: 'ghost' }, // 行は残し、結びつきだけ外す
        { name: '', amount: 100 },
        { name: 'テスト', amount: 0 },
        { name: 'テスト', amount: 'x' },
        null,
      ],
      allocation: [
        { debtId: 'dA', amount: 50000, recordId: 'rec1' },
        { debtId: 'dA', amount: 10, recordId: null }, // 同じ会社の2行目は捨てる
        { debtId: 'dB', amount: 8000, recordId: 'ghost' }, // 記録がない → 「まだ返していない」に戻す
        { debtId: 'ghost', amount: 100 },
        { debtId: 'dB', amount: 0 },
        'x',
      ],
      doneAt: 'broken',
    }),
    bonusRecord({ date: '2026-13-01' }),
    bonusRecord({ amount: 0 }),
    null,
  ];
  const d = sanitizeData(raw);
  assert.equal(d.bonuses.length, 1);
  const [bn] = d.bonuses;
  assert.equal(bn.memo, 'テストのボーナス');
  assert.deepEqual(bn.setAside, [
    { name: 'テストの予備', amount: 20000, borrowId: null },
    { name: 'キャリア決済', amount: 5000, borrowId: 'lt1' },
    { name: '見つからない後払い', amount: 3000, borrowId: null },
  ]);
  assert.deepEqual(bn.allocation, [{ debtId: 'dA', amount: 50000, recordId: 'rec1' }, { debtId: 'dB', amount: 8000, recordId: null }]);
  assert.equal(bn.doneAt, null);
});

test('ボーナスの記録は100件まで。取り分けは40行・入れ先は100行まで', () => {
  const raw = rawWithDebts();
  raw.bonuses = Array.from({ length: 120 }, (_, i) => bonusRecord({ memo: `${i}`, setAside: Array.from({ length: 50 }, () => ({ name: 'テスト', amount: 1, borrowId: null })) }));
  const d = sanitizeData(raw);
  assert.equal(d.bonuses.length, HABIT_LIMITS.bonuses);
  assert.equal(d.bonuses[0].memo, '0'); // ボーナスは先頭を残す
  assert.equal(d.bonuses[0].setAside.length, HABIT_LIMITS.setAside);
});

test('壊れた形（配列でないもの）が来ても止まらない', () => {
  for (const bad of [null, 'x', 5, {}, [], { a: 1 }]) {
    const d = sanitizeData({ debts: [], records: [], plan: {}, borrows: bad, bonuses: bad, habit: bad, budget: { quick: bad, zeroDays: bad } });
    assert.deepEqual([d.borrows, d.bonuses, d.habit, d.budget.zeroDays], [[], [], emptyHabit(), []]);
  }
});

// ---------------- バックアップ format 1・2・3 ----------------

test('バックアップ：format 3 を書き出して読むと、借り直し・ボーナス・習慣・1タップ・0円の日・解約の印が全部戻る', () => {
  const data = fullData();
  data.debts[1].closedAt = '2026-12-06'; // 完済済みの会社を解約した
  const read = readBackup(makeBackup(data));
  assert.equal(read.format, 3);
  assert.deepEqual(read.data.debts, data.debts);
  assert.deepEqual(read.data.borrows, data.borrows);
  assert.deepEqual(read.data.bonuses, data.bonuses);
  assert.deepEqual(read.data.habit, data.habit);
  assert.deepEqual(read.data.budget.quick, data.budget.quick);
  assert.deepEqual(read.data.budget.zeroDays, data.budget.zeroDays);
});

test('バックアップ：format 2（家計あり・借り直しなし）のファイルも読める。借り直し・ボーナスは空、習慣・1タップは初期値になる', () => {
  resetIds();
  const b2 = { settings: { payday: 15, shiftEarly: true, savings: { mode: 'amount', value: 10000 }, since: '2026-11-25' }, incomes: [], fixed: [], entries: [], overrides: {}, spends: [spend({ date: '2026-12-01', amount: 700, memo: 'テスト' })], snapshots: {} };
  const v2 = { app: 'kanzai-navi', format: 2, exportedAt: '2026-12-05T12:00:00.000Z', data: { debts: [debt({ name: 'テストA社' })], records: [], plan: { lumpSum: 0, monthlyExtra: 1000 }, budget: b2 } };
  const r = readBackup(JSON.stringify(v2));
  assert.equal(r.format, 2);
  assert.equal(r.data.budget.settings.payday, 15);
  assert.equal(r.data.budget.spends.length, 1);
  assert.deepEqual(r.data.budget.quick, initialQuick());
  assert.deepEqual(r.data.budget.zeroDays, []);
  assert.deepEqual([r.data.borrows, r.data.bonuses, r.data.habit], [[], [], emptyHabit()]);
  assert.equal(r.data.debts[0].closedAt, null);
});

test('バックアップ：format 1 のファイルは、家計も借り直しも初期値。format 3 の設定が1つも混ざらない', () => {
  resetIds();
  const v1 = { app: 'kanzai-navi', format: 1, data: { debts: [debt({ name: 'テストA社' })], records: [], plan: {} } };
  const r = readBackup(JSON.stringify(v1));
  assert.equal(r.format, 1);
  assert.deepEqual(r.data.budget, emptyBudget());
  assert.deepEqual([r.data.borrows, r.data.bonuses, r.data.habit], [[], [], emptyHabit()]);
});

test('保存して読み込むと、借り直し・ボーナス・習慣も同じに戻る', () => {
  withFakeStorage(() => {
    const data = fullData();
    saveData(data);
    const back = loadData();
    for (const k of ['debts', 'borrows', 'bonuses', 'habit', 'budget']) assert.deepEqual(back[k], data[k], k);
  });
});

// ---------------- 削除の連動 ----------------

/** 会社 dA・dB。dA には返済の記録・借入・ボーナスの入れ先がある */
function linkedData() {
  const raw = rawWithDebts();
  raw.records = [
    { id: 'recA', debtId: 'dA', date: '2026-12-05', type: 'extra', amount: 1000, interest: 0, balanceAfter: 49000 },
    { id: 'recB', debtId: 'dB', date: '2026-12-05', type: 'regular', amount: 500, interest: 0, balanceAfter: 0 },
  ];
  raw.borrows = [loan({ id: 'loanA', debtId: 'dA' }), loan({ id: 'loanB', debtId: 'dB' }), later({ id: 'lt1', payWith: 'bonus', bonusId: 'bn1' }), later({ id: 'lt2' })];
  raw.bonuses = [
    bonusRecord({
      id: 'bn1',
      setAside: [{ name: 'キャリア決済', amount: 5000, borrowId: 'lt1' }, { name: 'テストの予備', amount: 1000, borrowId: null }],
      allocation: [{ debtId: 'dA', amount: 40000, recordId: 'recA' }, { debtId: 'dB', amount: 8000, recordId: 'recB' }],
    }),
  ];
  return sanitizeData(raw);
}

test('削除の連動：会社を消すと、その会社の返済の記録・借入の記録・ボーナスの入れ先の行も消える（ほかの会社と後払いは残る）', () => {
  const data = linkedData();
  assert.deepEqual(countDebtLinks(data, 'dA'), { records: 1, borrows: 1, allocations: 1 });
  const counts = cascadeDeleteDebt(data, 'dA');
  assert.deepEqual(counts, { records: 1, borrows: 1, allocations: 1 });
  assert.deepEqual(data.debts.map((d) => d.id), ['dB']);
  assert.deepEqual(data.records.map((r) => r.id), ['recB']);
  assert.deepEqual(data.borrows.map((b) => b.id), ['loanB', 'lt1', 'lt2']);
  assert.deepEqual(data.bonuses[0].allocation.map((a) => a.debtId), ['dB']);
  assert.equal(data.bonuses.length, 1); // 入れ先がなくなってもボーナスの記録は残る
  cascadeDeleteDebt(data, 'dB');
  assert.deepEqual(data.bonuses[0].allocation, []);
  assert.deepEqual(data.borrows.map((b) => b.id), ['lt1', 'lt2']);
  assert.deepEqual(cascadeDeleteDebt(data, 'nothing'), { records: 0, borrows: 0, allocations: 0 }); // ない会社でも止まらない
});

test('削除の連動：後払いの記録を消すと、ボーナスの取り分けの borrowId が null になる（行は残る）', () => {
  const data = linkedData();
  assert.equal(cascadeDeleteBorrow(data, 'lt1'), true);
  assert.deepEqual(data.borrows.map((b) => b.id), ['loanA', 'loanB', 'lt2']);
  assert.deepEqual(data.bonuses[0].setAside, [{ name: 'キャリア決済', amount: 5000, borrowId: null }, { name: 'テストの予備', amount: 1000, borrowId: null }]);
  assert.equal(cascadeDeleteBorrow(data, 'nothing'), false);
  assert.equal(data.borrows.length, 3);
});

test('削除の連動：ボーナスの記録を消すと、そのボーナスから払うことにしていた後払いは、家計の固定費に戻る', () => {
  const data = linkedData();
  assert.deepEqual([data.borrows[2].payWith, data.borrows[2].bonusId], ['bonus', 'bn1']);
  assert.equal(cascadeDeleteBonus(data, 'bn1'), true);
  assert.deepEqual(data.bonuses, []);
  assert.deepEqual([data.borrows[2].payWith, data.borrows[2].bonusId], ['budget', null]);
});

test('削除の連動：返済の記録を消すと、ボーナスの入れ先の recordId が null（まだ返していない）に戻る', () => {
  const data = linkedData();
  cascadeDeleteRecord(data, 'recA');
  assert.deepEqual(data.records.map((r) => r.id), ['recB']);
  assert.deepEqual(data.bonuses[0].allocation.map((a) => a.recordId), [null, 'recB']);
});

test('削除の連動：借り直しなどが無い古い形のデータでも止まらない', () => {
  const old = { debts: [debt({ id: 'dX' })], records: [] };
  assert.deepEqual(cascadeDeleteDebt(old, 'dX'), { records: 0, borrows: 0, allocations: 0 });
  assert.equal(cascadeDeleteBorrow({ debts: [], records: [] }, 'x'), false);
  assert.equal(cascadeDeleteBonus({ debts: [], records: [] }, 'x'), false);
});

// ---------------- 最後に開いていたタブの読み替え（2.0.0。設計書 finance-design.md の「8」） ----------------

test('タブの読み替え：古い tab が budget なら、budget-tab の値が tab になり、budget-tab は消える', () => {
  withFakeStorage((store) => {
    store.set('kanzai-navi:tab', 'budget');
    store.set('kanzai-navi:budget-tab', 'history');
    assert.deepEqual(migrateTabPrefs(), { tab: 'history', vaultTab: 'home' });
    assert.equal(store.get('kanzai-navi:tab'), 'history');
    assert.equal(store.has('kanzai-navi:budget-tab'), false);
  });
});

test('タブの読み替え：古い tab が budget で budget-tab がないときは、今月', () => {
  withFakeStorage((store) => {
    store.set('kanzai-navi:tab', 'budget');
    assert.deepEqual(migrateTabPrefs(), { tab: 'month', vaultTab: 'home' });
    assert.equal(store.get('kanzai-navi:tab'), 'month');
  });
});

test('タブの読み替え：古い tab がプランの画面なら、vault-tab に移して tab は今月', () => {
  withFakeStorage((store) => {
    for (const old of VAULT_TABS) {
      store.clear();
      store.set('kanzai-navi:tab', old);
      store.set('kanzai-navi:budget-tab', 'items');
      assert.deepEqual(migrateTabPrefs(), { tab: 'month', vaultTab: old });
      assert.equal(store.get('kanzai-navi:tab'), 'month');
      assert.equal(store.get('kanzai-navi:vault-tab'), old);
      assert.equal(store.has('kanzai-navi:budget-tab'), false);
    }
  });
});

test('タブの読み替え：何もないときは今月とホーム。2回呼んでも同じ。読めない値は使わない', () => {
  withFakeStorage((store) => {
    assert.deepEqual(migrateTabPrefs(), { tab: 'month', vaultTab: 'home' });
    assert.equal(store.size, 0, '何もないときは保存しない');
    store.set('kanzai-navi:tab', 'whatif');
    store.set('kanzai-navi:vault-tab', 'records');
    assert.deepEqual(migrateTabPrefs(), { tab: 'whatif', vaultTab: 'records' });
    assert.deepEqual(migrateTabPrefs(), { tab: 'whatif', vaultTab: 'records' });
    store.set('kanzai-navi:tab', 'vault'); // プランは起動時に開かない
    store.set('kanzai-navi:vault-tab', 'xxx');
    assert.deepEqual(migrateTabPrefs(), { tab: 'month', vaultTab: 'home' });
    assert.ok(BUDGET_TABS.length === 4 && VAULT_TABS.length === 4);
  });
});
