// 習慣づくりの計算（js/habit.js）と、家計の固定費⑥「後払いの支払い」のテスト。実行：npm test
// 手計算の答えは、各テストの説明とコメントにある。データは架空（テストA社など）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activeDebts, fixedLines, pendingSnapshots, periodAmounts, periodOf, syncSnapshotSpent, whatIf } from '../js/budget.js';
import { buildPlan, pickResult } from '../js/calc.js';
import {
  LATE_HOUR,
  MILESTONES,
  SNOOZE_DAYS,
  activeBonusPlan,
  bonusCandidates,
  bonusPlan,
  bonusProgress,
  borrowedDebt,
  defaultDueDate,
  flagsOf,
  laterImpact,
  loanImpact,
  milestoneOf,
  pendingCloseDebts,
  quickCounts,
  recordStatus,
  revertedDebt,
  streakOf,
} from '../js/habit.js';
import { initialLaterSources, initialQuick } from '../js/storage.js';
import { bonusRecord, debt, deepFreeze, fixed, income, later, loan, makeData, resetIds, spend } from './fixtures.mjs';

/** 給料日15日・前倒しありの家計（期間：10/15〜11/12、11/13〜12/14、12/15〜1/14、1/15〜2/14。11/15 が日曜なので 11/13 から） */
const SETTINGS = { payday: 15, shiftEarly: true, since: '2026-10-15' };

// =====================================================================
// 3.3 借り直しなし ○日連続
// =====================================================================

/** 数え始めが 2026-12-01 で、借り直しの日付だけを渡して作るデータ */
const withBorrows = (dates, since = '2026-12-01') => makeData({ habit: { since }, borrows: dates.map((date, i) => (i % 2 ? later({ date }) : loan({ date, debtId: 'x' }))) });
const streak = (dates, today, since) => {
  const s = streakOf(withBorrows(dates, since), today);
  return [s.days, s.longest];
};

test('連続日数：借り直しがなければ、数え始めの当日が1日目', () => {
  assert.deepEqual(streak([], '2026-12-01'), [1, 1]);
  assert.deepEqual(streak([], '2026-12-02'), [2, 2]);
  assert.deepEqual(streak([], '2026-12-10'), [10, 10]);
  assert.deepEqual(streak([], '2027-01-03'), [34, 34]); // 年をまたぐ
  assert.deepEqual(streak([], '2027-03-01'), [91, 91]); // 2月（28日）をまたぐ
});

test('連続日数：借りた当日は0日。翌日から1日、2日…と数える', () => {
  assert.deepEqual(streak(['2026-12-05'], '2026-12-05'), [0, 4]); // 最長は 12/1〜12/4 の4日
  assert.deepEqual(streak(['2026-12-05'], '2026-12-06'), [1, 4]);
  assert.deepEqual(streak(['2026-12-05'], '2026-12-09'), [4, 4]);
  assert.deepEqual(streak(['2026-12-05'], '2026-12-10'), [5, 5]); // 今の連続が最長を抜く
  const s = streakOf(withBorrows(['2026-12-05']), '2026-12-05');
  assert.deepEqual([s.started, s.last, s.borrowedToday], [true, '2026-12-05', true]);
  assert.equal(streakOf(withBorrows(['2026-12-05']), '2026-12-06').borrowedToday, false);
});

test('連続日数：数え始めの当日に借りたら、その日は0日（最長も0日）', () => {
  assert.deepEqual(streak(['2026-12-01'], '2026-12-01'), [0, 0]);
  assert.deepEqual(streak(['2026-12-01'], '2026-12-02'), [1, 1]);
});

test('連続日数：数え始めより前の記録は、連続にも最長にも数えない', () => {
  assert.deepEqual(streak(['2026-11-30'], '2026-12-03'), [3, 3]);
  assert.deepEqual(streak(['2026-11-30', '2026-11-01', '2026-10-15'], '2026-12-01'), [1, 1]);
  assert.deepEqual(streak(['2026-11-30', '2026-12-05'], '2026-12-07'), [2, 4]); // 数え始め以降の 12/5 だけが効く
});

test('連続日数：今日より後の日付の記録は、まだ起きていないので数えない', () => {
  assert.deepEqual(streak(['2026-12-20'], '2026-12-10'), [10, 10]);
});

test('最長：借り直しで区切られた、借り直しのない日の区間のうち一番長いもの（過去の区間が一番長いこともある）', () => {
  // 12/1〜12/11（11日）→ 12/12 に借りた → 12/13〜12/14（2日）
  assert.deepEqual(streak(['2026-12-12'], '2026-12-14'), [2, 11]);
  // 12/5 と 12/10 に借りた。区間は 12/1〜4（4日）・12/6〜9（4日）・12/11〜12/30（20日）
  assert.deepEqual(streak(['2026-12-05', '2026-12-10'], '2026-12-30'), [20, 20]);
  assert.deepEqual(streak(['2026-12-05', '2026-12-10'], '2026-12-10'), [0, 4]);
  // 連続して借りた（12/5・12/6）。間の区間は0日
  assert.deepEqual(streak(['2026-12-05', '2026-12-06'], '2026-12-06'), [0, 4]);
  assert.deepEqual(streak(['2026-12-05', '2026-12-06'], '2026-12-08'), [2, 4]);
});

test('連続日数：同じ日に何件借りても1日として数える。借入と後払いのどちらも借り直し', () => {
  assert.deepEqual(streak(['2026-12-05', '2026-12-05', '2026-12-05'], '2026-12-08'), [3, 4]);
  const d = makeData({ habit: { since: '2026-12-01' }, borrows: [later({ date: '2026-12-04' })] });
  assert.equal(streakOf(d, '2026-12-04').days, 0); // 後払いだけでもリセットされる
  const e = makeData({ habit: { since: '2026-12-01' }, borrows: [loan({ debtId: 'x', date: '2026-12-04' })] });
  assert.equal(streakOf(e, '2026-12-04').days, 0);
});

test('連続日数：数え始めがない・今日が数え始めより前なら、まだ始まっていない（0日）', () => {
  assert.deepEqual(streakOf(makeData({ habit: { since: null } }), '2026-12-05'), { started: false, since: null, last: null, days: 0, longest: 0, borrowedToday: false });
  const s = streakOf(withBorrows([], '2026-12-10'), '2026-12-05');
  assert.deepEqual([s.started, s.days, s.longest], [false, 0, 0]);
  assert.equal(streakOf({ debts: [], budget: {} }, '2026-12-05').started, false); // habit のない古い形でも止まらない
});

test('連続日数：記録の数が多くても速く、データを書き換えない', () => {
  const data = deepFreeze(withBorrows(Array.from({ length: 3000 }, (_, i) => new Date(Date.UTC(2020, 0, 1 + i * 2)).toISOString().slice(0, 10)), '2020-01-01'));
  const t0 = performance.now();
  const s = streakOf(data, '2030-01-01');
  assert.ok(performance.now() - t0 < 1000);
  assert.equal(s.longest, 1); // 1日おきに借りている → 借りない日は1日ずつ
});

// ---------------- 節目 ----------------

test('節目：7・30・60・100・180・365日。届いた日に1回だけお祝いし、次の節目までの日数を出す', () => {
  assert.deepEqual(MILESTONES, [7, 30, 60, 100, 180, 365]);
  assert.deepEqual(milestoneOf(0, 0), { due: null, celebrated: 0, next: 7, remaining: 7 });
  assert.deepEqual(milestoneOf(6, 0), { due: null, celebrated: 0, next: 7, remaining: 1 });
  assert.deepEqual(milestoneOf(7, 0), { due: 7, celebrated: 7, next: 30, remaining: 23 });
  assert.deepEqual(milestoneOf(7, 7), { due: null, celebrated: 7, next: 30, remaining: 23 }); // 同じ日にもう一度開いても祝わない
  assert.deepEqual(milestoneOf(8, 7), { due: null, celebrated: 7, next: 30, remaining: 22 });
  assert.deepEqual(milestoneOf(30, 7), { due: 30, celebrated: 30, next: 60, remaining: 30 });
  assert.deepEqual(milestoneOf(365, 180), { due: 365, celebrated: 365, next: null, remaining: null });
  assert.deepEqual(milestoneOf(400, 365), { due: null, celebrated: 365, next: null, remaining: null });
});

test('節目：届いた日に開けなかったら、次に開いたときに一番大きい届いた節目を祝う', () => {
  assert.deepEqual(milestoneOf(9, 0), { due: 7, celebrated: 7, next: 30, remaining: 21 });
  assert.deepEqual(milestoneOf(100, 30), { due: 100, celebrated: 100, next: 180, remaining: 80 }); // 60 は飛ばして、100 だけ
});

test('節目：連続が途切れて短くなったら、お祝い済みを0に戻して、また祝えるようにする', () => {
  assert.deepEqual(milestoneOf(3, 30), { due: null, celebrated: 0, next: 7, remaining: 4 });
  assert.deepEqual(milestoneOf(7, 30), { due: 7, celebrated: 7, next: 30, remaining: 23 });
  assert.deepEqual(milestoneOf(0, 365).celebrated, 0);
});

// =====================================================================
// 3.2 借り直しの影響
// =====================================================================

/** 1社だけの返済を1か月ずつ計算する、別の書き方の答え合わせ（年利は 1/1000% 単位。利息は毎月切り捨て） */
function simSingle(balance, rate, payment) {
  let bal = balance;
  let interest = 0;
  let months = 0;
  while (bal > 0 && months < 600) {
    months += 1;
    const i = Math.floor((bal * Math.round(rate * 1000)) / 1200000);
    interest += i;
    bal = Math.max(0, bal + i - payment);
  }
  return { months, interest };
}

test('借入したあとの会社：残高が増え、startBalance は残高がそれを超えたときだけ上がる', () => {
  const d = debt({ id: 'dA', balance: 50000, startBalance: 100000 });
  const a = borrowedDebt(d, 20000, 'NOW1');
  assert.deepEqual([a.balance, a.startBalance, a.updatedAt], [70000, 100000, 'NOW1']);
  const b = borrowedDebt(d, 80000);
  assert.deepEqual([b.balance, b.startBalance, b.updatedAt], [130000, 130000, d.updatedAt]);
  assert.equal(d.balance, 50000); // 元は変えない
});

test('借入したあとの会社：完済した会社は返済中に戻り、解約の印は外れる。借りた分を消すと残高が戻る（0未満にはしない）', () => {
  resetIds();
  const paid = debt({ id: 'dB', balance: 0, startBalance: 80000, closedAt: '2026-12-01', payment: 5000 });
  const back = borrowedDebt(paid, 30000);
  assert.deepEqual([back.balance, back.startBalance, back.closedAt], [30000, 80000, null]);
  assert.deepEqual(activeDebts({ debts: [paid] }), []);
  assert.deepEqual(activeDebts({ debts: [back] }).map((d) => d.id), ['dB']);
  // 借入の記録を消した → その分だけ戻す。startBalance は下げない
  const r = revertedDebt({ ...back, startBalance: 90000 }, 30000);
  assert.deepEqual([r.balance, r.startBalance], [0, 90000]);
  assert.equal(revertedDebt(debt({ balance: 1000 }), 5000).balance, 0);
  assert.equal(revertedDebt(debt({ balance: 50000 }), 20000).balance, 30000);
});

test('借入で完済した会社が返済中に戻ると、家計の固定費⑤「借入の返済」に、その会社の毎月の返済額が戻る', () => {
  resetIds();
  const a = debt({ id: 'dA', balance: 50000, payment: 10000 });
  const b = debt({ id: 'dB', balance: 0, startBalance: 80000, payment: 5000 });
  const mk = (debts) => makeData({ settings: SETTINGS, debts, incomes: [income({ amount: 300000 })] });
  const period = periodOf(SETTINGS, '2026-12-20');
  const before = periodAmounts(mk([a, b]), period);
  const after = periodAmounts(mk([a, borrowedDebt(b, 30000)]), period);
  assert.deepEqual([before.fixedLines.find((l) => l.kind === 'debt').amount, before.fixedLines.find((l) => l.kind === 'debt').companies], [10000, 1]);
  assert.deepEqual([after.fixedLines.find((l) => l.kind === 'debt').amount, after.fixedLines.find((l) => l.kind === 'debt').companies], [15000, 2]);
  assert.equal(before.free - after.free, 5000);
});

test('借入の影響：残高・完済の見込み・利息の合計の before/after（1社。別の書き方の計算と一致）', () => {
  resetIds();
  const a = debt({ id: 'dA', balance: 100000, rate: 12, payment: 10000 });
  const data = makeData({ debts: [a] });
  const imp = loanImpact(data, 'dA', 20000, '2026-12-07');
  // 手計算：10万円・年利12%・毎月1万円 → 11か月・利息 5,894円（月ごとの利息 1000+910+819+727+634+540+446+350+254+156+58）
  assert.deepEqual(simSingle(100000, 12, 10000), { months: 11, interest: 5894 });
  assert.deepEqual([imp.before.months, imp.before.totalInterest], [11, 5894]);
  const s = simSingle(120000, 12, 10000);
  assert.deepEqual([imp.after.months, imp.after.totalInterest], [s.months, s.interest]);
  assert.deepEqual([imp.balanceBefore, imp.balanceAfter, imp.reopened], [100000, 120000, false]);
  assert.equal(imp.monthsDiff, s.months - 11);
  assert.equal(imp.interestDiff, s.interest - 5894);
  assert.ok(imp.monthsDiff > 0 && imp.interestDiff > 0);
  // 完済の見込みの年月：2026年12月から 11 か月後 → 2027年11月
  assert.deepEqual(imp.before.payoff, { y: 2027, m: 11 });
  assert.deepEqual(imp.after.payoff, { y: 2028, m: 1 }); // 12万円は13か月 → 2026年12月から13か月後は 2028年1月
  assert.equal(s.months, 13);
  assert.deepEqual([imp.before.monthlyPayment, imp.after.monthlyPayment], [10000, 10000]);
  assert.equal(data.debts[0].balance, 100000); // 元のデータは変えない
});

test('借入の影響：完済していた会社から借りると、返済中に戻って毎月の返済額が増える（その会社の返済額も加わるので、完済の月数が変わらなくても利息は増える）', () => {
  resetIds();
  const a = debt({ id: 'dA', balance: 50000, rate: 15, payment: 10000 });
  const b = debt({ id: 'dB', balance: 0, startBalance: 80000, rate: 15, payment: 5000 });
  const data = makeData({ debts: [a, b] });
  const imp = loanImpact(data, 'dB', 30000, '2026-12-07');
  assert.equal(imp.reopened, true);
  assert.deepEqual([imp.balanceBefore, imp.balanceAfter], [0, 30000]);
  assert.deepEqual([imp.before.monthlyPayment, imp.after.monthlyPayment], [10000, 15000]);
  // 5万円（毎月1万円）→ 8万円（毎月1.5万円）：どちらも6か月で終わる。利息は 1,961円 → 3,327円
  assert.deepEqual([imp.before.months, imp.after.months, imp.monthsDiff], [6, 6, 0]);
  assert.deepEqual([imp.before.totalInterest, imp.after.totalInterest, imp.interestDiff], [1961, 3327, 1366]);
});

test('借入の影響：すべて完済済みのところから借りると、「完済済み」から始まる（見込みは借りたあとだけ）', () => {
  const data = makeData({ debts: [debt({ id: 'dA', balance: 0, startBalance: 50000, payment: 10000, rate: 12 })] });
  const imp = loanImpact(data, 'dA', 20000, '2026-12-07');
  assert.deepEqual([imp.before.finished, imp.before.months, imp.before.payoff, imp.before.totalInterest], [true, 0, null, 0]);
  const s = simSingle(20000, 12, 10000);
  assert.deepEqual([imp.after.months, imp.after.totalInterest], [s.months, s.interest]);
  assert.equal(imp.monthsDiff, s.months);
});

test('借入の影響：毎月の返済額が利息以下で完済できないときは、見込み・差が null（「完済の見込みなし」）', () => {
  const data = makeData({ debts: [debt({ id: 'dA', balance: 100000, rate: 24, payment: 1000 })] }); // 利息は月2000円
  const imp = loanImpact(data, 'dA', 10000, '2026-12-07');
  assert.deepEqual([imp.before.finished, imp.after.finished], [false, false]);
  assert.deepEqual([imp.before.months, imp.after.payoff, imp.monthsDiff, imp.interestDiff], [null, null, null, null]);
});

test('借入の影響：返す順番の設定に従う（提案の返し方で比べる）。会社が見つからなければ null', () => {
  resetIds();
  const debts = [debt({ id: 'dA', balance: 80000, rate: 18, payment: 8000 }), debt({ id: 'dB', balance: 30000, rate: 12, payment: 5000 }), debt({ id: 'dC', balance: 150000, rate: 15, payment: 8000 })];
  for (const order of ['avalanche', 'snowball']) {
    const data = makeData({ debts, habit: { order }, plan: { monthlyExtra: 5000 } });
    const imp = loanImpact(data, 'dA', 10000, '2026-12-07');
    assert.equal(imp.before.strategy, order);
    assert.equal(imp.after.strategy, order);
    assert.equal(imp.before.totalInterest, buildPlan(debts, { monthlyExtra: 5000 })[order].totalInterest);
  }
  assert.equal(loanImpact(makeData({ debts }), 'nothing', 1000, '2026-12-07'), null);
});

test('借入の影響：データを書き換えない', () => {
  const data = deepFreeze(makeData({ debts: [debt({ id: 'dA' })], plan: { monthlyExtra: 1000 } }));
  loanImpact(data, 'dA', 5000, '2026-12-07');
  laterImpact(deepFreeze(makeData({ settings: SETTINGS })), { amount: 5000, dueDate: '2026-12-31' });
});

// ---------------- 後払い ----------------

/** 月30万円の収入と、月10万円の家賃だけの家計（自由に使える額は、後払いがなければ毎期20万円） */
function laterBase(borrows = [], more = {}) {
  resetIds();
  return makeData({ settings: SETTINGS, incomes: [income({ amount: 300000 })], fixed: [fixed({ amount: 100000 })], borrows, ...more });
}

test('固定費⑥：支払う日を含む期間の固定費に、自動の1行「後払いの支払い（◯件）」で入る。買った日は関係ない', () => {
  // 買ったのは 11/20（期間 11/13〜12/14）、支払いは 12/31（期間 12/15〜1/14）
  const data = laterBase([later({ date: '2026-11-20', amount: 5000, dueDate: '2026-12-31' }), later({ date: '2026-11-25', amount: 3000, dueDate: '2027-01-05' })]);
  const nov = periodAmounts(data, periodOf(SETTINGS, '2026-11-20'));
  const dec = periodAmounts(data, periodOf(SETTINGS, '2026-12-20'));
  assert.equal(nov.fixedLines.find((l) => l.kind === 'later'), undefined); // 買った期間には入らない
  assert.equal(nov.free, 200000);
  const line = dec.fixedLines.find((l) => l.kind === 'later');
  assert.deepEqual({ id: line.id, name: line.name, auto: line.auto, count: line.count, amount: line.amount, overridden: line.overridden }, { id: 'auto-later', name: '後払いの支払い', auto: true, count: 2, amount: 8000, overridden: false });
  assert.deepEqual([dec.fixed, dec.free], [108000, 192000]); // 家賃 100000 + 後払い 8000
});

test('固定費⑥：月末と、前倒しの給料日（15日）をまたぐ。期間の最終日・初日はそれぞれの期間に入る', () => {
  // 期間 10/15〜11/12、11/13〜12/14、12/15〜1/14（11/15 が日曜なので 11/13 から。12/15 は火曜）
  const data = laterBase([
    later({ dueDate: '2026-11-12', amount: 1000 }), // 前の期間の最終日
    later({ dueDate: '2026-11-13', amount: 2000 }), // 前倒しされた給料日＝期間の初日
    later({ dueDate: '2026-11-30', amount: 4000 }), // 月末
    later({ dueDate: '2026-12-14', amount: 8000 }), // 期間の最終日
    later({ dueDate: '2026-12-15', amount: 16000 }), // 次の期間の初日
    later({ dueDate: '2026-12-31', amount: 32000 }), // 月末
    later({ dueDate: '2027-01-14', amount: 64000 }),
    later({ dueDate: '2027-01-15', amount: 128000 }), // その次の期間
  ]);
  const laterOf = (day) => {
    const a = periodAmounts(data, periodOf(SETTINGS, day));
    const l = a.fixedLines.find((x) => x.kind === 'later');
    return l ? [l.count, l.amount] : null;
  };
  assert.deepEqual(laterOf('2026-11-01'), [1, 1000]); // 10/15〜11/12
  assert.deepEqual(laterOf('2026-11-20'), [3, 14000]); // 11/13〜12/14：11/13・11/30・12/14
  assert.deepEqual(laterOf('2026-12-20'), [3, 112000]); // 12/15〜1/14：12/15・12/31・1/14
  assert.deepEqual(laterOf('2027-01-20'), [1, 128000]); // 1/15〜2/14
  assert.equal(laterOf('2027-03-01'), null);
});

test('固定費⑥：ボーナスから払うことにした後払いは入らない。借入（loan）の記録も入らない', () => {
  const data = laterBase([
    later({ dueDate: '2026-12-20', amount: 5000, payWith: 'budget' }),
    later({ dueDate: '2026-12-20', amount: 7000, payWith: 'bonus', bonusId: 'bn1' }),
    loan({ debtId: 'x', date: '2026-12-20', amount: 90000 }),
  ]);
  const a = periodAmounts(data, periodOf(SETTINGS, '2026-12-20'));
  const line = a.fixedLines.find((l) => l.kind === 'later');
  assert.deepEqual([line.count, line.amount, a.free], [1, 5000, 195000]);
  const onlyBonus = laterBase([later({ dueDate: '2026-12-20', payWith: 'bonus', bonusId: 'bn1' })]);
  assert.equal(periodAmounts(onlyBonus, periodOf(SETTINGS, '2026-12-20')).fixedLines.some((l) => l.kind === 'later'), false);
});

test('固定費⑥：後払いがなければ行は出ず、借入の返済（⑤）と並んで入る。borrows のない古い形のデータでも止まらない', () => {
  const none = laterBase([]);
  assert.equal(fixedLines(none, periodOf(SETTINGS, '2026-12-20')).some((l) => l.kind === 'later'), false);
  const old = { ...none };
  delete old.borrows;
  assert.equal(fixedLines(old, periodOf(SETTINGS, '2026-12-20')).length, 1);
  const both = laterBase([later({ dueDate: '2026-12-20', amount: 5000 })], { debts: [debt({ id: 'dA', payment: 10000 })] });
  const a = periodAmounts(both, periodOf(SETTINGS, '2026-12-20'));
  assert.deepEqual(a.fixedLines.map((l) => l.kind), ['monthly', 'debt', 'later']);
  assert.equal(a.fixed, 115000);
});

test('固定費⑥：確定済みのスナップショットは変えない（確定した期間の支払う日で記録しても、履歴は作り直さない）', () => {
  const data = laterBase([]);
  // 12/20 時点で、前の期間 11/13〜12/14 は確定済み（since は 10/15）
  const snaps = pendingSnapshots(data, '2026-12-20', '2026-12-20T00:00:00.000Z');
  for (const s of snaps) data.budget.snapshots[s.start] = s;
  const frozen = JSON.parse(JSON.stringify(data.budget.snapshots));
  assert.equal(frozen['2026-11-13'].free, 200000);
  // 確定済みの期間（11/13〜12/14）の支払う日で、後払いを記録した
  data.borrows.push(later({ date: '2026-11-20', dueDate: '2026-12-01', amount: 50000 }));
  assert.deepEqual(pendingSnapshots(data, '2026-12-20'), []); // 作り直さない
  assert.deepEqual(syncSnapshotSpent(data), []); // 出費の同期にも触れない
  assert.deepEqual(data.budget.snapshots, frozen); // 保存済みの履歴はそのまま
  // 今の期間（12/15〜）とこれからの期間には効く
  data.borrows.push(later({ date: '2026-12-16', dueDate: '2026-12-31', amount: 30000 }));
  assert.equal(periodAmounts(data, periodOf(SETTINGS, '2026-12-20')).free, 170000);
});

test('後払いの影響：支払う日を含む期間の自由に使える額が、いくら減るか（before → after）', () => {
  const data = laterBase([later({ dueDate: '2026-12-31', amount: 3000 })]);
  const imp = laterImpact(data, { amount: 5000, dueDate: '2026-12-31' });
  assert.deepEqual([imp.period.start, imp.period.end], ['2026-12-15', '2027-01-14']);
  assert.deepEqual([imp.before, imp.after, imp.diff, imp.settled, imp.bonus], [197000, 192000, 5000, false, false]);
  // 月末と給料日をまたぐ：12/14 の支払いは前の期間、12/15 は次の期間
  assert.equal(laterImpact(data, { amount: 5000, dueDate: '2026-12-14' }).period.start, '2026-11-13');
  assert.equal(laterImpact(data, { amount: 5000, dueDate: '2026-12-15' }).period.start, '2026-12-15');
  assert.equal(laterImpact(data, { amount: 5000, dueDate: '2026-11-30' }).before, 200000);
});

test('後払いの影響：ボーナスから払うなら減らない。確定した期間は変えないので減らない（settled）', () => {
  const data = laterBase([]);
  const bonus = laterImpact(data, { amount: 5000, dueDate: '2026-12-31', payWith: 'bonus' });
  assert.deepEqual([bonus.before, bonus.after, bonus.diff, bonus.bonus], [200000, 200000, 0, true]);
  data.budget.snapshots['2026-11-13'] = { start: '2026-11-13', end: '2026-12-14', income: 300000, fixed: 100000, savings: 0, extra: 0, free: 200000, spent: 0, leftover: 200000, closedAt: '2026-12-15T00:00:00.000Z' };
  const settled = laterImpact(data, { amount: 5000, dueDate: '2026-12-01' });
  assert.deepEqual([settled.settled, settled.diff, settled.before, settled.after], [true, 0, 200000, 200000]);
});

test('後払いの支払う日の初期値：買った月の翌月の、その名前に決めた支払う日（0＝月末。ない日は月末）', () => {
  const data = makeData({ habit: { laterSources: [{ id: 's27', name: 'テスト27日', payDay: 27 }, { id: 's0', name: 'テスト月末', payDay: 0 }, { id: 's31', name: 'テスト31日', payDay: 31 }, { id: 's10', name: 'テスト10日', payDay: 10 }] } });
  assert.equal(defaultDueDate(data, 'テスト27日', '2026-12-05'), '2027-01-27'); // 年をまたぐ
  assert.equal(defaultDueDate(data, 'テスト月末', '2026-12-05'), '2027-01-31');
  assert.equal(defaultDueDate(data, 'テスト月末', '2027-01-10'), '2027-02-28');
  assert.equal(defaultDueDate(data, 'テスト31日', '2027-01-10'), '2027-02-28');
  assert.equal(defaultDueDate(data, 'テスト10日', '2026-12-31'), '2027-01-10');
  assert.equal(defaultDueDate(data, 's27', '2026-11-30'), '2026-12-27'); // id でも引ける
  // 名前が見つからないときは、翌月の同じ日（なければ月末）
  assert.equal(defaultDueDate(data, 'ない名前', '2026-12-05'), '2027-01-05');
  assert.equal(defaultDueDate(data, '', '2027-01-31'), '2027-02-28');
  // 初期の名前は、月末
  const init = makeData();
  assert.deepEqual(init.habit.laterSources, initialLaterSources());
  assert.equal(defaultDueDate(init, 'キャリア決済', '2026-12-05'), '2027-01-31');
});

test('ボーナスから払うことにできる後払いの候補：支払う日が今日以降で、まだボーナスから払うことにしていないもの（早い順）', () => {
  const data = makeData({
    borrows: [
      later({ id: 'l1', dueDate: '2027-01-20' }),
      later({ id: 'l2', dueDate: '2026-12-10' }), // 今日
      later({ id: 'l3', dueDate: '2026-12-09' }), // 過ぎた
      later({ id: 'l4', dueDate: '2026-12-31', payWith: 'bonus', bonusId: 'bn1' }), // すでにボーナスから払う
      loan({ id: 'l5', debtId: 'x', dueDate: null }),
      later({ id: 'l6', dueDate: '2026-12-31' }),
    ],
  });
  assert.deepEqual(bonusCandidates(data, '2026-12-10').map((b) => b.id), ['l2', 'l6', 'l1']);
});

// =====================================================================
// 4 ボーナスの入れ先
// =====================================================================

/** 会社3社：A（8万・年18%）、B（3万・年12%）、C（15万・年15%）、完済済みの D。利率の高い順は A・C・B、残高の少ない順は B・A・C */
function bonusData(habit = {}, plan = {}) {
  resetIds();
  return makeData({
    debts: [
      debt({ id: 'dA', name: 'テストA社', balance: 80000, rate: 18, payment: 8000 }),
      debt({ id: 'dB', name: 'テストB社', balance: 30000, rate: 12, payment: 5000 }),
      debt({ id: 'dC', name: 'テストC社', balance: 150000, rate: 15, payment: 8000 }),
      debt({ id: 'dD', name: 'テストD社', balance: 0, startBalance: 60000, rate: 15, payment: 6000 }),
    ],
    habit,
    plan,
  });
}
const rowsOf = (r) => r.rows.map((x) => [x.debtId, x.amount, x.paysOff]);

test('ボーナスの入れ先：残高の少ない順（B → A → C）。残高まで入れ、完済の印を付ける。完済済みの会社は出ない', () => {
  const r = bonusPlan(bonusData({ order: 'snowball' }), { amount: 200000, setAside: [{ amount: 20000 }, { amount: 10000 }] }, '2026-12-10');
  assert.deepEqual([r.amount, r.setAsideTotal, r.available, r.negative], [200000, 30000, 170000, false]);
  assert.deepEqual(rowsOf(r), [['dB', 30000, true], ['dA', 80000, true], ['dC', 60000, false]]);
  assert.deepEqual([r.used, r.leftover, r.over, r.overBy], [170000, 0, false, 0]);
  assert.deepEqual([r.paidOffCount, r.freed], [2, 13000]); // B の 5000 と A の 8000
  assert.equal(r.strategy, 'snowball');
  assert.deepEqual(r.rows.map((x) => [x.balance, x.balanceAfter]), [[30000, 0], [80000, 0], [150000, 90000]]);
});

test('ボーナスの入れ先：利率の高い順（A → C → B）にすると、入る順番が変わる', () => {
  const r = bonusPlan(bonusData({ order: 'avalanche' }), { amount: 100000 }, '2026-12-10');
  assert.deepEqual(rowsOf(r), [['dA', 80000, true], ['dC', 20000, false], ['dB', 0, false]]);
  assert.equal(r.strategy, 'avalanche');
  const s = bonusPlan(bonusData({ order: 'snowball' }), { amount: 100000 }, '2026-12-10');
  assert.deepEqual(rowsOf(s), [['dB', 30000, true], ['dA', 70000, false], ['dC', 0, false]]);
});

test('ボーナスの入れ先：「おすすめ」なら、今までどおり buildPlan のおすすめの順番', () => {
  const data = bonusData({ order: 'recommended' });
  const plan = buildPlan(data.debts, {});
  const r = bonusPlan(data, { amount: 100000 }, '2026-12-10');
  assert.deepEqual(r.rows.map((x) => x.debtId), plan[plan.recommended].order);
  assert.equal(r.strategy, plan.recommended);
});

test('ボーナスの入れ先：会社ごとに手で直した額を使う（残高まで）。残りの会社には、残りを順に入れる', () => {
  const data = bonusData({ order: 'snowball' });
  // 取り分け後 170000。C を手で 40000 に → 残り 130000 を B（30000）・A（80000）に入れ、20000 は余る
  const r = bonusPlan(data, { amount: 170000, manual: { dC: 40000 } }, '2026-12-10');
  assert.deepEqual(rowsOf(r), [['dB', 30000, true], ['dA', 80000, true], ['dC', 40000, false]]);
  assert.deepEqual(r.rows.map((x) => x.manual), [false, false, true]);
  assert.deepEqual([r.used, r.leftover, r.over], [150000, 20000, false]);
  // 残高より大きい額は、残高まで。0 円と入れたら、その会社には入れない（手で直した扱い）
  const big = bonusPlan(data, { amount: 500000, manual: { dB: 99999999, dA: 0 } }, '2026-12-10');
  assert.deepEqual(rowsOf(big), [['dB', 30000, true], ['dA', 0, false], ['dC', 150000, true]]);
  assert.equal(big.rows[1].manual, true);
  // 空の欄・null は「手で直していない」
  const blank = bonusPlan(data, { amount: 30000, manual: { dB: '', dA: null } }, '2026-12-10');
  assert.deepEqual(rowsOf(blank), [['dB', 30000, true], ['dA', 0, false], ['dC', 0, false]]);
  assert.deepEqual(blank.rows.map((x) => x.manual), [false, false, false]);
});

test('ボーナスの入れ先：合計が返済に回す額を超えたらエラー（over）。取り分けが額を超えても（negative）', () => {
  const data = bonusData({ order: 'snowball' });
  const over = bonusPlan(data, { amount: 170000, manual: { dA: 80000, dB: 30000, dC: 150000 } }, '2026-12-10');
  assert.deepEqual([over.used, over.over, over.overBy, over.leftover], [260000, true, 90000, 0]);
  const edge = bonusPlan(data, { amount: 100000, manual: { dA: 70000, dB: 30000 } }, '2026-12-10'); // ちょうど
  assert.deepEqual([edge.used, edge.over, edge.overBy], [100000, false, 0]);
  const one = bonusPlan(data, { amount: 100000, manual: { dA: 70000, dB: 30001 } }, '2026-12-10'); // 残高の上限（30000）に切られるので超えない
  assert.deepEqual([one.used, one.over], [100000, false]);
  const neg = bonusPlan(data, { amount: 200000, setAside: [{ amount: 250000 }] }, '2026-12-10');
  assert.deepEqual([neg.available, neg.negative, neg.used, neg.over], [-50000, true, 0, false]);
  assert.ok(neg.rows.every((x) => x.amount === 0));
});

test('ボーナスの入れ先：全部の会社を完済してなお余るとき（leftover）、会社がないとき', () => {
  const data = bonusData({ order: 'snowball' });
  const all = bonusPlan(data, { amount: 1000000 }, '2026-12-10');
  assert.deepEqual([all.paidOffCount, all.used, all.leftover, all.freed], [3, 260000, 740000, 21000]);
  assert.deepEqual([all.after.months, all.after.payoff, all.after.totalInterest, all.after.monthlyPayment], [0, null, 0, 0]);
  assert.equal(all.monthsSaved, all.before.months);
  const none = bonusPlan(makeData({ debts: [debt({ balance: 0 })] }), { amount: 100000 }, '2026-12-10');
  assert.deepEqual([none.rows, none.used, none.leftover, none.paidOffCount], [[], 0, 100000, 0]);
});

test('ボーナスの入れ先：完済の見込み・利息の変化は、buildPlan に一括返済（lumpSum）で入れた結果と同じ（手で直さないとき）', () => {
  for (const order of ['snowball', 'avalanche']) {
    for (const plan of [{}, { monthlyExtra: 3000 }]) {
      for (const amount of [20000, 100000, 170000, 260000]) {
        const data = bonusData({ order }, plan);
        const r = bonusPlan(data, { amount }, '2026-12-10');
        const lump = pickResult(buildPlan(data.debts, { ...plan, lumpSum: r.used }), order);
        assert.deepEqual([r.after.months, r.after.totalInterest], [lump.months, lump.totalInterest], `${order} ${JSON.stringify(plan)} ${amount}`);
        const base = pickResult(buildPlan(data.debts, { ...plan, lumpSum: 0 }), order);
        assert.deepEqual([r.before.months, r.before.totalInterest], [base.months, base.totalInterest]);
        assert.equal(r.monthsSaved, base.months - lump.months);
        assert.equal(r.interestSaved, base.totalInterest - lump.totalInterest);
      }
    }
  }
});

test('ボーナスの入れ先：1社の場合は別の書き方の計算と一致する。完済の見込みの年月も出る', () => {
  const data = makeData({ debts: [debt({ id: 'dA', balance: 100000, rate: 12, payment: 10000 })], habit: { order: 'avalanche' } });
  const r = bonusPlan(data, { amount: 40000 }, '2026-12-10');
  const before = simSingle(100000, 12, 10000);
  const after = simSingle(60000, 12, 10000);
  assert.deepEqual([r.before.months, r.before.totalInterest], [before.months, before.interest]);
  assert.deepEqual([r.after.months, r.after.totalInterest], [after.months, after.interest]);
  assert.deepEqual([r.monthsSaved, r.interestSaved], [before.months - after.months, before.interest - after.interest]);
  assert.deepEqual(r.before.payoff, { y: 2027, m: 11 });
  assert.deepEqual([r.paidOffCount, r.freed], [0, 0]);
  // 手で直して同じ額にしても、同じ結果
  const m = bonusPlan(data, { amount: 40000, manual: { dA: 40000 } }, '2026-12-10');
  assert.deepEqual([m.after.months, m.after.totalInterest], [after.months, after.interest]);
});

test('ボーナスの入れ先：手で直した額でも、残高を減らした分だけの計算になる（完済した会社の返済額は他へ回る）', () => {
  const data = bonusData({ order: 'snowball' });
  // 手で、順番どおりでない入れ方（C に 150000＝完済、B・A には入れない）
  const r = bonusPlan(data, { amount: 150000, manual: { dC: 150000, dB: 0, dA: 0 } }, '2026-12-10');
  assert.deepEqual([r.paidOffCount, r.freed], [1, 8000]);
  // 別の書き方：C を消し、C の返済額（8000）を毎月の上乗せに回した buildPlan
  const expected = pickResult(buildPlan(data.debts.filter((d) => d.id !== 'dC'), { monthlyExtra: 8000 }), 'snowball');
  assert.deepEqual([r.after.months, r.after.totalInterest], [expected.months, expected.totalInterest]);
});

test('ボーナスの入れ先：データを書き換えない', () => {
  const data = deepFreeze(bonusData({ order: 'snowball' }, { monthlyExtra: 1000 }));
  bonusPlan(data, { amount: 100000, setAside: [{ amount: 1 }], manual: { dA: 1 } }, '2026-12-10');
  bonusCandidates(data, '2026-12-10');
});

// =====================================================================
// 3.5 解約待ちの会社
// =====================================================================

test('解約待ちの会社：残高が0で、まだ解約していない会社。「あとで」を押した日から7日間は隠す', () => {
  resetIds();
  const data = makeData({
    debts: [
      debt({ id: 'dA', balance: 0, startBalance: 50000 }), // 解約待ち
      debt({ id: 'dB', balance: 0, startBalance: 50000, closedAt: '2026-12-01' }), // 解約済み
      debt({ id: 'dC', balance: 100 }), // 返済中
    ],
  });
  const ids = (today, snoozed) => pendingCloseDebts(data, today, snoozed).map((d) => d.id);
  assert.equal(SNOOZE_DAYS, 7);
  assert.deepEqual(ids('2026-12-07'), ['dA']);
  assert.deepEqual(ids('2026-12-07', { dA: '2026-12-07' }), []); // 押した日
  assert.deepEqual(ids('2026-12-13', { dA: '2026-12-07' }), []); // 6日後はまだ隠す
  assert.deepEqual(ids('2026-12-14', { dA: '2026-12-07' }), ['dA']); // 7日後に戻る
  assert.deepEqual(ids('2027-01-02', { dA: '2026-12-30' }), []); // 年をまたぐ（3日後）
  assert.deepEqual(ids('2026-12-07', { dA: '2026-12-20' }), ['dA']); // 未来の日付（端末の時計のずれ）は隠さない
  assert.deepEqual(ids('2026-12-07', { dA: 'x', dC: '2026-12-07' }), ['dA']);
  assert.deepEqual(pendingCloseDebts(makeData({ debts: [] }), '2026-12-07'), []);
});

// =====================================================================
// 3.6 記録し忘れ
// =====================================================================

/** 給料日15日。期間 12/15〜1/14。数え始めは 12/10 */
function statusData({ spends = [], zeroDays = [], since = '2026-12-10' } = {}) {
  resetIds();
  return makeData({ settings: SETTINGS, spends, zeroDays, habit: { since } });
}

test('記録の状況：出費が0件で「0円の日」でもない日は、記録がない（missing）', () => {
  const none = recordStatus(statusData(), '2026-12-20');
  assert.deepEqual(none.today, { date: '2026-12-20', count: 0, zero: false, missing: true });
  assert.deepEqual(none.yesterday, { date: '2026-12-19', count: 0, zero: false, missing: true, ask: true });
  const spent = recordStatus(statusData({ spends: [spend({ date: '2026-12-20', amount: 500 }), spend({ date: '2026-12-20', amount: 300 }), spend({ date: '2026-12-19', amount: 100 }), spend({ date: '2026-12-18', amount: 100 })] }), '2026-12-20');
  assert.deepEqual([spent.today.count, spent.today.missing, spent.yesterday.count, spent.yesterday.missing, spent.yesterday.ask], [2, false, 1, false, false]);
  const zero = recordStatus(statusData({ zeroDays: ['2026-12-20', '2026-12-19'] }), '2026-12-20');
  assert.deepEqual([zero.today.zero, zero.today.missing, zero.yesterday.zero, zero.yesterday.missing, zero.yesterday.ask], [true, false, true, false, false]);
  const both = recordStatus(statusData({ zeroDays: ['2026-12-20'], spends: [spend({ date: '2026-12-20', amount: 1 })] }), '2026-12-20'); // 0円の日にしたあと記録した
  assert.equal(both.today.missing, false);
});

test('昨日のカード：今の期間の中で、数え始めより後で、まだ閉じていない日だけ聞く', () => {
  const ask = (opts, today = '2026-12-20', data = statusData()) => recordStatus(data, today, opts).yesterday.ask;
  assert.equal(ask({}), true);
  assert.equal(ask({ dismissed: '2026-12-19' }), false); // 閉じた日はもう聞かない
  assert.equal(ask({ dismissed: '2026-12-18' }), true); // 別の日に閉じたものは関係ない
  // 期間をまたぐ：今日が 12/15（期間の初日）なら、昨日 12/14 は前の期間なので聞かない
  assert.equal(ask({}, '2026-12-15'), false);
  assert.equal(ask({}, '2026-12-16'), true);
  // 月・年をまたぐ：今日が 2027/1/1 の昨日は 2026/12/31（同じ期間）
  assert.equal(recordStatus(statusData(), '2027-01-01').yesterday.date, '2026-12-31');
  assert.equal(ask({}, '2027-01-01'), true);
  // 数え始め：昨日が数え始めの日・それより前は聞かない（より後だけ）
  assert.equal(ask({}, '2026-12-20', statusData({ since: '2026-12-19' })), false);
  assert.equal(ask({}, '2026-12-20', statusData({ since: '2026-12-18' })), true);
  assert.equal(ask({}, '2026-12-20', statusData({ since: '2026-12-25' })), false);
  assert.equal(ask({}, '2026-12-20', statusData({ since: null })), false);
});

test('夜の一言（late）：20時以降で、今日の記録がないとき', () => {
  assert.equal(LATE_HOUR, 20);
  const late = (hour, data = statusData()) => recordStatus(data, '2026-12-20', { hour }).late;
  assert.equal(late(19), false);
  assert.equal(late(20), true);
  assert.equal(late(23), true);
  assert.equal(late(null), false);
  assert.equal(recordStatus(statusData(), '2026-12-20').late, false); // 時刻を渡さなければ false
  assert.equal(late(21, statusData({ spends: [spend({ date: '2026-12-20', amount: 1 })] })), false);
  assert.equal(late(21, statusData({ zeroDays: ['2026-12-20'] })), false);
});

test('記録の状況：データを書き換えない。budget.zeroDays のない古い形でも止まらない', () => {
  recordStatus(deepFreeze(statusData({ spends: [spend({ date: '2026-12-20', amount: 1 })] })), '2026-12-20', { hour: 21 });
  const old = statusData();
  delete old.budget.zeroDays;
  assert.equal(recordStatus(old, '2026-12-20').today.missing, true);
});

// =====================================================================
// 3.1 1タップの今日の回数
// =====================================================================

test('1タップ：今日そのボタンで記録した回数（メモ＝ボタンの名前、カテゴリが一致する、今日の出費だけ）', () => {
  resetIds();
  const data = makeData({
    quick: [
      { id: 'q1', label: 'コンビニ', amount: 500, category: 'food' },
      { id: 'q2', label: '飲み物', amount: null, category: 'food' },
      { id: 'q3', label: 'テスト', amount: 100, category: '' },
      { id: 'q4', label: '飲み会', amount: null, category: 'social' },
    ],
    spends: [
      spend({ date: '2026-12-20', amount: 500, category: 'food', memo: 'コンビニ' }),
      spend({ date: '2026-12-20', amount: 480, category: 'food', memo: 'コンビニ' }), // 金額が違っても数える
      spend({ date: '2026-12-20', amount: 500, category: 'daily', memo: 'コンビニ' }), // カテゴリが違う
      spend({ date: '2026-12-19', amount: 500, category: 'food', memo: 'コンビニ' }), // 昨日
      spend({ date: '2026-12-20', amount: 100, category: '', memo: 'テスト' }), // カテゴリなしどうし
      spend({ date: '2026-12-20', amount: 100, category: 'food', memo: 'テスト' }),
      spend({ date: '2026-12-20', amount: 100, category: 'food', memo: 'コンビニ弁当' }), // メモが違う
    ],
  });
  assert.deepEqual(quickCounts(data, '2026-12-20'), { q1: 2, q2: 0, q3: 1, q4: 0 });
  assert.deepEqual(quickCounts(data, '2026-12-19'), { q1: 1, q2: 0, q3: 0, q4: 0 });
  assert.deepEqual(quickCounts(makeData({ quick: [] }), '2026-12-20'), {});
  assert.deepEqual(Object.keys(quickCounts(makeData(), '2026-12-20')), initialQuick().map((q) => q.id));
});

// =====================================================================
// 返す順番の設定（buildPlan の結果から選ぶ）
// =====================================================================

test('返す順番：「おすすめ」なら今までどおり plan.recommended。利率の高い順・残高の少ない順を選べる', () => {
  const data = bonusData();
  const plan = buildPlan(data.debts, { monthlyExtra: 3000 });
  assert.equal(pickResult(plan, 'recommended'), plan[plan.recommended]);
  assert.equal(pickResult(plan, 'avalanche'), plan.avalanche);
  assert.equal(pickResult(plan, 'snowball'), plan.snowball);
  assert.deepEqual(pickResult(plan, 'avalanche').order, ['dA', 'dC', 'dB']); // 利率 18・15・12
  assert.deepEqual(pickResult(plan, 'snowball').order, ['dB', 'dA', 'dC']); // 残高 3万・8万・15万
  // 設定がない・知らない値は「おすすめ」
  for (const x of [undefined, null, '', 'weird', 'base']) assert.equal(pickResult(plan, x), plan[plan.recommended]);
  assert.equal(pickResult(plan, 'avalanche').strategy, 'avalanche');
});

test('返す順番：もしも（返済への上乗せを変えたときの完済時期・利息）も、設定の順番に従う', () => {
  const period = periodOf(SETTINGS, '2026-12-20');
  const mk = (order) => bonusData({ order });
  // 上乗せ 0 → 3,000円。どちらの順番でも、buildPlan の同じ順番の結果と一致する
  const plan = buildPlan(mk('snowball').debts, { lumpSum: 0, monthlyExtra: 3000 });
  assert.notEqual(plan.avalanche.totalInterest, plan.snowball.totalInterest); // 順番で結果が違うデータであること
  for (const order of ['avalanche', 'snowball']) {
    const r = whatIf(mk(order), [{ type: 'extra', value: 3000 }], period);
    assert.equal(r.plan.after.months, plan[order].months, `${order}：月数`);
    assert.equal(r.plan.after.totalInterest, plan[order].totalInterest, `${order}：利息`);
  }
  // 設定がない（おすすめ）なら今までどおり
  const rec = whatIf(mk('recommended'), [{ type: 'extra', value: 3000 }], period);
  assert.equal(rec.plan.after.totalInterest, plan[plan.recommended].totalInterest);
});

// =====================================================================
// 3.4 ボーナスの返済計画の進み具合
// =====================================================================

/** 会社 dA（残高8万）・dB（3万）・dC（15万）・dD（完済）。返済の記録 rec1（dA）がある */
function progressData(allocation, doneAt = null, extra = {}) {
  const data = bonusData({ order: 'snowball' });
  data.records = [{ id: 'rec1', debtId: 'dA', date: '2026-12-12', type: 'extra', amount: 50000, interest: 0, principal: 50000, balanceAfter: 80000, createdAt: '2026-12-12T00:00:00.000Z' }];
  data.bonuses = [bonusRecord({ id: 'bn1', date: '2026-12-10', allocation, doneAt, ...extra })];
  return data;
}

test('ボーナスの進み具合：返した行（記録がある）・まだの行・会社が無い行・残高が0の行を分ける。まだの額は残高までに切る', () => {
  const data = progressData([
    { debtId: 'dA', amount: 50000, recordId: 'rec1' }, // 返した
    { debtId: 'dB', amount: 30000, recordId: null }, // まだ
    { debtId: 'dC', amount: 200000, recordId: null }, // まだ。残高 15万までに切る
    { debtId: 'dD', amount: 10000, recordId: null }, // 残高が0（完済済み）
    { debtId: 'gone', amount: 10000, recordId: null }, // 会社が見つからない
  ]);
  const p = bonusProgress(data, data.bonuses[0]);
  assert.deepEqual(p.rows.map((r) => [r.debtId, r.done, r.pending, r.settled, r.missing, r.amount]), [
    ['dA', true, false, false, false, 50000],
    ['dB', false, true, false, false, 30000],
    ['dC', false, true, false, false, 150000],
    ['dD', false, false, true, false, 10000],
    ['gone', false, false, false, true, 10000],
  ]);
  assert.deepEqual([p.pending, p.pendingAmount, p.doneCount, p.finished], [2, 180000, 1, false]);
  assert.equal(p.rows[0].record.id, 'rec1');
  assert.equal(p.rows[4].name, '（削除した会社）');
  // 記録が見つからない recordId は「まだ」の扱い（消された記録）
  const lost = progressData([{ debtId: 'dB', amount: 30000, recordId: 'no-such-record' }]);
  assert.deepEqual([bonusProgress(lost, lost.bonuses[0]).pending, bonusProgress(lost, lost.bonuses[0]).doneCount], [1, 0]);
});

test('ボーナスの進み具合：入れ先が空・全部返した・全部残高0なら finished', () => {
  const none = progressData([]);
  assert.equal(bonusProgress(none, none.bonuses[0]).finished, true);
  const all = progressData([{ debtId: 'dA', amount: 50000, recordId: 'rec1' }]);
  assert.deepEqual([bonusProgress(all, all.bonuses[0]).finished, bonusProgress(all, all.bonuses[0]).pending], [true, 0]);
  const zero = progressData([{ debtId: 'dD', amount: 5000, recordId: null }]);
  assert.equal(bonusProgress(zero, zero.bonuses[0]).finished, true);
});

test('今進めている計画：まだ返していない行があって、終わりにしていない、一番新しいボーナス。なければ null', () => {
  const rows = [{ debtId: 'dB', amount: 30000, recordId: null }];
  assert.equal(activeBonusPlan(progressData(rows, '2026-12-11T00:00:00.000Z')), null, 'doneAt があれば（取りやめ・完了）対象外');
  assert.equal(activeBonusPlan(progressData([{ debtId: 'dA', amount: 50000, recordId: 'rec1' }])), null, '全部返していれば対象外');
  assert.equal(activeBonusPlan(progressData([])), null);
  assert.equal(activeBonusPlan(makeData()), null, 'ボーナスがなければ null');
  const act = activeBonusPlan(progressData(rows));
  assert.equal(act.bonus.id, 'bn1');
  assert.deepEqual([act.progress.pending, act.progress.pendingAmount], [1, 30000]);
  // 2つあれば新しい日付のほう
  const two = progressData(rows);
  two.bonuses.push(bonusRecord({ id: 'bn2', date: '2026-12-15', allocation: [{ debtId: 'dC', amount: 1000, recordId: null }] }));
  assert.equal(activeBonusPlan(two).bonus.id, 'bn2');
  // 入力を書き換えない
  const frozen = deepFreeze(progressData(rows));
  assert.doesNotThrow(() => activeBonusPlan(frozen));
});

// ---- 3.7 プッシュ通知の「今日の記録の状況」（kanzai-flags） ----

test('通知の状況：今日の出費の件数・0円の日だけを持ち、連続日数・金額・名前は入れない', () => {
  const today = '2026-12-20';
  const base = { settings: { payday: 15, shiftEarly: true }, habit: { since: '2026-12-01' } };
  // 記録なし：0件・0円の日でない（連続日数は、数え始めていても入れない＝通知から借金だとわからないように）
  assert.deepEqual(flagsOf(makeData(base), today), { date: today, count: 0, zero: false, prevMissing: true });
  // 記録あり：今日の分だけ数える（昨日・明日の出費は数えない）
  const spends = [spend({ date: today, amount: 500, memo: 'テスト昼食' }), spend({ date: today, amount: 300 }), spend({ date: '2026-12-19', amount: 900 }), spend({ date: '2026-12-21', amount: 100 })];
  const f = flagsOf(makeData({ ...base, spends }), today);
  assert.deepEqual(f, { date: today, count: 2, zero: false, prevMissing: false }); // 昨日（12/19）の記録もある
  assert.deepEqual(Object.keys(f).sort(), ['count', 'date', 'prevMissing', 'zero']);
  assert.ok(!JSON.stringify(f).includes('テスト'), '名前は入らない');
  // 0円の日
  assert.deepEqual(flagsOf(makeData({ ...base, zeroDays: [today] }), today), { date: today, count: 0, zero: true, prevMissing: true });
  // 借り直した日・数え始めていないときも、streak は入らない
  assert.ok(!('streak' in flagsOf(makeData({ ...base, borrows: [later({ date: today })] }), today)));
  assert.ok(!('streak' in flagsOf(makeData({ settings: base.settings }), today)));
  // 昨日の記録がない（prevMissing）：カードを閉じた日・数え始めた日より前・昨日が0円の日は、知らせない
  assert.equal(flagsOf(makeData(base), today, { dismissed: '2026-12-19' }).prevMissing, false);
  assert.equal(flagsOf(makeData({ ...base, habit: { since: '2026-12-19' } }), today).prevMissing, false);
  assert.equal(flagsOf(makeData({ ...base, zeroDays: ['2026-12-19'] }), today).prevMissing, false);
  // データを書き換えない
  assert.doesNotThrow(() => flagsOf(deepFreeze(makeData({ ...base, spends })), today));
});
