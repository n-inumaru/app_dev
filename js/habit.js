/**
 * 習慣づくりの計算（画面とは独立した純粋な関数）。設計書 docs/habit-design.md の「3」「4」のとおり。
 *
 * 入力は、アプリのデータ全体 data（data.debts・data.borrows・data.bonuses・data.habit・data.budget・data.plan）。
 * 日付は 'YYYY-MM-DD'（端末の日付）。「今日」は引数で受け取る（この中では new Date() を使わない）。
 * 金額は円。data は書き換えない。
 *
 * 用語：
 * - 借り直し（borrow）＝ 借入（kind 'loan'。登録した会社から借りた）と、後払い（kind 'later'。キャリア決済・分割・リボなど）
 * - 数え始めの日 S（data.habit.since）、最後に借りた日 L（S 以降〜今日の借り直しの日付のうち一番新しい日）
 */

import { addDays, addMonths, addMonthsISO, daysInMonth, diffDays, parseISO, toISO } from './dates.js';
import { activeDebts, periodAmounts, periodOf } from './budget.js';
import { buildPlan, pickResult } from './calc.js';

const toInt = (v) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? n : 0;
};
const toYen = (v) => Math.max(0, toInt(v));
const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);

/** お祝いする節目（日数） */
export const MILESTONES = [7, 30, 60, 100, 180, 365];

/** 解約の手続きカードを「あとで」で隠す日数 */
export const SNOOZE_DAYS = 7;

/** 夜のアプリの中のお知らせを目立たせる時刻（20時以降） */
export const LATE_HOUR = 20;

// ---- 3.3 借り直しなし ○日連続 ----

/**
 * 連続日数・最長・最後に借りた日（設計書 3.3）
 * - L がない：連続 = 今日 − S + 1（S の当日が1日目）。L がある：連続 = 今日 − L（借りた当日は0日）
 * - S より前の日付の記録は、連続にも最長にも数えない。今日より後の日付の記録も、まだ起きていないので数えない
 * - 最長 = S〜今日の間で、借り直しのない日が続いた一番長い日数（記録から毎回計算する。保存しない）
 * @returns {{started, since, last, days, longest, borrowedToday}}
 *   started＝数え始めている（S があり、今日が S 以降）。started でなければ days・longest は 0
 */
export function streakOf(data, today) {
  const since = data.habit?.since ?? null;
  const none = { started: false, since, last: null, days: 0, longest: 0, borrowedToday: false };
  if (!since || today < since) return none;
  const dates = [...new Set((data.borrows || []).map((b) => b.date).filter((d) => d >= since && d <= today))].sort();
  const last = dates.length ? dates[dates.length - 1] : null;
  const days = last ? diffDays(last, today) : diffDays(since, today) + 1;
  // 借り直しのない日が続いた区間 [from, d−1] の長さ（d−from）の最大。最後の区間は [from, 今日]
  let longest = 0;
  let from = since;
  for (const d of dates) {
    longest = Math.max(longest, diffDays(from, d));
    from = addDays(d, 1);
  }
  longest = Math.max(longest, diffDays(from, today) + 1);
  return { started: true, since, last, days, longest, borrowedToday: last === today };
}

/**
 * 節目（7・30・60・100・180・365日）。お祝いは、その節目に初めて開いたとき1回だけ。
 * celebrated＝お祝いした節目の日数（保存してある値）。
 * - 連続がそれより短くなっていたら（途中でリセットされた）、お祝いし直せるように 0 に戻す
 * - 今の連続が届いている一番大きい節目が、お祝い済みより大きければ due（今日お祝いする節目）
 * @returns {{due: number|null, celebrated: number, next: number|null, remaining: number|null}}
 *   celebrated＝保存する値（due があれば due、なければ今の値。変わったら保存する）、
 *   next＝次の節目、remaining＝次の節目まであと何日
 */
export function milestoneOf(days, celebrated = 0) {
  const done = celebrated > days ? 0 : celebrated;
  const reached = MILESTONES.filter((m) => m <= days);
  const top = reached.length ? reached[reached.length - 1] : 0;
  const due = top > done ? top : null;
  const next = MILESTONES.find((m) => m > days) ?? null;
  return { due, celebrated: due ?? done, next, remaining: next === null ? null : next - days };
}

// ---- 3.2 借り直しの影響 ----

/** 借入したあとの会社（残高が増える。startBalance は、残高がそれを超えたときだけ上げる。完済していたら返済中に戻り、解約の印は外れる） */
export function borrowedDebt(debt, amount, now = debt.updatedAt) {
  const balance = toInt(debt.balance) + toYen(amount);
  return { ...debt, balance, startBalance: Math.max(toInt(debt.startBalance), balance), closedAt: null, updatedAt: now };
}

/** 借入の記録を消したあとの会社（その分だけ残高を戻す。0未満にはしない。startBalance は下げない） */
export function revertedDebt(debt, amount, now = debt.updatedAt) {
  return { ...debt, balance: Math.max(0, toInt(debt.balance) - toYen(amount)), updatedAt: now };
}

/**
 * 返し方の結果（plan のうち、返す順番の設定で選んだもの）を、画面に出す形にする。
 * payoff＝完済の見込みの年月 {y, m}（今月から months か月後。すでに完済済みなら null）
 */
function summarize(result, today, monthlyPayment) {
  const { y, m } = parseISO(today);
  return {
    strategy: result.strategy,
    finished: result.finished,
    months: result.months,
    totalInterest: result.totalInterest,
    payoff: result.finished && result.months > 0 ? addMonths(y, m, result.months) : null,
    monthlyPayment,
  };
}

const paymentOf = (debts) => debts.filter((d) => toInt(d.balance) > 0).reduce((s, d) => s + toYen(d.payment), 0);

/**
 * 借入の影響：借りる前と後で、その会社の残高・完済の見込み・利息の合計がどう変わるか（今の返し方＝data.plan と、返す順番の設定で比べる）
 * 会社が見つからないときは null。data は書き換えない。
 * @returns {{debtId, balanceBefore, balanceAfter, reopened, before, after, monthsDiff, interestDiff}}
 *   reopened＝完済していた会社が返済中に戻る。before／after＝{strategy, finished, months, totalInterest, payoff, monthlyPayment}。
 *   monthsDiff＝完済が何か月のびるか、interestDiff＝利息の合計がいくら増えるか（どちらかが完済できない（stuck）ときは null）
 */
export function loanImpact(data, debtId, amount, today) {
  const debt = (data.debts || []).find((d) => d.id === debtId);
  if (!debt) return null;
  const order = data.habit?.order;
  const afterDebts = data.debts.map((d) => (d.id === debtId ? borrowedDebt(d, amount) : d));
  const planBefore = buildPlan(data.debts, data.plan || {});
  const planAfter = buildPlan(afterDebts, data.plan || {});
  const before = summarize(pickResult(planBefore, order), today, paymentOf(data.debts));
  const after = summarize(pickResult(planAfter, order), today, paymentOf(afterDebts));
  const both = before.finished && after.finished;
  return {
    debtId,
    balanceBefore: toInt(debt.balance),
    balanceAfter: toInt(debt.balance) + toYen(amount),
    reopened: toInt(debt.balance) <= 0,
    before,
    after,
    monthsDiff: both ? after.months - before.months : null,
    interestDiff: both ? after.totalInterest - before.totalInterest : null,
  };
}

/**
 * 後払いの影響：支払う日（dueDate）を含む期間の、自由に使える額が、いくら減るか。
 * payWith が 'bonus'（ボーナスから払う）なら家計の固定費に入らないので、減らない。
 * 確定した期間（履歴がある期間）は、あとから変えない決まり（budget-design 4.4）なので、減らない（settled: true）。
 * @returns {{period, before, after, diff, settled, bonus}} diff＝減る額（before − after。0以上）
 */
export function laterImpact(data, { amount, dueDate, payWith = 'budget' }) {
  const period = periodOf(data.budget.settings, dueDate);
  const snap = data.budget.snapshots?.[period.key];
  const bonus = payWith === 'bonus';
  if (snap) return { period, before: snap.free, after: snap.free, diff: 0, settled: true, bonus };
  const before = periodAmounts(data, period).free;
  if (bonus) return { period, before, after: before, diff: 0, settled: false, bonus };
  const added = { id: 'habit-preview', kind: 'later', amount: toYen(amount), dueDate, payWith: 'budget' };
  const after = periodAmounts({ ...data, borrows: [...(data.borrows || []), added] }, period).free;
  return { period, before, after, diff: before - after, settled: false, bonus };
}

/**
 * 後払いの支払う日の初期値：買った日の翌月の、その名前に決めた支払う日（payDay。0＝月末。その月に無い日は月末）。
 * 名前（id か name）が見つからない・支払う日がないときは、翌月の同じ日（なければ月末）。
 */
export function defaultDueDate(data, source, date) {
  const src = (data.habit?.laterSources || []).find((s) => s.id === source || s.name === source);
  if (!src || !Number.isInteger(src.payDay)) return addMonthsISO(date, 1);
  const { y, m } = parseISO(date);
  const t = addMonths(y, m, 1);
  const dim = daysInMonth(t.y, t.m);
  return toISO(t.y, t.m, src.payDay === 0 ? dim : Math.min(src.payDay, dim));
}

// ---- 3.4 / 4 ボーナスの入れ先 ----

/**
 * ボーナスから払うことにできる後払いの候補：支払う日が今日以降で、まだボーナスから払うことにしていないもの（支払う日の早い順）
 */
export function bonusCandidates(data, today) {
  return (data.borrows || [])
    .filter((b) => b.kind === 'later' && b.payWith !== 'bonus' && b.dueDate >= today)
    .sort((a, b) => (a.dueDate < b.dueDate ? -1 : a.dueDate > b.dueDate ? 1 : 0));
}

/**
 * ボーナスの入れ先の提案（設計書 3.4・4）
 * 返済に回す額 = ボーナスの額 − 先に取り分けるものの合計。返済中の会社に、返す順番の設定（data.habit.order）の順に、
 * 上から min(残り, 残高) を入れる。会社ごとに手で直した額（manual）があれば、それを使う（その会社の残高まで）。残りの会社に、残りを順に入れる。
 *
 * @param input {{amount: number, setAside?: {amount: number}[], manual?: {[debtId]: number}}}
 * @returns {{amount, setAsideTotal, available, negative, rows, used, leftover, over, overBy, paidOffCount, freed, strategy, before, after, monthsSaved, interestSaved}}
 *   available＝返済に回す額（取り分けが額を超えるとマイナス＝negative）
 *   rows＝返済中の会社（返す順）{debtId, name, balance, amount, manual, paysOff（完済の印）, balanceAfter}
 *   used＝入れ先の合計、leftover＝入れ先に入れきれず余る額（over のときは 0）、
 *   over＝入れ先の合計が返済に回す額を超えた（エラー）、overBy＝超えた額
 *   paidOffCount＝完済する会社の数、freed＝完済する会社の毎月の返済額の合計（毎月の返済が浮く額）
 *   before／after＝今の返し方と、入れたあとの返し方（payoff・months・totalInterest。lumpSum 0 どうし。完済した会社の分は他の会社へ回す前提のまま）
 *   monthsSaved・interestSaved＝完済が何か月早まるか・利息がいくら減るか（どちらかが完済できないときは null）
 */
export function bonusPlan(data, input, today) {
  const amount = toYen(input.amount);
  const setAsideTotal = (input.setAside || []).reduce((s, r) => s + toYen(r.amount), 0);
  const available = amount - setAsideTotal;
  const manual = input.manual || {};
  const plan = buildPlan(data.debts || [], { ...(data.plan || {}), lumpSum: 0 });
  const picked = pickResult(plan, data.habit?.order);
  const byId = new Map(activeDebts(data).map((d) => [d.id, d]));

  const isManual = (id) => Object.hasOwn(manual, id) && manual[id] !== null && manual[id] !== undefined && manual[id] !== '';
  const manualAmount = (id) => clamp(toYen(manual[id]), 0, toInt(byId.get(id).balance));
  const manualSum = picked.order.filter(isManual).reduce((s, id) => s + manualAmount(id), 0);
  let autoLeft = Math.max(0, available - manualSum);
  const rows = picked.order.map((id) => {
    const d = byId.get(id);
    const balance = toInt(d.balance);
    const manualRow = isManual(id);
    const amt = manualRow ? manualAmount(id) : Math.min(autoLeft, balance);
    if (!manualRow) autoLeft -= amt;
    return { debtId: id, name: d.name, balance, amount: amt, manual: manualRow, paysOff: amt >= balance && balance > 0, balanceAfter: balance - amt };
  });

  const used = rows.reduce((s, r) => s + r.amount, 0);
  const over = used > Math.max(0, available);
  const paidOff = rows.filter((r) => r.paysOff);
  const freed = paidOff.reduce((s, r) => s + toYen(byId.get(r.debtId).payment), 0);

  // 入れたあとの返し方：入れた分だけ残高を減らし、完済した会社の毎月の返済額は、毎月の上乗せに足して他の会社へ回す
  // （buildPlan の lumpSum で入れる計算と同じ結果になる。会社ごとに額を手で直したときにも使える）
  const afterDebts = (data.debts || []).map((d) => {
    const r = rows.find((x) => x.debtId === d.id);
    return r ? { ...d, balance: r.balanceAfter } : d;
  });
  const basePlan = data.plan || {};
  const planAfter = buildPlan(afterDebts, { ...basePlan, lumpSum: 0, monthlyExtra: toYen(basePlan.monthlyExtra) + freed });
  const before = summarize(picked, today, paymentOf(data.debts || []));
  const after = summarize(planAfter[picked.strategy], today, paymentOf(data.debts || []) - freed);
  const both = before.finished && after.finished;
  return {
    amount,
    setAsideTotal,
    available,
    negative: available < 0,
    rows,
    used,
    leftover: over ? 0 : Math.max(0, available) - used,
    over,
    overBy: over ? used - Math.max(0, available) : 0,
    paidOffCount: paidOff.length,
    freed,
    strategy: picked.strategy,
    before,
    after,
    monthsSaved: both ? before.months - after.months : null,
    interestSaved: both ? before.totalInterest - after.totalInterest : null,
  };
}

// ---- 3.4 ボーナスの返済計画の進み具合 ----

/**
 * ボーナスの返済計画の進み具合（設計書 3.4）。入れ先（allocation）の行ごとに、返したか・まだか・会社がもう無いかを見る。
 * - done＝「返した」で返済の記録ができている行（recordId が実在する）
 * - pending＝まだ返していない行（会社があって、残高が0より大きい）。額は、今の残高までに切る（残高が減っていたとき）
 * - 会社が見つからない行（missing）・残高が0になった行（settled）は、返すものがないので、pending に数えない
 * @returns {{rows: {debtId, name, planned, amount, recordId, record, done, missing, settled, pending, balance}[], pending: number, pendingAmount: number, doneCount: number, finished: boolean}}
 */
export function bonusProgress(data, bonus) {
  const rows = (bonus.allocation || []).map((a) => {
    const debt = (data.debts || []).find((d) => d.id === a.debtId) || null;
    const record = a.recordId ? ((data.records || []).find((r) => r.id === a.recordId) ?? null) : null;
    const done = Boolean(record);
    const balance = debt ? toInt(debt.balance) : 0;
    const missing = !debt;
    const settled = !done && !missing && balance <= 0;
    const pending = !done && !missing && !settled;
    return {
      debtId: a.debtId,
      name: debt ? debt.name : '（削除した会社）',
      planned: toYen(a.amount),
      amount: pending ? Math.min(toYen(a.amount), balance) : toYen(a.amount),
      recordId: done ? a.recordId : null,
      record,
      done,
      missing,
      settled,
      pending,
      balance,
    };
  });
  const pendingRows = rows.filter((r) => r.pending);
  return {
    rows,
    pending: pendingRows.length,
    pendingAmount: pendingRows.reduce((s, r) => s + r.amount, 0),
    doneCount: rows.filter((r) => r.done).length,
    finished: pendingRows.length === 0,
  };
}

/**
 * 今進めているボーナスの返済計画（1つだけ。設計書 3.4「計画は1つずつ」）：まだ終わりにしていなくて（doneAt なし）、返していない行がある、一番新しいボーナス。なければ null
 * @returns {{bonus, progress}|null}
 */
export function activeBonusPlan(data) {
  const list = (data.bonuses || [])
    .filter((b) => !b.doneAt)
    .map((bonus) => ({ bonus, progress: bonusProgress(data, bonus) }))
    .filter((x) => !x.progress.finished);
  if (!list.length) return null;
  list.sort((a, b) => (a.bonus.date < b.bonus.date ? 1 : a.bonus.date > b.bonus.date ? -1 : a.bonus.createdAt < b.bonus.createdAt ? 1 : -1));
  return list[0];
}

// ---- 3.5 解約待ちの会社 ----

/**
 * 解約の手続きカードを出す会社：残高が0で、まだ解約していない（closedAt がない）会社。
 * snoozed＝「あとで」を押した日（{ [会社の id]: 'YYYY-MM-DD' }。画面の prefs に置く）。押した日から7日間は隠す
 */
export function pendingCloseDebts(data, today, snoozed = {}) {
  return (data.debts || []).filter((d) => {
    if (toInt(d.balance) > 0 || d.closedAt) return false;
    const day = snoozed[d.id];
    if (typeof day !== 'string' || day > today) return true;
    return diffDays(day, today) >= SNOOZE_DAYS;
  });
}

// ---- 3.6 記録し忘れ ----

/**
 * 今日・昨日の記録の状況（設計書 3.6）
 * - 出費が0件で、「0円の日」にもしていない日は missing（記録がない）
 * - 昨日のカード（ask）：昨日が missing で、今の期間の中で、数え始め（habit.since）より後で、まだ閉じていない
 * @param opts {{dismissed?: string|null, hour?: number|null}}
 *   dismissed＝昨日のカードを閉じた日（その日はもう聞かない。prefs に置く）、hour＝今の時（0〜23）
 * @returns {{today, yesterday, late}} today／yesterday＝{date, count, zero, missing}（yesterday には ask も）、
 *   late＝夜（20時以降）で、今日の記録がない（今日のカードの一言を目立たせる）
 */
export function recordStatus(data, today, opts = {}) {
  const budget = data.budget;
  const yesterdayISO = addDays(today, -1);
  const zero = new Set(budget.zeroDays || []);
  const counts = { [today]: 0, [yesterdayISO]: 0 };
  for (const s of budget.spends) if (s.date in counts) counts[s.date] += 1;
  const status = (date) => ({ date, count: counts[date], zero: zero.has(date), missing: counts[date] === 0 && !zero.has(date) });
  const t = status(today);
  const y = status(yesterdayISO);
  const since = data.habit?.since ?? null;
  const ask = y.missing && Boolean(since) && yesterdayISO > since && yesterdayISO >= periodOf(budget.settings, today).start && opts.dismissed !== yesterdayISO;
  return { today: t, yesterday: { ...y, ask }, late: t.missing && typeof opts.hour === 'number' && opts.hour >= LATE_HOUR };
}

// ---- 3.7 夜の通知：端末の中の「記録の状況」（kanzai-flags） ----

/**
 * サービスワーカーが通知の文を決めるための、小さな状況（設計書 docs/periodic-notify-design.md）。金額・名前は入れない。
 * - count＝今日の出費の件数、zero＝今日を「0円の日」にしたか
 * - prevMissing＝昨日の記録がなく、知らせてよい（「昨日のカード」を出すのと同じ条件。閉じた日は知らせない）
 * （2.0.0 から streak＝借り直しなしの連続日数は入れない。古い版が書いた streak が残っていても、sw.js は使わない）
 * @returns {{date: string, count: number, zero: boolean, prevMissing: boolean}}
 */
export function flagsOf(data, today, { dismissed = null } = {}) {
  const st = recordStatus(data, today, { dismissed });
  // 連続日数（streak）は入れない（docs/finance-design.md の「6」。通知から借金だとわからないように）
  return { date: today, count: st.today.count, zero: st.today.zero, prevMissing: st.yesterday.ask };
}

// ---- 3.1 1タップ記録 ----

/**
 * ボタンごとの、今日そのボタンで記録した回数（同じ日のメモ＝ボタンの名前、カテゴリが一致する出費を数える）
 * @returns {{[quickId]: number}} 0回のボタンも入る
 */
export function quickCounts(data, today) {
  const todays = data.budget.spends.filter((s) => s.date === today);
  const out = {};
  for (const q of data.budget.quick || []) {
    out[q.id] = todays.filter((s) => s.memo === q.label && (s.category || '') === (q.category || '')).length;
  }
  return out;
}
