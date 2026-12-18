// データの保存と読み込み（このスマホのブラウザの中だけ。外部には送らない）

import { addMonthsISO, isValidISO } from './dates.js';
import { EVERY_CHOICES, FIXED_CATEGORIES, SPEND_CATEGORIES, WEEKDAYS_DEFAULT } from './budget.js';

const DATA_KEY = 'kanzai-navi:data';
const LOCK_KEY = 'kanzai-navi:lock';
const PREFIX = 'kanzai-navi:';
// 1：借入だけ。2：家計（budget）を追加。3：習慣づくり（borrows・bonuses・habit・会社の closedAt・家計の quick／zeroDays）を追加。1・2のファイルも読める
export const BACKUP_FORMAT = 3;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// 家計の上限（壊れた・大きすぎるファイルで、アプリが重くならないように）
export const BUDGET_LIMITS = {
  items: 200, // 収入・固定費
  entries: 2000, // 変わる収入の記録
  spends: 20000, // 出費
  periods: 600, // 上書き・履歴の期間（50年分）
  yen: 1000000000, // 1つの金額（10億円）
  total: 10000000000000, // 履歴に残す合計の金額
  nameLen: 30,
  memoLen: 100,
};

// 習慣づくりの上限（設計書 habit-design「5」。壊れた・大きすぎるファイルで、アプリが重くならないように）
export const HABIT_LIMITS = {
  borrows: 5000, // 借り直しの記録
  bonuses: 100, // ボーナスの記録
  quick: 8, // 1タップのボタン
  laterSources: 10, // 後払いの名前
  zeroDays: 2000, // 出費0円の日
  setAside: 40, // ボーナスから先に取り分けるものの行（1回のボーナスあたり）
  allocation: 100, // ボーナスの入れ先の行（1回のボーナスあたり）
  quickLabelLen: 10,
  sourceLen: 30,
  celebrated: 36500,
};

/** 返す順番の設定（'recommended'＝おすすめ・今までどおり） */
export const ORDER_CHOICES = ['recommended', 'avalanche', 'snowball'];

export function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const intOrNull = (v, min = 0) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= min ? n : null;
};
const isoOr = (v, fallback) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : fallback);

export function emptyData() {
  const now = new Date().toISOString();
  return {
    version: 1,
    debts: [],
    records: [],
    plan: { lumpSum: 0, monthlyExtra: 0 },
    budget: emptyBudget(),
    borrows: [],
    bonuses: [],
    habit: emptyHabit(),
    meta: { createdAt: now, updatedAt: now, lastBackupAt: null, lastDriveBackupAt: null, driveConnected: false },
  };
}

/** 家計の初期値（設計書「5. データモデル」） */
export function emptyBudget() {
  return {
    settings: {
      payday: 25, // 0＝月末、1〜31
      shiftEarly: true, // 土日祝なら前の平日へ
      savings: { mode: 'amount', value: 0 }, // 'amount'（円）| 'percent'（収入の◯%）
      since: null, // 家計を最初に使い始めた日（YYYY-MM-DD）
    },
    incomes: [],
    fixed: [],
    entries: [],
    overrides: {},
    spends: [],
    snapshots: {},
    quick: initialQuick(),
    zeroDays: [],
  };
}

/** 1タップのボタンの初期値。金額は空（ユーザーの金額を作らない） */
export function initialQuick() {
  return [
    { id: 'quick-konbini', label: 'コンビニ', amount: null, category: 'food' },
    { id: 'quick-drink', label: '飲み物', amount: null, category: 'food' },
    { id: 'quick-dinner', label: '夕飯', amount: null, category: 'food' },
    { id: 'quick-party', label: '飲み会', amount: null, category: 'social' },
  ];
}

/** 後払いの名前の初期値。支払う日 payDay は、0＝月末（記録のたびに直せる） */
export function initialLaterSources() {
  return [
    { id: 'later-carrier', name: 'キャリア決済', payDay: 0 },
    { id: 'later-postpay', name: '後払いサービス', payDay: 0 },
    { id: 'later-card', name: 'カードの分割・リボ', payDay: 0 },
  ];
}

/** 習慣づくりの設定の初期値（設計書 habit-design「5」） */
export function emptyHabit() {
  return {
    since: null, // 連続の数え始め 'YYYY-MM-DD'
    celebrated: 0, // お祝いした節目の日数
    order: 'recommended', // 返す順番 'recommended' | 'avalanche' | 'snowball'
    laterSources: initialLaterSources(),
  };
}

// ---- 家計の検証（budget） ----

/** 整数だけ通す（数字の文字列も可）。範囲外・小数・数字でないものは null */
function bInt(v, min, max) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}
const yenOf = (v) => bInt(v, 0, BUDGET_LIMITS.yen);
const text = (v, max) => (typeof v === 'string' ? Array.from(v.trim()).slice(0, max).join('') : '');
const bool = (v, fallback) => (typeof v === 'boolean' ? v : fallback);
const plainObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const rowsOf = (v) => (Array.isArray(v) ? v : []);

/** id をそろえる。使えない・重なっている id は新しく振る（__proto__ は使わせない） */
function takeId(raw, seen) {
  const ok = typeof raw === 'string' && ID_RE.test(raw) && raw !== '__proto__' && !seen.has(raw);
  const id = ok ? raw : uid();
  seen.add(id);
  return id;
}

/** 期間のキー（YYYY-MM-DD）の新しい方から limit 件だけ残す */
function keepNewestKeys(obj, limit) {
  const keys = Object.keys(obj).sort();
  if (keys.length <= limit) return obj;
  const out = {};
  for (const k of keys.slice(-limit)) out[k] = obj[k];
  return out;
}

const FIXED_KEYS = new Set(FIXED_CATEGORIES.map((c) => c.key));
const SPEND_KEYS = new Set(SPEND_CATEGORIES.map((c) => c.key));

function sanitizeIncome(r, ids, now) {
  const o = plainObject(r);
  if (!o) return null;
  const name = text(o.name, BUDGET_LIMITS.nameLen);
  const amount = yenOf(o.amount);
  if (!name || amount === null) return null;
  const kind = o.kind === 'months' ? 'months' : 'monthly';
  const months = [...new Set(rowsOf(o.months).map((m) => bInt(m, 1, 12)).filter((m) => m !== null))].sort((a, b) => a - b);
  if (kind === 'months' && months.length === 0) return null; // 支給の月がなければ、使えない
  return {
    id: takeId(o.id, ids),
    name,
    kind,
    amount,
    months,
    day: bInt(o.day, 1, 31) ?? 1,
    enabled: bool(o.enabled, true),
    createdAt: isoOr(o.createdAt, now),
    updatedAt: isoOr(o.updatedAt, now),
  };
}

function sanitizeFixed(r, ids, now) {
  const o = plainObject(r);
  if (!o) return null;
  const name = text(o.name, BUDGET_LIMITS.nameLen);
  const amount = yenOf(o.amount);
  if (!name || amount === null) return null;
  const u = plainObject(o.uses) || {};
  const days = [...new Set(rowsOf(u.days).map((d) => bInt(d, 0, 6)).filter((d) => d !== null))].sort((a, b) => a - b);
  return {
    id: takeId(o.id, ids),
    name,
    category: FIXED_KEYS.has(o.category) ? o.category : 'other',
    kind: o.kind === 'periodic' || o.kind === 'uses' ? o.kind : 'monthly',
    amount,
    every: EVERY_CHOICES.includes(o.every) ? o.every : 12,
    dueMonth: bInt(o.dueMonth, 1, 12) ?? 1,
    dueDay: bInt(o.dueDay, 1, 31) ?? 1,
    mode: o.mode === 'spread' ? 'spread' : 'lump',
    uses: {
      by: u.by === 'count' ? 'count' : 'weekdays',
      days: Array.isArray(u.days) ? days : WEEKDAYS_DEFAULT.slice(),
      skipHolidays: bool(u.skipHolidays, true),
      count: bInt(u.count, 0, 366) ?? 0,
    },
    enabled: bool(o.enabled, true),
    createdAt: isoOr(o.createdAt, now),
    updatedAt: isoOr(o.updatedAt, now),
  };
}

/** 保存データやバックアップの家計を、正しい形にそろえる（壊れた行は捨てる） */
export function sanitizeBudget(raw, now = new Date().toISOString()) {
  const out = emptyBudget();
  const b = plainObject(raw);
  if (!b) return out;
  const L = BUDGET_LIMITS;
  const H = HABIT_LIMITS;

  const s = plainObject(b.settings);
  if (s) {
    out.settings.payday = bInt(s.payday, 0, 31) ?? out.settings.payday;
    out.settings.shiftEarly = bool(s.shiftEarly, out.settings.shiftEarly);
    const sv = plainObject(s.savings);
    if (sv) {
      const mode = sv.mode === 'percent' ? 'percent' : 'amount';
      out.settings.savings = { mode, value: (mode === 'percent' ? bInt(sv.value, 0, 100) : yenOf(sv.value)) ?? 0 };
    }
    out.settings.since = isValidISO(s.since) ? s.since : null;
  }

  const incomeIds = new Set();
  for (const r of rowsOf(b.incomes)) {
    if (out.incomes.length >= L.items) break;
    const it = sanitizeIncome(r, incomeIds, now);
    if (it) out.incomes.push(it);
  }
  const fixedIds = new Set();
  for (const r of rowsOf(b.fixed)) {
    if (out.fixed.length >= L.items) break;
    const it = sanitizeFixed(r, fixedIds, now);
    if (it) out.fixed.push(it);
  }

  // 記録は新しいものが大事なので、多すぎるときは後ろ（新しい方）を残す
  const entryIds = new Set();
  for (const r of rowsOf(b.entries)) {
    const o = plainObject(r);
    if (!o || !isValidISO(o.date)) continue;
    const amount = yenOf(o.amount);
    if (amount === null) continue;
    out.entries.push({ id: takeId(o.id, entryIds), date: o.date, amount, memo: text(o.memo, L.memoLen), createdAt: isoOr(o.createdAt, now) });
  }
  if (out.entries.length > L.entries) out.entries = out.entries.slice(-L.entries);

  const spendIds = new Set();
  for (const r of rowsOf(b.spends)) {
    const o = plainObject(r);
    if (!o || !isValidISO(o.date)) continue;
    const amount = yenOf(o.amount);
    if (amount === null) continue;
    out.spends.push({
      id: takeId(o.id, spendIds),
      date: o.date,
      amount,
      category: SPEND_KEYS.has(o.category) ? o.category : '',
      memo: text(o.memo, L.memoLen),
      createdAt: isoOr(o.createdAt, now),
    });
  }
  if (out.spends.length > L.spends) out.spends = out.spends.slice(-L.spends);

  // 期間ごとの上書き（項目が見つからないものは捨てる）
  const ovs = plainObject(b.overrides) || {};
  const usesIds = new Set(out.fixed.filter((f) => f.kind === 'uses').map((f) => f.id));
  const pick = (src, valid, max) => {
    const res = {};
    for (const [id, v] of Object.entries(plainObject(src) || {})) {
      const n = valid.has(id) ? bInt(v, 0, max) : null;
      if (n !== null) res[id] = n;
    }
    return res;
  };
  for (const [key, ov] of Object.entries(ovs)) {
    const o = plainObject(ov);
    if (!isValidISO(key) || !o) continue;
    const entry = {
      income: pick(o.income, incomeIds, L.yen),
      fixed: pick(o.fixed, fixedIds, L.yen),
      uses: pick(o.uses, usesIds, 366),
    };
    if (Object.keys(entry.income).length + Object.keys(entry.fixed).length + Object.keys(entry.uses).length > 0) out.overrides[key] = entry;
  }
  out.overrides = keepNewestKeys(out.overrides, L.periods);

  // 履歴（確定した期間）
  for (const [key, sn] of Object.entries(plainObject(b.snapshots) || {})) {
    const o = plainObject(sn);
    if (!isValidISO(key) || !o || !isValidISO(o.end) || o.end < key) continue;
    const plus = (v) => bInt(v, 0, L.total);
    const any = (v) => bInt(v, -L.total, L.total);
    const snap = { start: key, end: o.end, income: plus(o.income), fixed: plus(o.fixed), savings: plus(o.savings), extra: plus(o.extra), free: any(o.free), spent: plus(o.spent), leftover: any(o.leftover) };
    if (Object.values(snap).includes(null)) continue;
    out.snapshots[key] = { ...snap, closedAt: isoOr(o.closedAt, now) };
  }
  out.snapshots = keepNewestKeys(out.snapshots, L.periods);

  // 1タップのボタン（配列でなければ初期の4つ。配列なら、空でもそのまま＝ユーザーが全部消した状態）
  if (Array.isArray(b.quick)) {
    out.quick = [];
    const quickIds = new Set();
    for (const r of b.quick) {
      if (out.quick.length >= H.quick) break;
      const o = plainObject(r);
      const label = o ? text(o.label, H.quickLabelLen) : '';
      if (!label) continue;
      const amount = bInt(o.amount, 1, L.yen); // 0円や壊れた値は「金額なし」
      out.quick.push({ id: takeId(o.id, quickIds), label, amount, category: SPEND_KEYS.has(o.category) ? o.category : '' });
    }
  }
  // 出費0円の日（重なりを除き、日付順。多いときは新しい方を残す）
  const zero = [...new Set(rowsOf(b.zeroDays).filter((d) => isValidISO(d)))].sort();
  out.zeroDays = zero.length > H.zeroDays ? zero.slice(-H.zeroDays) : zero;
  return out;
}

// ---- 習慣づくりの検証（borrows・bonuses・habit） ----

/** 借り直しの記録1件。kind が 'loan'（借入。会社 debtId が必須）か 'later'（後払い。名前 source が必須）のどちらかでなければ捨てる */
function sanitizeBorrow(r, ids, debtIds, now) {
  const o = plainObject(r);
  if (!o || !isValidISO(o.date)) return null;
  const amount = bInt(o.amount, 1, BUDGET_LIMITS.yen);
  if (amount === null) return null;
  const base = { id: null, kind: o.kind, debtId: null, source: '', date: o.date, amount, memo: text(o.memo, BUDGET_LIMITS.memoLen), dueDate: null, payWith: 'budget', bonusId: null, createdAt: isoOr(o.createdAt, now), updatedAt: isoOr(o.updatedAt, now) };
  if (o.kind === 'loan') {
    if (typeof o.debtId !== 'string' || !debtIds.has(o.debtId)) return null; // 会社が見つからない記録は捨てる
    return { ...base, id: takeId(o.id, ids), debtId: o.debtId };
  }
  if (o.kind === 'later') {
    const source = text(o.source, HABIT_LIMITS.sourceLen);
    if (!source) return null;
    // 支払う日が壊れていたら「買った月の翌月のその日」。買った日より前なら買った日
    const due = isValidISO(o.dueDate) ? (o.dueDate < o.date ? o.date : o.dueDate) : addMonthsISO(o.date, 1);
    const toBonus = o.payWith === 'bonus' && typeof o.bonusId === 'string' && ID_RE.test(o.bonusId);
    return { ...base, id: takeId(o.id, ids), source, dueDate: due, payWith: toBonus ? 'bonus' : 'budget', bonusId: toBonus ? o.bonusId : null };
  }
  return null;
}

/** ボーナス1件。入れ先（allocation）の会社が見つからない行・取り分け（setAside）の壊れた行は捨てる */
function sanitizeBonus(r, ids, debtIds, recordIds, now) {
  const o = plainObject(r);
  if (!o || !isValidISO(o.date)) return null;
  const amount = bInt(o.amount, 1, BUDGET_LIMITS.yen);
  if (amount === null) return null;
  const setAside = [];
  for (const row of rowsOf(o.setAside)) {
    if (setAside.length >= HABIT_LIMITS.setAside) break;
    const x = plainObject(row);
    const name = x ? text(x.name, HABIT_LIMITS.sourceLen) : '';
    const amt = x ? bInt(x.amount, 1, BUDGET_LIMITS.yen) : null;
    if (!name || amt === null) continue;
    setAside.push({ name, amount: amt, borrowId: typeof x.borrowId === 'string' && ID_RE.test(x.borrowId) ? x.borrowId : null });
  }
  const allocation = [];
  const seenDebt = new Set();
  for (const row of rowsOf(o.allocation)) {
    if (allocation.length >= HABIT_LIMITS.allocation) break;
    const x = plainObject(row);
    const amt = x ? bInt(x.amount, 1, BUDGET_LIMITS.yen) : null;
    if (!x || amt === null || typeof x.debtId !== 'string' || !debtIds.has(x.debtId) || seenDebt.has(x.debtId)) continue;
    seenDebt.add(x.debtId);
    allocation.push({ debtId: x.debtId, amount: amt, recordId: typeof x.recordId === 'string' && recordIds.has(x.recordId) ? x.recordId : null });
  }
  return { id: takeId(o.id, ids), date: o.date, amount, memo: text(o.memo, BUDGET_LIMITS.memoLen), setAside, allocation, createdAt: isoOr(o.createdAt, now), doneAt: isoOr(o.doneAt, null) };
}

/** 習慣づくりの設定（since・celebrated・order・laterSources）。配列でない laterSources は初期の3つ、配列なら（空でも）そのまま */
export function sanitizeHabit(raw) {
  const out = emptyHabit();
  const h = plainObject(raw);
  if (!h) return out;
  out.since = isValidISO(h.since) ? h.since : null;
  out.celebrated = bInt(h.celebrated, 0, HABIT_LIMITS.celebrated) ?? 0;
  out.order = ORDER_CHOICES.includes(h.order) ? h.order : 'recommended';
  if (Array.isArray(h.laterSources)) {
    out.laterSources = [];
    const seen = new Set();
    for (const r of h.laterSources) {
      if (out.laterSources.length >= HABIT_LIMITS.laterSources) break;
      const o = plainObject(r);
      const name = o ? text(o.name, HABIT_LIMITS.sourceLen) : '';
      if (!name) continue;
      out.laterSources.push({ id: takeId(o.id, seen), name, payDay: bInt(o.payDay, 0, 31) ?? 0 });
    }
  }
  return out;
}

/** 保存データやバックアップを、正しい形にそろえる（壊れた行は捨てる） */
export function sanitizeData(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('データの形式が正しくありません');
  const out = emptyData();
  const now = out.meta.createdAt;
  const ids = new Set();

  for (const d of Array.isArray(raw.debts) ? raw.debts : []) {
    if (!d || typeof d !== 'object') continue;
    const name = typeof d.name === 'string' ? d.name.trim().slice(0, 30) : '';
    const balance = intOrNull(d.balance);
    const payment = intOrNull(d.payment, 1);
    const rate = Number(d.rate);
    if (!name || balance === null || payment === null || !(rate >= 0 && rate <= 100)) continue;
    const id = typeof d.id === 'string' && ID_RE.test(d.id) && !ids.has(d.id) ? d.id : uid();
    ids.add(id);
    out.debts.push({
      id,
      name,
      balance,
      rate: Math.round(rate * 1000) / 1000,
      payment,
      startBalance: Math.max(intOrNull(d.startBalance) ?? balance, balance),
      closedAt: balance === 0 && isValidISO(d.closedAt) ? d.closedAt : null, // 解約した日。残高があるときは入れられない
      createdAt: isoOr(d.createdAt, now),
      updatedAt: isoOr(d.updatedAt, now),
    });
  }

  const recIds = new Set();
  for (const r of Array.isArray(raw.records) ? raw.records : []) {
    if (!r || typeof r !== 'object' || !ids.has(r.debtId)) continue;
    const amount = intOrNull(r.amount);
    const interest = intOrNull(r.interest);
    const balanceAfter = intOrNull(r.balanceAfter);
    if (amount === null || interest === null || interest > amount || balanceAfter === null) continue;
    if (typeof r.date !== 'string' || !DATE_RE.test(r.date)) continue;
    const id = typeof r.id === 'string' && ID_RE.test(r.id) && !recIds.has(r.id) ? r.id : uid();
    recIds.add(id);
    out.records.push({
      id,
      debtId: r.debtId,
      date: r.date,
      type: r.type === 'extra' ? 'extra' : 'regular',
      amount,
      interest,
      principal: amount - interest,
      balanceAfter,
      createdAt: isoOr(r.createdAt, now),
    });
  }

  if (raw.plan && typeof raw.plan === 'object') {
    out.plan.lumpSum = intOrNull(raw.plan.lumpSum) ?? 0;
    out.plan.monthlyExtra = intOrNull(raw.plan.monthlyExtra) ?? 0;
  }
  out.budget = sanitizeBudget(raw.budget, now); // 古い保存データ・format 1 のバックアップには無い → 初期値

  // 習慣づくり（format 3 から。古いデータには無い → 空・初期値）。会社・記録・借り直し・ボーナスの結びつきも整える
  const H = HABIT_LIMITS;
  const borrowIds = new Set();
  for (const r of rowsOf(raw.borrows)) {
    const b = sanitizeBorrow(r, borrowIds, ids, now);
    if (b) out.borrows.push(b);
  }
  if (out.borrows.length > H.borrows) out.borrows = out.borrows.slice(-H.borrows); // 記録は新しい方（後ろ）を残す
  const bonusIds = new Set();
  const recordIds = new Set(out.records.map((x) => x.id));
  for (const r of rowsOf(raw.bonuses)) {
    if (out.bonuses.length >= H.bonuses) break;
    const b = sanitizeBonus(r, bonusIds, ids, recordIds, now);
    if (b) out.bonuses.push(b);
  }
  const laterIds = new Set(out.borrows.filter((b) => b.kind === 'later').map((b) => b.id));
  for (const b of out.borrows) {
    // ボーナスから払うことにした後払いは、そのボーナスが見つかるときだけ
    if (b.payWith === 'bonus' && !bonusIds.has(b.bonusId)) Object.assign(b, { payWith: 'budget', bonusId: null });
  }
  for (const bonus of out.bonuses) {
    for (const row of bonus.setAside) if (row.borrowId !== null && !laterIds.has(row.borrowId)) row.borrowId = null;
  }
  out.habit = sanitizeHabit(raw.habit);
  if (raw.meta && typeof raw.meta === 'object') {
    out.meta.createdAt = isoOr(raw.meta.createdAt, now);
    out.meta.updatedAt = isoOr(raw.meta.updatedAt, now);
    out.meta.lastBackupAt = isoOr(raw.meta.lastBackupAt, null);
    // Google Drive への自動バックアップ（docs/drive-backup-design.md）：最後に Drive へ保存した日時と、つないでいるか
    out.meta.lastDriveBackupAt = isoOr(raw.meta.lastDriveBackupAt, null);
    out.meta.driveConnected = raw.meta.driveConnected === true;
  }
  return out;
}

export function loadData() {
  const text = localStorage.getItem(DATA_KEY);
  if (!text) return emptyData();
  try {
    return sanitizeData(JSON.parse(text));
  } catch {
    // 壊れていたら、念のため別の名前で残してから空で始める
    localStorage.setItem(`${DATA_KEY}:broken:${Date.now()}`, text);
    return emptyData();
  }
}

export function saveData(data) {
  localStorage.setItem(DATA_KEY, JSON.stringify(data));
}

let persistAsked = false;
/** ブラウザが容量不足のときに勝手に消さないよう頼む */
export async function requestPersist() {
  if (persistAsked || !navigator.storage?.persist) return;
  persistAsked = true;
  try {
    if (!(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    /* 対応していなければ何もしない */
  }
}

// ---- バックアップ ----

export function makeBackup(data) {
  const payload = {
    app: 'kanzai-navi',
    format: BACKUP_FORMAT,
    exportedAt: new Date().toISOString(),
    data: { debts: data.debts, records: data.records, plan: data.plan, budget: data.budget, borrows: data.borrows, bonuses: data.bonuses, habit: data.habit },
  };
  return JSON.stringify(payload, null, 2);
}

export function readBackup(text) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch {
    throw new Error('ファイルを読み取れませんでした。書き出したバックアップのファイルを選んでください。');
  }
  if (!obj || obj.app !== 'kanzai-navi' || !obj.data) {
    throw new Error('Finance のバックアップファイルではありません。');
  }
  if (Number(obj.format) > BACKUP_FORMAT) {
    throw new Error('新しいバージョンで作られたファイルです。アプリを更新してから読み込んでください。');
  }
  // format：書き出したファイルの形式（数字がないファイルは 1 とみなす）。1 のファイルには家計が、1・2 のファイルには借り直し・ボーナスが入っていない
  return { data: sanitizeData(obj.data), exportedAt: isoOr(obj.exportedAt, null), format: Number(obj.format) || 1 };
}

// ---- ロックの設定（バックアップには含めない） ----

export function loadLock() {
  try {
    const v = JSON.parse(localStorage.getItem(LOCK_KEY) || 'null');
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

export function saveLock(value) {
  localStorage.setItem(LOCK_KEY, JSON.stringify(value));
}

export function clearLock() {
  localStorage.removeItem(LOCK_KEY);
}

// ---- 小さな設定 ----

export const getFlag = (name) => localStorage.getItem(PREFIX + name) === '1';
export const setFlag = (name) => localStorage.setItem(PREFIX + name, '1');

/** 文字の設定（最後に開いていたタブなど）。読めない・保存できないときは何もしない */
export function getPref(name) {
  try {
    return localStorage.getItem(PREFIX + name);
  } catch {
    return null;
  }
}
export function setPref(name, value) {
  try {
    localStorage.setItem(PREFIX + name, String(value));
  } catch {
    /* 保存できなくても、アプリは動く */
  }
}

export function removePref(name) {
  try {
    localStorage.removeItem(PREFIX + name);
  } catch {
    /* 消せなくても、アプリは動く */
  }
}

/** 下のタブ（家計の4つ）と、プランの中の小タブ（2.0.0〜） */
export const BUDGET_TABS = ['month', 'items', 'history', 'whatif'];
export const VAULT_TABS = ['home', 'plan', 'forecast', 'records'];

/**
 * 最後に開いていたタブの保存を、2.0.0 の形に読み替える（設計書 finance-design.md の「8」）。何度呼んでもよい。
 * - `tab`：家計のタブ（month・items・history・whatif）だけ
 * - `vault-tab`：プランの小タブ（home・plan・forecast・records）
 * - 古い `tab` が 'budget' なら、`budget-tab` の値を `tab` に。古い `tab` が home などなら、`vault-tab` に移して `tab` は 'month'
 * - `budget-tab` は使わなくなるので消す
 * @returns {{ tab: string, vaultTab: string }}
 */
export function migrateTabPrefs() {
  const old = getPref('tab');
  const oldBudget = getPref('budget-tab');
  if (old === 'budget') setPref('tab', BUDGET_TABS.includes(oldBudget) ? oldBudget : 'month');
  else if (VAULT_TABS.includes(old)) {
    if (!VAULT_TABS.includes(getPref('vault-tab'))) setPref('vault-tab', old);
    setPref('tab', 'month');
  }
  if (oldBudget !== null) removePref('budget-tab');
  const tab = getPref('tab');
  const vaultTab = getPref('vault-tab');
  return { tab: BUDGET_TABS.includes(tab) ? tab : 'month', vaultTab: VAULT_TABS.includes(vaultTab) ? vaultTab : 'home' };
}

/** このアプリが保存したものを、すべて消す */
export function removeAllStorage() {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(PREFIX)) localStorage.removeItem(key);
  }
}

// ---- 削除の連動（data を直接書き換える。呼ぶ側が persist する） ----

/**
 * 会社を消す：その会社の返済の記録・借入（loan）の記録・ボーナスの入れ先の行も消す。
 * ボーナスの入れ先が全部なくなっても、ボーナスの記録そのものは残す。
 * @returns {{records: number, borrows: number, allocations: number}} 一緒に消えた件数（確認ダイアログ用には先に countDebtLinks を呼ぶ）
 */
export function cascadeDeleteDebt(data, debtId) {
  const counts = countDebtLinks(data, debtId);
  data.debts = data.debts.filter((d) => d.id !== debtId);
  data.records = data.records.filter((r) => r.debtId !== debtId);
  data.borrows = (data.borrows || []).filter((b) => !(b.kind === 'loan' && b.debtId === debtId));
  for (const bonus of data.bonuses || []) bonus.allocation = bonus.allocation.filter((a) => a.debtId !== debtId);
  return counts;
}

/** 会社を消したときに一緒に消えるものの件数（消す前に、確認ダイアログに出す） */
export function countDebtLinks(data, debtId) {
  return {
    records: data.records.filter((r) => r.debtId === debtId).length,
    borrows: (data.borrows || []).filter((b) => b.kind === 'loan' && b.debtId === debtId).length,
    allocations: (data.bonuses || []).reduce((n, bonus) => n + bonus.allocation.filter((a) => a.debtId === debtId).length, 0),
  };
}

/**
 * 借り直しの記録を消す：ボーナスの取り分け（setAside）の borrowId を null にする（行そのものは残す）。
 * 借入（loan）の記録を消したときに残高を戻すのは、呼ぶ側（habit.js の revertedDebt）。
 * @returns {boolean} 記録があって消した
 */
export function cascadeDeleteBorrow(data, borrowId) {
  const before = (data.borrows || []).length;
  data.borrows = (data.borrows || []).filter((b) => b.id !== borrowId);
  for (const bonus of data.bonuses || []) for (const row of bonus.setAside) if (row.borrowId === borrowId) row.borrowId = null;
  return data.borrows.length < before;
}

/** ボーナスの記録を消す：そのボーナスから払うことにしていた後払いは、家計の固定費に戻す */
export function cascadeDeleteBonus(data, bonusId) {
  const before = (data.bonuses || []).length;
  data.bonuses = (data.bonuses || []).filter((b) => b.id !== bonusId);
  for (const b of data.borrows || []) if (b.bonusId === bonusId) Object.assign(b, { payWith: 'budget', bonusId: null });
  return data.bonuses.length < before;
}

/** 返済の記録を消す：ボーナスの入れ先の recordId（「返した」で作った記録）を null に戻す＝まだ返していない扱い */
export function cascadeDeleteRecord(data, recordId) {
  data.records = data.records.filter((r) => r.id !== recordId);
  for (const bonus of data.bonuses || []) for (const a of bonus.allocation) if (a.recordId === recordId) a.recordId = null;
}
