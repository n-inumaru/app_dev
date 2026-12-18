// Finance：画面の組み立てと操作

import { simulate, buildPlan, pickResult, monthlyInterest, isStuck, STRATEGY_LABEL, MAX_MONTHS } from './calc.js';
import {
  esc,
  num,
  yen,
  rateText,
  duration,
  monthLabel,
  parseYen,
  parseRate,
  yenInputValue,
  todayISO,
  yearMonthText,
  dayText,
  dateText,
  fileDate,
} from './format.js';
import {
  loadData,
  saveData,
  emptyData,
  makeBackup,
  readBackup,
  requestPersist,
  removeAllStorage,
  uid,
  getFlag,
  setFlag,
  setPref,
  getPref,
  migrateTabPrefs,
  BUDGET_TABS,
  VAULT_TABS,
  cascadeDeleteDebt,
  cascadeDeleteRecord,
  countDebtLinks,
} from './storage.js';
import * as lock from './lock.js';
import { drawBalanceChart } from './chart.js';
import { icon } from './icons.js';
import { createBudgetView } from './budget-view.js';
import { createHabitView } from './habit-view.js';
import { createBonusView } from './bonus-view.js';
import { extraGuide, isBudgetEmpty } from './budget.js';
import { parseISO } from './dates.js';
import * as notify from './notify.js';
import * as drive from './drive-backup.js';
import {
  setupDialogs,
  openSheet,
  closeSheet,
  closeAllDialogs,
  confirmDialog,
  alertDialog,
  askPin,
  createPinPad,
  toast,
  sheetHead,
  yenField,
  setError,
} from './ui.js';

const APP_VERSION = '2.1.0';
const APP_NAME = 'Finance';
// 下のタブ：家計の4つ（ロックなし）と「プラン」（内部名 vault。借金の画面をまとめて、ここに入るときだけロック）
const TITLES = { month: '今月', items: '収支', history: '履歴', whatif: 'もしも', vault: 'プラン' };
// プランの中の小タブ
const VAULT_LABELS = { home: 'ホーム', plan: '提案', forecast: '予測', records: '記録' };
const isBudgetTab = (tab) => BUDGET_TABS.includes(tab);

let data = loadData();
const startTabs = migrateTabPrefs(); // 1.x の保存（tab・budget-tab）を 2.0.0 の形に読み替える
const ui = {
  tab: startTabs.tab, // 起動はいつも家計側（最後に開いていた家計のタブ）。プランは起動時に開かない
  lastBudgetTab: startTabs.tab, // 最後に開いていた家計のタブ（data-goto="budget" の行き先）
  vtab: startTabs.vaultTab, // プランの最後の小タブ（解除したら、ここを開く）
  scenario: null,
  scheduleLimit: 12,
  recordFilter: 'all',
  installPrompt: null,
};

/**
 * プランが開いているか（解除済みか）。メモリにだけ持つ（localStorage・sessionStorage に書かない）。
 * だから、アプリの終了・Android が裏で終了させたとき・更新で読み直したときは、ロックに戻る（設計書 finance-design.md「3」の1）
 */
let vaultOpen = false;
/** プランを開ける状態か：解除済み、またはロックを設定していない */
const vaultUnlocked = () => vaultOpen || !lock.isEnabled();

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
const sumValues = (o) => Object.values(o).reduce((s, v) => s + v, 0);
const activeDebts = () => data.debts.filter((d) => d.balance > 0);
const debtById = (id) => data.debts.find((d) => d.id === id);
const debtName = (id) => debtById(id)?.name ?? '（削除した会社）';
const nowISO = () => new Date().toISOString();
const plan = () => buildPlan(data.debts, data.plan);
// 返す順番の設定（設計書「2」の決定3）：提案・予測・一括返済の記録・今月分のまとめ・ボーナスの提案が、みな同じ順番に従う
const pickedOf = (p) => pickResult(p, data.habit.order);
const recWord = () => (data.habit.order === 'avalanche' || data.habit.order === 'snowball' ? '設定した順番' : 'おすすめ');

function persist({ touch = true } = {}) {
  if (touch) data.meta.updatedAt = nowISO();
  try {
    saveData(data);
  } catch (e) {
    console.error(e);
    toast('保存できませんでした。スマホの空き容量を確認してください');
    return false;
  }
  requestPersist();
  // 夜の通知のための「今日の記録の状況」（件数・0円の日・連続日数だけ）。出費・0円の日・借り直しの保存は、みなここを通る（設計書「3.7」）
  notify.writeFlags(data);
  return true;
}

// 家計の4つのタブ（今月・収支・履歴・もしも）。画面は js/budget-view.js
const budgetView = createBudgetView({ getData: () => data, persist, rerender: () => render(), goTab: (tab) => switchTab(tab) });

// 借り直しの記録・借り直しなし ○日連続・後払いの名前の設定。画面は js/habit-view.js（data-action は h- で始まる）
const habitView = createHabitView({ getData: () => data, persist, rerender: () => render(), reopenSettings: () => openSettings() });

// ボーナスの使い道・返す順番の設定・解約の手続き。画面は js/bonus-view.js（data-action は h- で始まる）
const bonusView = createBonusView({ getData: () => data, persist, rerender: () => render(), reopenSettings: () => openSettings(), addRecord, celebrate });

// =====================================================================
// 画面の描き分け
// =====================================================================

/**
 * 連続日数の数え始めの日（habit.since）：会社か家計のデータがある状態で、この機能が入ってから初めて画面を開いた日を入れる（設計書「3.3」）。
 * 設定で変えられる。起動のたびには入れない（「すべてのデータを消す」のあとに、保存データが勝手にできてしまうため）。
 * 昨日の出費は？のカードは、この日より後の日だけ出す（数え始める前の日は聞かない）
 */
function ensureHabitSince() {
  if (data.habit.since) return;
  // 何も入っていない（「すべてのデータを消す」のあとなど）ときは入れない。保存データが勝手にできてしまうため
  if (!data.debts.length && isBudgetEmpty(data.budget)) return;
  data.habit.since = todayISO();
  persist({ touch: false });
}

/**
 * ホーム画面のアイコンの長押しメニュー「出費を記録」（./?open=spend）から開いたとき：家計の「今月」を開く（家計にロックはないので、すぐ）。
 * URL の ?open=spend は、起動時に覚えて消す（読み込み直しのたびに開かないように）
 */
// Drive の認可から戻ってきたとき：URL の # からトークンを読んで、すぐ URL から消す（下の ?open= の処理より先に。設計書 drive-backup-design.md「2」）
const driveReturn = drive.takeAuthResponse();

let launchTarget = new URLSearchParams(location.search).get('open');
if (launchTarget) history.replaceState(null, '', location.pathname + location.hash);
// 「出費を記録」（通知・長押しメニュー）から開いたときは、その起動では Drive の自動の保存で Google へ移らない（戻り先に ?open=spend が残らず、出費の記録を開く意図が消えるため）
const launchedForSpend = launchTarget === 'spend';

function applyLaunchTarget() {
  if (launchTarget !== 'spend') return;
  launchTarget = null;
  ui.tab = 'month';
  ui.lastBudgetTab = 'month';
  setPref('tab', 'month');
  budgetView.showMonth();
}

function render() {
  applyLaunchTarget();
  const inVault = ui.tab === 'vault';
  $('#page-title').textContent = TITLES[ui.tab];
  for (const b of $$('.tabbar [data-tab]')) {
    if (b.dataset.tab === ui.tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  // 「ロックする」は、プランを開いていて、ロックを設定しているときだけ
  $('#vault-lock-btn').hidden = !(inVault && vaultOpen && lock.isEnabled());
  if (inVault && !vaultUnlocked()) {
    showVaultLock();
    return;
  }
  closeVaultLock(); // ロックの欄から離れたら、認証の待ちと数字キーのキーボード受付を止める
  const view = $('#view');
  ensureHabitSince(); // 数え始めの日を入れる（まだなら）
  if (!inVault) {
    budgetView.closePeriods(); // 終わった期間の結果を確定する
    budgetView.setSub(ui.tab);
    view.innerHTML = driveRestoreCard() + driveSaveCard() + budgetView.html();
    budgetView.afterRender();
    return;
  }
  const tabs = `
    <div class="segmented subtabs" role="group" aria-label="プランの画面">
      ${VAULT_TABS.map((k) => `<button type="button" data-vtab="${k}" aria-pressed="${ui.vtab === k}">${VAULT_LABELS[k]}</button>`).join('')}
    </div>`;
  if (ui.vtab === 'home') view.innerHTML = tabs + viewHome();
  else if (ui.vtab === 'plan') {
    view.innerHTML = tabs + viewPlan();
    renderPlanResult();
  } else if (ui.vtab === 'forecast') {
    view.innerHTML = tabs + viewForecast();
    drawForecastChart();
  } else view.innerHTML = tabs + viewRecords();
  if (ui.vtab === 'home') habitView.tick(); // 連続日数の節目のお祝い（1回だけ。プランのホームを開いたときだけ）
}

/** 下のタブを切り替える（month・items・history・whatif・vault） */
function switchTab(tab) {
  if (!TITLES[tab]) return;
  // ロックの欄を出しているときに、もう一度「プラン」を押したら、指紋・顔認証をもう一度呼ぶ
  if (tab === 'vault' && ui.tab === 'vault' && !vaultUnlocked()) {
    if (lock.info().passkey && !lock.waitRemaining()) tryPasskey();
    return;
  }
  ui.tab = tab;
  if (isBudgetTab(tab)) {
    ui.lastBudgetTab = tab;
    setPref('tab', tab); // 覚えるのは家計のタブだけ（起動はいつも家計側）
  }
  render();
  window.scrollTo(0, 0);
}

/** プランの中の小タブを切り替える（home・plan・forecast・records）。家計側から呼ばれたら、プランへ移る（ロック中ならロックの欄。解除したらこの小タブ） */
function switchVaultTab(vtab) {
  if (!VAULT_TABS.includes(vtab)) return;
  ui.vtab = vtab;
  setPref('vault-tab', vtab);
  if (vtab === 'forecast') {
    ui.scenario = null;
    ui.scheduleLimit = 12;
  }
  if (ui.tab !== 'vault') {
    switchTab('vault');
    return;
  }
  render();
  window.scrollTo(0, 0);
}

/** data-goto の行き先：家計のタブ・プランの小タブ・'budget'（最後に開いていた家計のタブ） */
function goTo(target) {
  if (target === 'budget') switchTab(ui.lastBudgetTab);
  else if (VAULT_TABS.includes(target)) switchVaultTab(target);
  else switchTab(target);
}

// ---------------------------------------------------------------------
// ホーム
// ---------------------------------------------------------------------

function needsBackupReminder() {
  if (!data.debts.length) return false;
  if (data.meta.driveConnected) return false; // Drive につないでいるときは、Drive の案内（needsDriveSave）だけを出す
  const now = Date.now();
  const DAY = 86400000;
  const last = data.meta.lastBackupAt ? Date.parse(data.meta.lastBackupAt) : null;
  if (last === null) {
    const first = Math.min(...data.debts.map((d) => Date.parse(d.createdAt) || now));
    return now - first > 7 * DAY;
  }
  const updated = Date.parse(data.meta.updatedAt) || 0;
  return updated > last && now - last > 30 * DAY;
}

function homeBanners() {
  let html = '';
  const standalone = matchMedia('(display-mode: standalone)').matches;
  if (ui.installPrompt && !standalone && !getFlag('install-dismissed')) {
    html += `
    <section class="banner">
      ${icon('phone')}
      <div class="banner-body">
        <strong>ホーム画面に追加できます</strong>
        <span>アプリのように、すぐ開けるようになります。</span>
        <div class="banner-actions">
          <button type="button" class="btn btn-sm btn-primary" data-action="install">追加する</button>
          <button type="button" class="btn btn-sm btn-ghost" data-action="dismiss-install">閉じる</button>
        </div>
      </div>
    </section>`;
  }
  if (needsDriveSave()) {
    const lastDrive = data.meta.lastDriveBackupAt;
    html += `
    <section class="banner" id="drive-save-banner">
      ${icon('upload')}
      <div class="banner-body">
        <strong>今日の分を Drive に保存しましょう</strong>
        <span>${driveSaveText(lastDrive)}</span>
        <div class="banner-actions">
          <button type="button" class="btn btn-sm btn-primary" data-action="drive-save">${icon('upload')}Drive に保存</button>
        </div>
      </div>
    </section>`;
  }
  if (needsBackupReminder()) {
    html += `
    <section class="banner">
      ${icon('download')}
      <div class="banner-body">
        <strong>${data.meta.lastBackupAt ? 'バックアップから30日以上たちました' : 'バックアップをとっておきましょう'}</strong>
        <span>スマホの故障や機種変更に備えて、データをファイルに書き出せます。</span>
        <div class="banner-actions">
          <button type="button" class="btn btn-sm btn-primary" data-action="export">${icon('download')}書き出す</button>
        </div>
      </div>
    </section>`;
  }
  return html;
}

function viewHome() {
  const banners = homeBanners();
  const streak = data.debts.length ? habitView.streakHtml() : ''; // 借り直しなし ○日連続（一番上）
  if (!data.debts.length) {
    return `${banners}
    <section class="card empty">
      <div class="empty-icon">${icon('list')}</div>
      <h2>まずは会社を登録しましょう</h2>
      <p>借りている会社ごとに、残高・年利・毎月の返済額を入れると、完済の時期と、余剰金の効率のよい返し方がわかります。</p>
      <button type="button" class="btn btn-primary btn-block" data-action="add-debt">${icon('plus')}会社を追加</button>
      <p class="hint">データはこのスマホの中に保存されます。外部に送るのは、設定で Google Drive への自動保存をオンにしたときだけです。</p>
    </section>`;
  }

  const active = activeDebts();
  const done = data.debts.filter((d) => !(d.balance > 0));
  const p = plan();
  const base = p.base;
  const rec = pickedOf(p);

  let summary;
  if (!active.length) {
    summary = `
    <section class="card summary">
      <div class="hero-label">借金の残高（合計）</div>
      <div class="hero-value">0<span class="unit">円</span></div>
      <p class="summary-foot good-text">${icon('check')} すべての会社を完済しました。おつかれさまでした！</p>
    </section>`;
  } else {
    const totalBalance = sum(active, (d) => d.balance);
    const totalPay = sum(active, (d) => d.payment);
    const totalInt = sum(active, (d) => monthlyInterest(d.balance, d.rate));
    let foot = base.finished
      ? `<p class="summary-foot">このままだと <strong>${duration(base.months)}</strong> で全社完済（${monthLabel(base.months)}ごろ）。利息はあと <strong>${yen(base.totalInterest)}</strong> です。</p>`
      : `<p class="warn">${icon('alert')}<span>このままでは完済できない会社があります。毎月の返済額を見直すか、提案を見てください。</span></p>`;
    if (!p.planSameAsBase && rec.finished) {
      foot += `<p class="summary-foot">提案どおりに返すと <strong>${duration(rec.months)}</strong>（${monthLabel(rec.months)}ごろ）、利息は <strong>${yen(rec.totalInterest)}</strong> です。 <button type="button" class="link-btn" data-goto="plan">提案を見る</button></p>`;
    }
    summary = `
    <section class="card summary">
      <div class="hero-label">借金の残高（合計）</div>
      <div class="hero-value">${num(totalBalance)}<span class="unit">円</span></div>
      <div class="stats">
        <div class="stat"><div class="stat-label">毎月の返済</div><div class="stat-value">${yen(totalPay)}</div></div>
        <div class="stat"><div class="stat-label">毎月の利息（目安）</div><div class="stat-value">${yen(totalInt)}</div></div>
      </div>
      ${foot}
    </section>`;
  }

  const cards = [...active.map((d) => debtCard(d, base)), ...done.map(doneCard)].join('');
  return `${streak}${bonusView.planCardHtml()}${bonusView.closeCardHtml()}${banners}${summary}
    <h2 class="section-title">会社ごと<span class="count">${data.debts.length}社</span></h2>
    ${cards}
    <button type="button" class="btn btn-primary btn-block" data-action="add-debt">${icon('plus')}会社を追加</button>`;
}

function debtCard(d, base) {
  const per = base.perDebt[d.id];
  const interest = monthlyInterest(d.balance, d.rate);
  const progress = d.startBalance > 0 ? Math.min(100, Math.max(0, (1 - d.balance / d.startBalance) * 100)) : 0;
  let foot;
  if (isStuck(d)) {
    foot = `<p class="warn">${icon('alert')}<span>毎月の返済額が利息（${yen(interest)}）以下なので、このままでは残高が減りません。</span></p>`;
  } else if (per && per.payoffMonth !== null) {
    foot = `<p class="debt-foot">このままだと ${duration(per.payoffMonth)}で完済（${monthLabel(per.payoffMonth)}ごろ）・利息はあと ${yen(per.interest)}</p>`;
  } else {
    foot = `<p class="warn">${icon('alert')}<span>このままだと完済まで50年以上かかります。</span></p>`;
  }
  return `
  <article class="card debt">
    <div class="debt-head">
      <h3 class="debt-name">${esc(d.name)}</h3>
      <span class="pill">年${rateText(d.rate)}%</span>
    </div>
    <div class="debt-balance">${num(d.balance)}<span class="unit">円</span></div>
    <div class="meter" role="img" aria-label="登録したときから${Math.floor(progress)}%返済"><span style="width:${progress.toFixed(1)}%"></span></div>
    <dl class="facts">
      <div><dt>毎月の返済</dt><dd>${yen(d.payment)}</dd></div>
      <div><dt>月の利息（目安）</dt><dd>${yen(interest)}</dd></div>
      <div><dt>登録時から</dt><dd>${Math.floor(progress)}%返済</dd></div>
    </dl>
    ${foot}
    <div class="debt-actions">
      <button type="button" class="btn btn-sm" data-action="add-record" data-id="${esc(d.id)}">${icon('check')}返済を記録</button>
      <button type="button" class="btn btn-sm btn-ghost" data-action="edit-debt" data-id="${esc(d.id)}">${icon('edit')}編集</button>
    </div>
  </article>`;
}

function doneCard(d) {
  const closed = Boolean(d.closedAt);
  return `
  <article class="card debt is-done">
    <div class="debt-head">
      <h3 class="debt-name">${esc(d.name)}</h3>
      <span class="hb-tags"><span class="tag good">${icon('check')}完済</span>${closed ? `<span class="tag good">${icon('check')}解約済み</span>` : ''}</span>
    </div>
    <p class="debt-foot">毎月 ${yen(d.payment)} を返していた会社です。${closed ? `${dateText(d.closedAt)}に解約しました。` : ''}</p>
    <div class="debt-actions">
      <button type="button" class="btn btn-sm" data-action="${closed ? 'h-close-undo' : 'h-close-open'}" data-id="${esc(d.id)}">${icon('check')}${closed ? '解約を取り消す' : '解約した'}</button>
      <button type="button" class="btn btn-sm btn-ghost" data-action="edit-debt" data-id="${esc(d.id)}">${icon('edit')}編集・削除</button>
    </div>
  </article>`;
}

// ---------------------------------------------------------------------
// 提案
// ---------------------------------------------------------------------

function emptyActive(text) {
  return `
  <section class="card empty">
    <div class="empty-icon">${icon('bulb')}</div>
    <h2>返済中の会社がありません</h2>
    <p>${text}</p>
    <button type="button" class="btn btn-primary btn-block" data-goto="home">ホームへ</button>
  </section>`;
}

function viewPlan() {
  const bonus = bonusView.entryHtml(); // ボーナスの使い道の入口（返済中の会社がないときは押せない）
  if (!activeDebts().length) return bonus + emptyActive('ホームで会社を登録すると、ここで余剰金の効率のよい返し方を提案します。');
  const s = data.plan;
  return `${bonus}
  <section class="card">
    <h2 class="card-title">余剰金を入れる</h2>
    <p class="card-sub">返済とは別に使えるお金を入れると、どの会社に返すと得かを計算します。</p>
    ${yenField('plan-lump', '今ある余剰金（一括で返す額）', s.lumpSum ? num(s.lumpSum) : '', 'placeholder="0"')}
    ${yenField('plan-extra', '毎月の余剰金（毎月上乗せできる額）', s.monthlyExtra ? num(s.monthlyExtra) : '', 'placeholder="0"')}
    <p class="note">${icon('info')}<span id="plan-total"></span></p>
    <div id="plan-guide" aria-live="polite"></div>
  </section>
  <div id="plan-result"></div>`;
}

function renderPlanResult() {
  const box = $('#plan-result');
  if (!box) return;
  const p = plan();
  $('#plan-total').innerHTML = `毎月の返済の総額 <strong>${yen(p.monthlyTotal)}</strong> を変えずに続け、完済した会社に払っていた額は次の会社に回す前提で計算します。`;
  $('#plan-guide').innerHTML = planGuideHtml();
  box.innerHTML = planResultHtml(p);
}

const mdText = (iso) => {
  const p = parseISO(iso);
  return `${p.m}月${p.d}日`;
};

/**
 * 家計の「自由に使える額（返済への上乗せの前。今の期間）」を目安として出し、毎月の余剰金がそれを超えたら注意する（設計書 7）。
 * 計算は budget.js の extraGuide。家計に何も入れていないときは出さない。責める言葉は使わない。
 */
function planGuideHtml() {
  const g = extraGuide(data, todayISO());
  if (!g) return '';
  const range = `${mdText(g.period.start)}〜${mdText(g.period.end)}`;
  const link = '<button type="button" class="link-btn" data-goto="budget">家計を見る</button>';
  // 数字と「円」の間で折り返さない
  const money = (v) => `<span class="nobr">${v < 0 ? '−' : ''}${yen(Math.abs(v))}</span>`;
  if (g.over) {
    const text = g.negative
      ? `家計では、返済への上乗せの前でも、今の期間（${range}）の自由に使える額が <strong>${money(g.free)}</strong> です。毎月の余剰金 ${money(g.extra)} を続けられるか、家計の収支と合わせて確かめてみてください。`
      : `毎月の余剰金 ${money(g.extra)} は、家計の目安（<strong>${money(g.free)}</strong>）を ${money(g.overBy)} 超えています。無理なく続けられるか、家計の収支と合わせて確かめてみてください。`;
    return `<p class="warn" id="plan-guide-text">${icon('alert')}<span>${text} ${link}</span></p>`;
  }
  const text = g.negative
    ? `家計の自由に使える額は、返済への上乗せの前で <strong>${money(g.free)}</strong>（今の期間 ${range}）です。上乗せを考える前に、家計の収支を見直せるか確かめてみましょう。`
    : `家計の目安：今の期間（${range}）の自由に使える額は、返済への上乗せの前で <strong>${money(g.free)}</strong> です。毎月の余剰金は、この範囲に収めると無理がありません（ボーナスや年払いの月は、期間ごとに変わります）。`;
  return `<p class="note" id="plan-guide-text">${icon('wallet')}<span>${text} ${link}</span></p>`;
}

function planResultHtml(p) {
  const r = pickedOf(p);
  const rec = r.strategy;
  const chosen = data.habit.order === 'avalanche' || data.habit.order === 'snowball';
  if (p.planSameAsBase) {
    return `
    <section class="card reco">
      <h2 class="card-title">余剰金を入れてみましょう</h2>
      <p class="card-sub">余剰金を入れると、どの会社に返すと利息が一番少なくなるかを計算します。</p>
      ${statsHtml(r, p.base, false)}
    </section>
    ${explainHtml()}`;
  }
  return `
    <section class="card reco">
      <span class="reco-badge">${recWord()}</span>
      <h2 class="card-title">${STRATEGY_LABEL[rec]}に返す</h2>
      <p class="card-sub">${p.sameOrder ? '今回は、利率の高い順と残高の少ない順が同じ順番です。' : chosen ? '設定で選んだ順番です。' : '2つの返し方のうち、払う利息の合計が少ない方です。'}</p>
      ${p.lumpSum > 0 ? lumpHtml(p, r) : ''}
      ${orderHtml(p, r)}
      ${nextPaymentHtml(r)}
      <h3 class="sub-title">この返し方の結果</h3>
      ${statsHtml(r, p.base, true)}
    </section>
    ${compareHtml(p)}
    ${explainHtml()}`;
}

function statsHtml(r, base, compare) {
  const both = r.finished && base.finished;
  const monthsDiff = both ? base.months - r.months : 0;
  const intDiff = both ? base.totalInterest - r.totalInterest : 0;
  let monthSub = r.finished ? `${monthLabel(r.months)}ごろ` : '返済額が利息以下の会社があります';
  if (compare && monthsDiff > 0) monthSub += `<br><span class="good-text">今のままより<br>${duration(monthsDiff)}早い</span>`;
  if (compare && r.finished && !base.finished) monthSub += '<br>今のままだと完済できません';
  const intSub = compare && intDiff > 0 ? `<span class="good-text">今のままより<br>${yen(intDiff)}少ない</span>` : 'これから払う利息の目安';
  return `
  <div class="stats">
    <div class="stat"><div class="stat-label">全社完済まで</div><div class="stat-value">${r.finished ? duration(r.months) : '完済できません'}</div><div class="stat-sub">${monthSub}</div></div>
    <div class="stat"><div class="stat-label">利息の合計</div><div class="stat-value">${r.finished ? yen(r.totalInterest) : '—'}</div><div class="stat-sub">${intSub}</div></div>
  </div>`;
}

function lumpHtml(p, r) {
  const items = r.lumpAllocation
    .map((a, i) => {
      const d = debtById(a.id);
      return `
      <li>
        <span class="rank">${i + 1}</span>
        <span class="alloc-name">${esc(d.name)}<small>年${rateText(d.rate)}%・残高 ${yen(d.balance)}</small></span>
        <span class="alloc-amt">${yen(a.amount)}${a.paysOff ? `<span class="tag good">${icon('check')}完済</span>` : ''}</span>
      </li>`;
    })
    .join('');
  return `
    <h3 class="sub-title">今ある余剰金 ${yen(p.lumpSum)} の入れ先</h3>
    <ol class="alloc">${items}</ol>
    ${r.lumpLeft > 0 ? `<p class="hint">全社を完済しても ${yen(r.lumpLeft)} 余ります。</p>` : ''}
    <button type="button" class="btn btn-block mt-12" data-action="record-lump">${icon('check')}この振り分けで返したら、記録する</button>`;
}

function orderWhen(per) {
  if (per.payoffMonth === null) return '50年以内に完済できません';
  const done = `${monthLabel(per.payoffMonth)}ごろ完済（${duration(per.payoffMonth)}後）`;
  if (per.extraFrom === null) return `上乗せなしで ${done}`;
  return `${per.extraFrom === 1 ? '次の返済' : monthLabel(per.extraFrom)}から上乗せ → ${done}`;
}

function orderHtml(p, r) {
  const ids = r.order.filter((id) => r.perDebt[id].payoffMonth !== 0);
  if (!ids.length) return '';
  const items = ids
    .map((id, i) => {
      const d = debtById(id);
      return `
      <li>
        <span class="rank">${i + 1}</span>
        <span class="order-body"><span class="order-name">${esc(d.name)}<small>年${rateText(d.rate)}%</small></span><span class="order-when">${orderWhen(r.perDebt[id])}</span></span>
      </li>`;
    })
    .join('');
  const lead =
    p.monthlyExtra > 0
      ? `毎月の余剰金 ${yen(p.monthlyExtra)} を、上から順に上乗せします。完済したら、その会社に払っていた額も次の会社に回します。`
      : '完済した会社に払っていた額を、上から順に次の会社へ回します。';
  return `
    <h3 class="sub-title">返す順番</h3>
    <p class="hint mb-8">${lead}</p>
    <ol class="order">${items}</ol>`;
}

function nextPaymentHtml(r) {
  const t = r.timeline[1];
  if (!t) return `<p class="note good-note">${icon('check')}<span>一括の余剰金で、全社を完済できます。</span></p>`;
  const before = r.timeline[0].balances;
  const rows = Object.entries(t.payments)
    .filter(([, v]) => v > 0)
    .map(([id, v]) => {
      const d = debtById(id);
      const regular = Math.min(d.payment, before[id] + (t.interest[id] || 0));
      const plus = v - regular;
      return `<tr><th scope="row">${esc(d.name)}</th><td>${yen(v)}${plus > 0 ? `<small>上乗せ +${yen(plus)}</small>` : ''}</td></tr>`;
    })
    .join('');
  return `
    <h3 class="sub-title">次の返済で払う額</h3>
    <table class="pay-table">
      <tbody>${rows}</tbody>
      <tfoot><tr><th scope="row">合計</th><td>${yen(sumValues(t.payments))}</td></tr></tfoot>
    </table>`;
}

function compareNote(p) {
  if (p.sameOrder) return '今回は2つの返し方が同じ順番なので、結果も同じです。';
  const av = p.avalanche;
  const sb = p.snowball;
  if (!av.finished || !sb.finished) return '';
  const rec = pickedOf(p).strategy;
  const otherKey = rec === 'avalanche' ? 'snowball' : 'avalanche';
  const diff = p[otherKey].totalInterest - p[rec].totalInterest;
  let s =
    diff > 0
      ? `${STRATEGY_LABEL[otherKey]}にすると、利息が ${yen(diff)} 多くなります。`
      : diff < 0
        ? `${STRATEGY_LABEL[otherKey]}にすると、利息が ${yen(-diff)} 少なくなります。`
        : `${STRATEGY_LABEL[otherKey]}でも、利息は変わりません。`;
  if (rec === 'avalanche' && sb.firstPayoffMonth !== null && av.firstPayoffMonth !== null && sb.firstPayoffMonth < av.firstPayoffMonth) {
    const when = sb.firstPayoffMonth === 0 ? '一括の余剰金ですぐ完済' : `${duration(sb.firstPayoffMonth)}後`;
    s += `そのかわり、1社目の完済が ${duration(av.firstPayoffMonth - sb.firstPayoffMonth)} 早くなります（${when}）。`;
  }
  return s;
}

function compareHtml(p) {
  const rows = ['avalanche', 'snowball', 'base']
    .map((key) => {
      const r = p[key];
      const isRec = key === pickedOf(p).strategy;
      return `
      <tr class="${isRec ? 'is-rec' : ''}">
        <th scope="row">${STRATEGY_LABEL[key]}${isRec ? `<span class="tag accent">${recWord()}</span>` : ''}</th>
        <td>${r.finished ? duration(r.months) : '完済不可'}</td>
        <td>${r.finished ? yen(r.totalInterest) : '—'}</td>
      </tr>`;
    })
    .join('');
  return `
  <section class="card">
    <h2 class="card-title">返し方をくらべる</h2>
    <table class="compare">
      <thead><tr><th scope="col">返し方</th><th scope="col">完済まで</th><th scope="col">利息の合計</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="hint">${compareNote(p)}</p>
    <p class="hint">「今のまま」は、余剰金を入れず、完済した会社の分もほかに回さない場合です。</p>
  </section>`;
}

function explainHtml() {
  return `
  <details class="card explain">
    <summary>なぜ利率の高い順が得なの？</summary>
    <p>利息は毎月「残高 × 年利 ÷ 12」でかかります。同じ1万円を返すなら、利率の高い会社に返したほうが、その後の利息が多く減ります。</p>
    <p>たとえば1万円を返すと、年18%の会社なら利息が毎月150円、年15%の会社なら125円減ります。この差が完済まで毎月続きます。決め手は残高の大きさではなく、利率です。</p>
    <p>残高の少ない順は、完済する会社が早く出るので、管理する会社が減り、続けやすいのがよいところです。</p>
    <p>どちらも「毎月の返済の総額を変えずに、完済した会社の分を次の会社に回す」前提で計算しています。この前提では、利率の高い順が利息を一番少なくします。</p>
    <p>計算は目安です。実際の会社は利息を日割りで計算するため、数百円ほどずれることがあります。</p>
  </details>`;
}

// ---------------------------------------------------------------------
// 予測
// ---------------------------------------------------------------------

function forecastSeries(p) {
  const rec = pickedOf(p).strategy;
  const other = rec === 'avalanche' ? 'snowball' : 'avalanche';
  const values = (r) => r.timeline.map((t) => t.total);
  const series = [];
  if (p.planSameAsBase) {
    series.push({ key: 'base', label: '今のまま', values: values(p.base), result: p.base });
  } else {
    series.push({ key: rec, label: `${STRATEGY_LABEL[rec]}（${recWord()}）`, values: values(p[rec]), result: p[rec] });
    if (!p.strategiesSame) series.push({ key: other, label: STRATEGY_LABEL[other], values: values(p[other]), result: p[other] });
    series.push({ key: 'base', label: '今のまま', values: values(p.base), result: p.base });
  }
  const finished = series.filter((s) => s.result.finished).map((s) => s.result.months);
  let horizon;
  if (finished.length === series.length) horizon = Math.max(...finished);
  else if (finished.length) horizon = Math.min(MAX_MONTHS, Math.ceil(Math.max(...finished) * 1.3) + 1);
  else horizon = 120;
  return { series, horizon: Math.max(1, horizon) };
}

function legendHtml(cfg) {
  if (cfg.series.length < 2) return '';
  const items = cfg.series
    .map(
      (s) => `
      <li><span class="lkey k-${s.key}"></span><span class="legend-name">${esc(s.label)}</span><span class="legend-val">${s.result.finished ? `${monthLabel(s.result.months)}に完済` : '完済できません'}</span></li>`,
    )
    .join('');
  return `<ul class="legend">${items}</ul>`;
}

function chartTableHtml(cfg) {
  const H = cfg.horizon;
  const step = H <= 12 ? 3 : H <= 36 ? 6 : 12;
  const months = [];
  for (let m = 0; m <= H; m += step) months.push(m);
  if (months[months.length - 1] !== H) months.push(H);
  const head = cfg.series.map((s) => `<th scope="col">${esc(s.label)}</th>`).join('');
  const rows = months
    .map((m) => {
      const cells = cfg.series.map((s) => `<td>${yen(m < s.values.length ? s.values[m] : 0)}</td>`).join('');
      return `<tr><th scope="row">${m === 0 ? '今' : monthLabel(m)}</th>${cells}</tr>`;
    })
    .join('');
  return `<div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">時期</th>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function viewForecast() {
  if (!activeDebts().length) return emptyActive('ホームで会社を登録すると、ここで完済までの予測を表示します。');
  const p = plan();
  const cfg = forecastSeries(p);
  if (!ui.scenario || (p.planSameAsBase && ui.scenario !== 'base')) ui.scenario = p.planSameAsBase ? 'base' : pickedOf(p).strategy;
  const s = data.plan;
  const single = cfg.series.length === 1;
  const sub = single
    ? `今のままの残高の減り方です。${cfg.series[0].result.finished ? `${monthLabel(cfg.series[0].result.months)}に完済します。` : ''}`
    : `余剰金：一括 ${yen(s.lumpSum)}・毎月 ${yen(s.monthlyExtra)}`;
  const chartLabel = cfg.series
    .map((x) => `${x.label}は${x.result.finished ? `${monthLabel(x.result.months)}に完済` : '完済できません'}`)
    .join('、');

  const scenarios = p.planSameAsBase ? ['base'] : ['avalanche', 'snowball', 'base'];
  const buttons = scenarios
    .map(
      (key) =>
        `<button type="button" data-action="scenario" data-key="${key}" aria-pressed="${key === ui.scenario}">${STRATEGY_LABEL[key]}${key === pickedOf(p).strategy && !p.planSameAsBase ? `<small>${recWord()}</small>` : ''}</button>`,
    )
    .join('');

  return `
  <section class="card">
    <h2 class="card-title">残高の減り方</h2>
    <p class="card-sub">${sub}${single ? '' : ' <button type="button" class="link-btn" data-goto="plan">変える</button>'}</p>
    ${legendHtml(cfg)}
    <div class="chart-readout" id="chart-readout" aria-live="polite">グラフを指でなぞると、その月の残高が出ます。</div>
    <div class="chart" id="chart" tabindex="0" role="img" aria-label="残高の減り方のグラフ。${esc(chartLabel)}。"></div>
    <details class="table-view">
      <summary>表で見る</summary>
      ${chartTableHtml(cfg)}
    </details>
  </section>
  <section class="card">
    <h2 class="card-title">返し方ごとのくわしい予定</h2>
    ${scenarios.length > 1 ? `<div class="segmented" role="group" aria-label="返し方を選ぶ">${buttons}</div>` : ''}
    <div id="scenario-detail">${scenarioDetail(p)}</div>
  </section>`;
}

function drawForecastChart() {
  const host = $('#chart');
  if (!host) return;
  const cfg = forecastSeries(plan());
  drawBalanceChart(host, $('#chart-readout'), cfg.series, cfg.horizon);
}

function scenarioDetail(p) {
  const key = ui.scenario;
  const r = p[key];
  const compare = key !== 'base';
  const payoffs = p.active
    .map((d) => ({ d, per: r.perDebt[d.id] }))
    .sort((a, b) => (a.per.payoffMonth ?? Infinity) - (b.per.payoffMonth ?? Infinity));
  const payoffItems = payoffs
    .map(({ d, per }) => {
      const when =
        per.payoffMonth === null
          ? '<span class="critical-text">完済できません</span>'
          : per.payoffMonth === 0
            ? '一括の余剰金ですぐ完済'
            : `${monthLabel(per.payoffMonth)}ごろ（${duration(per.payoffMonth)}後）`;
      return `<li><span class="po-name">${esc(d.name)}</span><span class="po-when">${when}</span><span class="po-int">利息 ${per.payoffMonth === null ? '—' : yen(per.interest)}</span></li>`;
    })
    .join('');
  return `
    ${key === 'base' ? '<p class="hint">余剰金を入れず、各社に毎月の返済額だけを払い続けた場合です。</p>' : ''}
    ${statsHtml(r, p.base, compare)}
    <h3 class="sub-title">会社ごとの完済時期</h3>
    <ul class="payoffs">${payoffItems}</ul>
    <h3 class="sub-title">月ごとの返済表</h3>
    ${scheduleHtml(r)}`;
}

function scheduleHtml(r) {
  const rows = [];
  if (r.lumpUsed > 0) {
    const pays = r.lumpAllocation
      .map((a) => `<li class="is-extra"><span class="sched-name">${esc(debtName(a.id))}${a.paysOff ? `<span class="tag good">${icon('check')}完済</span>` : ''}</span><span class="sched-amt">${yen(a.amount)}</span></li>`)
      .join('');
    rows.push(`
      <li class="sched">
        <div class="sched-head"><span class="sched-month">今（一括の余剰金）</span><span class="sched-left">残り ${yen(r.timeline[0].total)}</span></div>
        <ul class="sched-pays">${pays}</ul>
      </li>`);
  }
  const last = r.timeline.length - 1;
  const limit = Math.min(last, ui.scheduleLimit);
  for (let m = 1; m <= limit; m++) {
    const t = r.timeline[m];
    const pays = Object.entries(t.payments)
      .filter(([, v]) => v > 0)
      .map(([id, v]) => {
        const d = debtById(id);
        const plus = d ? v - d.payment : 0;
        const paidOff = t.balances[id] === 0;
        return `<li class="${plus > 0 ? 'is-extra' : ''}"><span class="sched-name">${esc(debtName(id))}${paidOff ? `<span class="tag good">${icon('check')}完済</span>` : ''}</span><span class="sched-amt">${plus > 0 ? `<span class="sched-plus">上乗せ +${num(plus)}</span>` : ''}${yen(v)}</span></li>`;
      })
      .join('');
    rows.push(`
      <li class="sched">
        <div class="sched-head"><span class="sched-month">${monthLabel(m)}</span><span class="sched-left">残り ${yen(t.total)}</span></div>
        <ul class="sched-pays">${pays}</ul>
      </li>`);
  }
  const rest = last - limit;
  const more = rest > 0 ? `<button type="button" class="btn btn-block" data-action="show-more">もっと見る（あと${rest}か月）</button>` : '';
  return `<ol class="schedule">${rows.join('')}</ol>${more}`;
}

function renderScenarioDetail() {
  const box = $('#scenario-detail');
  if (!box) return;
  box.innerHTML = scenarioDetail(plan());
  for (const b of $$('[data-action="scenario"]')) b.setAttribute('aria-pressed', String(b.dataset.key === ui.scenario));
}

// ---------------------------------------------------------------------
// 記録
// ---------------------------------------------------------------------

/** 記録の一覧の、返済の1行 */
function repayItemHtml(r) {
  return `
        <li class="rec">
          <div class="rec-main">
            <span class="rec-date">${dayText(r.date)}</span>
            <span class="rec-name">${esc(debtName(r.debtId))}</span>
            ${r.type === 'extra' ? '<span class="tag accent">追加</span>' : ''}
            <span class="rec-amt">${yen(r.amount)}</span>
          </div>
          <div class="rec-sub">利息 ${yen(r.interest)}・元金 ${yen(r.principal)} → 残高 ${yen(r.balanceAfter)}</div>
          <button type="button" class="icon-btn rec-del" data-action="delete-record" data-id="${esc(r.id)}" aria-label="この記録を削除">${icon('trash')}</button>
        </li>`;
}

function viewRecords() {
  if (!data.debts.length) {
    return `
    <section class="card empty">
      <div class="empty-icon">${icon('list')}</div>
      <h2>まだ会社が登録されていません</h2>
      <p>ホームで会社を登録すると、返済を記録できるようになります。</p>
      <button type="button" class="btn btn-primary btn-block" data-goto="home">ホームへ</button>
    </section>`;
  }
  const hasActive = activeDebts().length > 0;
  const filter = ui.recordFilter;
  // 返済と借り直し（借入・後払い）を、同じ時系列に並べる。会社で絞ったときは、その会社の借入だけ（後払いは「すべての会社」のときだけ）
  const list = [
    ...data.records.filter((r) => filter === 'all' || r.debtId === filter).map((r) => ({ item: 'repay', r, date: r.date, createdAt: r.createdAt })),
    ...data.borrows.filter((b) => filter === 'all' || b.debtId === filter).map((b) => ({ item: 'borrow', b, date: b.date, createdAt: b.createdAt })),
  ].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  const groups = new Map();
  for (const x of list) {
    const ym = x.date.slice(0, 7);
    if (!groups.has(ym)) groups.set(ym, []);
    groups.get(ym).push(x);
  }
  const options = [`<option value="all">すべての会社</option>`, ...data.debts.map((d) => `<option value="${esc(d.id)}" ${d.id === filter ? 'selected' : ''}>${esc(d.name)}</option>`)].join('');
  const groupHtml = [...groups.entries()]
    .map(([ym, xs]) => {
      const recs = xs.filter((x) => x.item === 'repay').map((x) => x.r);
      const borrows = xs.filter((x) => x.item === 'borrow').map((x) => x.b);
      const items = xs.map((x) => (x.item === 'borrow' ? habitView.borrowItemHtml(x.b) : repayItemHtml(x.r))).join('');
      const head = [recs.length ? `合計 ${yen(sum(recs, (r) => r.amount))}（うち利息 ${yen(sum(recs, (r) => r.interest))}）` : '', habitView.borrowTotalText(borrows)].filter(Boolean);
      return `
      <section class="card rec-group">
        <div class="rec-group-head"><h3>${yearMonthText(ym)}</h3><span>${head.join('・')}</span></div>
        <ul class="rec-list">${items}</ul>
      </section>`;
    })
    .join('');
  return `
  <div class="toolbar">
    <button type="button" class="btn btn-primary" data-action="add-record" ${hasActive ? '' : 'disabled'}>${icon('plus')}返済を記録</button>
    <button type="button" class="btn" data-action="bulk-record" ${hasActive ? '' : 'disabled'}>今月分をまとめて記録</button>
  </div>
  <button type="button" class="btn btn-block hb-add" data-action="h-borrow-add">${icon('plus')}借り直しを記録</button>
  <label class="field">
    <span class="field-label">表示する会社</span>
    <select class="input" id="record-filter">${options}</select>
  </label>
  ${groupHtml || '<p class="empty-text">まだ記録がありません。返済したら「返済を記録」から入れてください。残高が自動で減ります。</p>'}`;
}

// =====================================================================
// 会社の追加・編集
// =====================================================================

function openDebtForm(id) {
  if (!vaultUnlocked()) return; // プランの操作（念のため、入口でも確かめる）
  const d = id ? debtById(id) : null;
  if (id && !d) return;
  openSheet(`
    ${sheetHead(d ? '会社を編集' : '会社を追加')}
    <form id="debt-form" novalidate data-id="${d ? esc(d.id) : ''}">
      <label class="field">
        <span class="field-label">会社名</span>
        <input class="input input-text" id="d-name" maxlength="30" autocomplete="off" enterkeyhint="next" placeholder="例：A社" value="${d ? esc(d.name) : ''}">
        <span class="field-error" id="d-name-err"></span>
      </label>
      ${yenField('d-balance', '今の残高', d ? num(d.balance) : '')}
      <label class="field">
        <span class="field-label">年利（実質年率）</span>
        <span class="input-wrap"><input class="input" id="d-rate" inputmode="decimal" autocomplete="off" enterkeyhint="next" value="${d ? rateText(d.rate) : ''}"><span class="suffix">%</span></span>
        <span class="field-error" id="d-rate-err"></span>
      </label>
      ${yenField('d-payment', '毎月の返済額', d ? num(d.payment) : '')}
      <div class="preview" id="d-preview"></div>
      <button type="submit" class="btn btn-primary btn-block">${d ? '保存する' : '追加する'}</button>
      ${d ? `<button type="button" class="btn btn-danger btn-block mt-12" data-action="delete-debt" data-id="${esc(d.id)}">${icon('trash')}この会社を削除</button>` : ''}
    </form>`);
  updateDebtPreview();
}

function readDebtForm() {
  const form = $('#debt-form');
  const isNew = !form.dataset.id;
  const name = $('#d-name').value.trim();
  const balance = parseYen($('#d-balance').value);
  const rate = parseRate($('#d-rate').value);
  const payment = parseYen($('#d-payment').value);
  const errors = {};
  if (!name) errors['d-name'] = '会社名を入れてください';
  if (balance === null) errors['d-balance'] = '残高を入れてください';
  else if (Number.isNaN(balance)) errors['d-balance'] = '数字で入れてください（例：500000 または 50万）';
  else if (isNew && balance === 0) errors['d-balance'] = '残高が0円の会社は登録できません';
  if (rate === null) errors['d-rate'] = '年利を入れてください';
  else if (Number.isNaN(rate) || rate > 100) errors['d-rate'] = '0〜100の数字で入れてください（例：15 または 14.6）';
  if (payment === null) errors['d-payment'] = '毎月の返済額を入れてください';
  else if (Number.isNaN(payment)) errors['d-payment'] = '数字で入れてください（例：15000 または 1.5万）';
  else if (payment < 1) errors['d-payment'] = '1円以上にしてください';
  return { values: { name, balance, rate, payment }, errors };
}

function updateDebtPreview() {
  const form = $('#debt-form');
  if (!form) return;
  const { values: v, errors } = readDebtForm();
  if (form.dataset.submitted) {
    for (const id of ['d-name', 'd-balance', 'd-rate', 'd-payment']) setError(id, errors[id]);
  }
  const box = $('#d-preview');
  if (errors['d-balance'] || errors['d-rate'] || errors['d-payment']) {
    box.innerHTML = '';
    return;
  }
  if (v.balance === 0) {
    box.innerHTML = '残高を0円にすると「完済」になります。';
    return;
  }
  const interest = monthlyInterest(v.balance, v.rate);
  let html = `月の利息の目安：<strong>${yen(interest)}</strong>`;
  if (v.payment <= interest) {
    html += `<br><span class="critical-text">毎月の返済額が利息以下なので、このままでは残高が減りません。</span>`;
  } else {
    const r = simulate([{ id: 'x', balance: v.balance, rate: v.rate, payment: v.payment }]);
    html += r.finished
      ? `<br>このまま返すと：<strong>${duration(r.months)}</strong>で完済（${monthLabel(r.months)}ごろ）・利息の合計 <strong>${yen(r.totalInterest)}</strong>`
      : '<br>このままだと完済まで50年以上かかります。';
  }
  if (v.rate > 20) html += '<br>年20%を超えています。入力に間違いがないか確かめてください。';
  box.innerHTML = html;
}

function submitDebtForm(form) {
  if (!vaultUnlocked()) return; // プランの操作（念のため、入口でも確かめる）
  form.dataset.submitted = '1';
  const { values: v, errors } = readDebtForm();
  for (const id of ['d-name', 'd-balance', 'd-rate', 'd-payment']) setError(id, errors[id]);
  if (Object.keys(errors).length) {
    document.getElementById(Object.keys(errors)[0])?.focus();
    return;
  }
  const now = nowISO();
  const id = form.dataset.id;
  let paidOff = [];
  if (id) {
    const d = debtById(id);
    if (!d) return;
    const wasActive = d.balance > 0;
    Object.assign(d, { name: v.name, balance: v.balance, rate: v.rate, payment: v.payment, updatedAt: now });
    if (d.balance > d.startBalance) d.startBalance = d.balance;
    if (d.balance > 0) d.closedAt = null; // 残高が戻ったら、解約の印は外す（解約は残高0のときだけ）
    if (wasActive && d.balance === 0) paidOff = [d.id];
  } else {
    data.debts.push({ id: uid(), name: v.name, balance: v.balance, rate: v.rate, payment: v.payment, startBalance: v.balance, closedAt: null, createdAt: now, updatedAt: now });
  }
  persist();
  closeSheet();
  render();
  toast(id ? '保存しました' : `${v.name} を追加しました`);
  if (paidOff.length) celebrate(paidOff);
}

async function deleteDebt(id) {
  if (!vaultUnlocked()) return; // プランの操作（念のため、入口でも確かめる）
  const d = debtById(id);
  if (!d) return;
  const links = countDebtLinks(data, id);
  const gone = [links.records ? `返済の記録（${links.records}件）` : '', links.borrows ? `借り直しの記録（${links.borrows}件）` : ''].filter(Boolean);
  const ok = await confirmDialog({
    title: `${d.name} を削除しますか？`,
    message: gone.length ? `この会社の${gone.join('・')}も消えます。元には戻せません。` : '元には戻せません。',
    okLabel: '削除する',
    danger: true,
  });
  if (!ok) return;
  cascadeDeleteDebt(data, id); // 会社・返済の記録・借入の記録・ボーナスの入れ先の行
  if (ui.recordFilter === id) ui.recordFilter = 'all';
  persist();
  closeSheet();
  render();
  toast('削除しました');
}

// =====================================================================
// 返済の記録
// =====================================================================

/** 記録を1件追加して残高を減らす。完済したら true */
function addRecord({ debtId, date, type, amount, interest }) {
  const d = debtById(debtId);
  const principal = amount - interest;
  const before = d.balance;
  d.balance = before - principal;
  d.updatedAt = nowISO();
  data.records.push({ id: uid(), debtId, date, type, amount, interest, principal, balanceAfter: d.balance, createdAt: nowISO() });
  return before > 0 && d.balance === 0;
}

function openRecordForm(debtId) {
  if (!vaultUnlocked()) return; // プランの操作（念のため、入口でも確かめる）
  const debts = activeDebts();
  if (!debts.length) {
    toast('返済中の会社がありません');
    return;
  }
  const sel = debtId && debts.some((d) => d.id === debtId) ? debtId : debts[0].id;
  openSheet(`
    ${sheetHead('返済を記録')}
    <form id="record-form" novalidate data-type="regular">
      <label class="field">
        <span class="field-label">会社</span>
        <select class="input" id="r-debt">${debts.map((d) => `<option value="${esc(d.id)}" ${d.id === sel ? 'selected' : ''}>${esc(d.name)}（残高 ${yen(d.balance)}）</option>`).join('')}</select>
      </label>
      <label class="field">
        <span class="field-label">払った日</span>
        <input class="input input-text" type="date" id="r-date" value="${todayISO()}">
      </label>
      <div class="field">
        <span class="field-label">種類</span>
        <div class="segmented" id="r-type">
          <button type="button" data-rtype="regular" aria-pressed="true">毎月の返済</button>
          <button type="button" data-rtype="extra" aria-pressed="false">追加の返済</button>
        </div>
      </div>
      ${yenField('r-amount', '払った額')}
      ${yenField('r-interest', 'うち利息')}
      <p class="hint" id="r-hint"></p>
      <div class="preview" id="r-preview"></div>
      <button type="submit" class="btn btn-primary btn-block">記録する</button>
    </form>`);
  fillRecordDefaults();
}

/** 会社や種類を変えたとき、まだ手で直していない欄に目安を入れる */
function fillRecordDefaults() {
  const form = $('#record-form');
  if (!form) return;
  const d = debtById($('#r-debt').value);
  if (!d) return;
  const type = form.dataset.type;
  const interest = type === 'regular' ? monthlyInterest(d.balance, d.rate) : 0;
  if (!form.dataset.amountDirty) $('#r-amount').value = type === 'regular' ? num(Math.min(d.payment, d.balance + interest)) : '';
  if (!form.dataset.interestDirty) $('#r-interest').value = num(interest);
  $('#r-hint').textContent =
    type === 'regular'
      ? '利息は「残高 × 年利 ÷ 12」の目安です。明細に書かれた額があれば、その額に直してください。'
      : '追加の返済は、全額が元金に充てられるとして利息を0円にしています。明細に利息が書かれていれば入れてください。';
  updateRecordPreview();
}

function readRecordForm() {
  const d = debtById($('#r-debt').value);
  const amount = parseYen($('#r-amount').value);
  const interest = parseYen($('#r-interest').value) ?? 0;
  const date = $('#r-date').value;
  const errors = {};
  if (amount === null) errors['r-amount'] = '払った額を入れてください';
  else if (Number.isNaN(amount)) errors['r-amount'] = '数字で入れてください';
  else if (amount === 0) errors['r-amount'] = '1円以上にしてください';
  if (Number.isNaN(interest)) errors['r-interest'] = '数字で入れてください';
  else if (!errors['r-amount'] && interest > amount) errors['r-interest'] = '利息が、払った額より多くなっています';
  if (!errors['r-amount'] && !errors['r-interest'] && d && amount - interest > d.balance) {
    errors['r-amount'] = `元金に充てる額が、残高（${yen(d.balance)}）を超えています。払った額か利息を見直してください`;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) errors['r-date'] = '日付を選んでください';
  return { d, amount, interest, date, errors };
}

function updateRecordPreview() {
  const form = $('#record-form');
  if (!form) return;
  const { d, amount, interest, errors } = readRecordForm();
  if (form.dataset.submitted) for (const id of ['r-amount', 'r-interest']) setError(id, errors[id]);
  const box = $('#r-preview');
  if (!d || errors['r-amount'] || errors['r-interest']) {
    box.innerHTML = '';
    return;
  }
  const principal = amount - interest;
  const after = d.balance - principal;
  box.innerHTML = `元金に充てる額：<strong>${yen(principal)}</strong><br>返済後の残高：<strong>${yen(d.balance)} → ${yen(after)}</strong>${after === 0 ? ` <span class="tag good">${icon('check')}完済</span>` : ''}`;
}

function submitRecordForm(form) {
  if (!vaultUnlocked()) return; // プランの操作（念のため、入口でも確かめる）
  form.dataset.submitted = '1';
  const { d, amount, interest, date, errors } = readRecordForm();
  for (const id of ['r-amount', 'r-interest']) setError(id, errors[id]);
  if (errors['r-date']) {
    toast(errors['r-date']);
    return;
  }
  if (Object.keys(errors).length || !d) return;
  const paidOff = addRecord({ debtId: d.id, date, type: form.dataset.type, amount, interest });
  persist();
  closeSheet();
  render();
  toast('記録しました');
  if (paidOff) celebrate([d.id]);
}

function openBulkForm() {
  if (!vaultUnlocked()) return; // プランの操作（念のため、入口でも確かめる）
  const debts = activeDebts();
  if (!debts.length) return;
  const p = buildPlan(data.debts, { ...data.plan, lumpSum: 0 });
  const pays = pickedOf(p).timeline[1]?.payments ?? {};
  const rows = debts
    .map(
      (d) => `
      <div class="bulk-row">
        <div class="bulk-name">${esc(d.name)}<small>残高 ${yen(d.balance)}・利息の目安 ${yen(monthlyInterest(d.balance, d.rate))}</small></div>
        <span class="input-wrap"><input class="input" id="b-${esc(d.id)}" data-yen data-bulk="${esc(d.id)}" inputmode="numeric" autocomplete="off" value="${num(pays[d.id] ?? 0)}"><span class="suffix">円</span></span>
        <span class="field-error" id="b-${esc(d.id)}-err"></span>
      </div>`,
    )
    .join('');
  openSheet(`
    ${sheetHead('今月分をまとめて記録')}
    <form id="bulk-form" novalidate>
      <label class="field">
        <span class="field-label">払った日</span>
        <input class="input input-text" type="date" id="b-date" value="${todayISO()}">
      </label>
      <p class="hint mb-8">提案どおりの額を入れています。実際に払った額と違う会社は直してください。0円の会社は記録しません。利息は「残高 × 年利 ÷ 12」の目安で記録します。</p>
      ${rows}
      <button type="submit" class="btn btn-primary btn-block mt-16">まとめて記録</button>
    </form>`);
}

function submitBulkForm(form) {
  if (!vaultUnlocked()) return; // プランの操作（念のため、入口でも確かめる）
  const date = $('#b-date').value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    toast('日付を選んでください');
    return;
  }
  const entries = [];
  let hasError = false;
  for (const input of $$('[data-bulk]', form)) {
    const d = debtById(input.dataset.bulk);
    const amount = parseYen(input.value) ?? 0;
    let err = '';
    if (Number.isNaN(amount)) err = '数字で入れてください';
    else if (d && amount > 0) {
      const interest = Math.min(amount, monthlyInterest(d.balance, d.rate));
      if (amount - interest > d.balance) err = `残高（${yen(d.balance)}）と利息の合計より多くなっています`;
      else entries.push({ debtId: d.id, date, type: 'regular', amount, interest });
    }
    setError(input.id, err);
    if (err) hasError = true;
  }
  if (hasError) return;
  if (!entries.length) {
    toast('記録する額がありません');
    return;
  }
  const paidOff = entries.filter((e) => addRecord(e)).map((e) => e.debtId);
  persist();
  closeSheet();
  render();
  toast(`${entries.length}社分を記録しました`);
  if (paidOff.length) celebrate(paidOff);
}

async function deleteRecord(id) {
  if (!vaultUnlocked()) return; // プランの操作（念のため、入口でも確かめる）
  const r = data.records.find((x) => x.id === id);
  if (!r) return;
  const d = debtById(r.debtId);
  const ok = await confirmDialog({
    title: 'この記録を削除しますか？',
    message: `${debtName(r.debtId)}・${r.date.replace(/-/g, '/')}・${yen(r.amount)}${d ? `\n削除すると、残高が ${yen(d.balance)} → ${yen(d.balance + r.principal)} に戻ります。` : ''}`,
    okLabel: '削除する',
    danger: true,
  });
  if (!ok) return;
  if (d) {
    d.balance += r.principal;
    if (d.balance > d.startBalance) d.startBalance = d.balance;
    if (d.balance > 0) d.closedAt = null; // 残高が戻ったら、解約の印は外す
    d.updatedAt = nowISO();
  }
  cascadeDeleteRecord(data, id);
  persist();
  render();
  toast('削除しました');
}

async function recordLump() {
  if (!vaultUnlocked()) return; // プランの操作（念のため、入口でも確かめる）
  const p = plan();
  const r = pickedOf(p);
  if (!r.lumpAllocation.length) return;
  const list = r.lumpAllocation.map((a) => `<li><span>${esc(debtName(a.id))}</span><strong>${yen(a.amount)}</strong></li>`).join('');
  const ok = await confirmDialog({
    title: '一括返済を記録しますか？',
    message: '次の額を「追加の返済」として今日の日付で記録し、残高を減らします。入れた「今ある余剰金」は0円に戻します。',
    html: `<ul class="modal-list">${list}</ul>`,
    okLabel: '記録する',
  });
  if (!ok) return;
  const date = todayISO();
  const paidOff = r.lumpAllocation.filter((a) => addRecord({ debtId: a.id, date, type: 'extra', amount: a.amount, interest: 0 })).map((a) => a.id);
  data.plan.lumpSum = 0;
  persist();
  render();
  toast('記録しました');
  if (paidOff.length) celebrate(paidOff);
}

/** 完済したときのお祝いと、浮いたお金の使い道の確認 */
async function celebrate(ids) {
  const stillActive = activeDebts().length > 0;
  const withBudget = !isBudgetEmpty(data.budget); // 家計を使っているときだけ、家計の話をする
  if (!stillActive) {
    await alertDialog({
      title: 'すべての会社を完済しました！',
      message: `おつかれさまでした。記録はこのまま残ります。${withBudget ? '\n家計の「自由に使える額」は、返済と返済への上乗せがなくなったぶん、増えます。' : ''}\n解約がまだなら、ホームの「解約の手続き」から進められます。`,
      okLabel: 'やった！',
    });
    return;
  }
  for (const id of ids) {
    const d = debtById(id);
    if (!d) continue;
    // 2つの選び方の意味を、はっきり書く（ボタンは「余剰金に足す」「自由に使う」）
    const ok = await confirmDialog({
      title: `${d.name} を完済しました！`,
      message: [
        'おめでとうございます。',
        `${d.name} に毎月払っていた ${yen(d.payment)} が、浮きます。使い道を選んでください。`,
        '',
        `・余剰金に足す：「毎月の余剰金」に ${yen(d.payment)} を足して、ほかの会社の返済に回します。完済が早まります。`,
        `・自由に使う（足さない）：返済には回さず、自由に使えるお金にします。${withBudget ? `家計の「自由に使える額」が、${yen(d.payment)} 増えます。` : ''}`,
        '',
        '（あとから提案の画面で変えられます）',
        '解約がまだなら、ホームの「解約の手続き」から進められます。',
      ].join('\n'),
      okLabel: '余剰金に足す',
      cancelLabel: '自由に使う',
    });
    if (ok) {
      data.plan.monthlyExtra += d.payment;
      persist();
      toast(`毎月の余剰金を ${yen(data.plan.monthlyExtra)} にしました`);
    } else {
      toast('足さずに、自由に使えるお金にしました');
    }
  }
  render();
}

// =====================================================================
// 設定・ロック・バックアップ
// =====================================================================

async function openSettings() {
  const st = lock.info();
  const pkSupported = await lock.passkeySupported();
  const last = data.meta.lastBackupAt;
  const standalone = matchMedia('(display-mode: standalone)').matches;
  const nt = await notify.status();
  const persisted = await storagePersisted();
  let lockHtml;
  if (st.enabled) {
    let pk;
    if (st.passkey) pk = '<button type="button" class="btn" data-action="passkey-remove">指紋・顔認証をやめる</button>';
    else if (pkSupported) pk = `<button type="button" class="btn btn-primary" data-action="passkey-add">${icon('fingerprint')}指紋・顔認証を使う</button>`;
    else pk = '<p class="hint">この端末・ブラウザでは、指紋・顔認証を使えません。</p>';
    lockHtml = `
      <div class="set-row"><span>パスコード</span><span class="tag good">${icon('check')}オン</span></div>
      <div class="set-row"><span>指紋・顔認証</span>${st.passkey ? `<span class="tag good">${icon('check')}オン</span>` : '<span class="tag">オフ</span>'}</div>
      <div class="btn-col">
        ${pk}
        <button type="button" class="btn" data-action="pin-change">パスコードを変える</button>
        <button type="button" class="btn btn-danger" data-action="lock-off">ロックをやめる</button>
      </div>
      <p class="hint">一度開いたプランは、アプリを終了する（最近使ったアプリの画面から閉じる）まで開いたままです。プランの画面の右上の「ロックする」で、すぐ閉じられます。</p>`;
  } else {
    lockHtml = `
      <p class="set-text">「プラン」を開くときに、4桁のパスコードを求めます。そのあと、指紋・顔認証も登録できます。今月・収支・履歴・もしもは、ロックなしで開けます。</p>
      <button type="button" class="btn btn-primary btn-block" data-action="lock-setup">${icon('lock')}パスコードを設定する</button>`;
  }
  // プランを開ける状態（解除済み、またはロック未設定）のときだけ、プランにかかわる節を出す。
  // ロック中は「夜の通知」「ホーム画面に追加」「家計の計算について」「版表示」だけ（隠れている節があることは書かない。設計書「3」の6）
  const open = vaultUnlocked();
  const homeScreen =
    ui.installPrompt && !standalone
      ? `<section class="set-sec">
        <h3 class="set-title">${icon('phone')}ホーム画面</h3>
        <button type="button" class="btn btn-block" data-action="install">ホーム画面に追加する</button>
      </section>`
      : '';
  if (!open) {
    openSheet(`
    ${sheetHead('設定')}
    <div id="settings-root">
      ${notifyHtml(nt)}
      ${homeScreen}
      ${budgetCalcHtml()}
      <p class="version">${APP_NAME} v${APP_VERSION}</p>
    </div>`);
    return;
  }
  openSheet(`
    ${sheetHead('設定')}
    <div id="settings-root">
      <section class="set-sec" id="settings-lock">
        <h3 class="set-title">${icon('lock')}ロック</h3>
        ${lockHtml}
      </section>
      <section class="set-sec" id="settings-backup">
        <h3 class="set-title">${icon('download')}バックアップ</h3>
        <p class="set-text">最後のバックアップ：${last ? dateText(last) : 'まだありません'}</p>
        <div class="btn-col">
          <button type="button" class="btn" data-action="export">${icon('download')}ファイルに書き出す</button>
          <button type="button" class="btn" data-action="import">${icon('upload')}ファイルから読み込む</button>
        </div>
        <p class="hint">書き出したファイルは暗号化されません。人に見られない場所に保存してください。機種変更のときは、このファイルを新しいスマホで読み込みます。</p>
        ${driveSettingsHtml(persisted)}
      </section>
      ${notifyHtml(nt)}
      ${homeScreen}
      ${habitView.settingsHtml()}
      ${bonusView.settingsHtml()}
      <section class="set-sec">
        <h3 class="set-title">${icon('info')}計算について</h3>
        <ul class="set-list">
          <li>利息は「残高 × 年利 ÷ 12」で毎月かかるとして計算します（1円未満は切り捨て）。実際の会社は日割りで計算するため、少しずれることがあります。</li>
          <li>毎月の返済額は一定として計算します。</li>
          <li>提案では、毎月の返済の総額を変えずに、完済した会社の分を次の会社に回します。</li>
          <li><strong>返す順番</strong>：設定で「おすすめ（利息が少ない方）・利率の高い順・残高の少ない順」を選べます。提案の画面・予測・一括返済の記録・今月分のまとめ・ボーナスの使い道・もしもが、その順番に従います。「今のまま」は、順番とは関係なく、余剰金なしで計算します。</li>
          <li><strong>ボーナスの使い道</strong>：返済に回す額 ＝ ボーナスの額 − 先に取り分けるもの。返済中の会社に、返す順番の上から、残高までいっぱいに入れます。完済の見込み・利息の変化は、今の返し方と比べた目安です。アプリの残高は月ごとの目安なので、完済する会社は、会社の画面で完済の額を確かめてください。</li>
          <li>50年を超える計算は打ち切ります。</li>
        </ul>
      </section>
      ${budgetCalcHtml()}
      <section class="set-sec" id="settings-data">
        <h3 class="set-title">${icon('trash')}データ</h3>
        <p class="set-text">データはこのスマホのブラウザの中に保存されます。外部に送るのは、Google Drive への自動保存をオンにしたとき（あなたの Drive の「Finance バックアップ」フォルダーへ）だけです。夜の通知を使うときも、外に出るのは通知の送り先の情報だけです。</p>
        <button type="button" class="btn btn-danger btn-block" data-action="wipe">すべてのデータを消す</button>
      </section>
      <p class="version">${APP_NAME} v${APP_VERSION}</p>
    </div>`);
}

/** 設定の「家計の計算について」（ロック中も出す。借金の文言は入れない。docs/finance-design.md の「5」） */
function budgetCalcHtml() {
  return `
      <section class="set-sec" id="settings-budget-calc">
        <h3 class="set-title">${icon('wallet')}家計の計算について</h3>
        <ul class="set-list">
          <li><strong>期間</strong>：1か月は「給料日 〜 次の給料日の前日」です。給料日が土日祝にあたるときは、設定で前の平日に前倒しできます。</li>
          <li><strong>自由に使える額</strong>：収入 − 固定費 − 貯金の取り分（円未満は切り捨て）。ボーナスや年払いは、支給日・支払日が入る期間にまとめて入ります。</li>
          <li><strong>今日あと</strong>：（自由に使える額 − 今日より前の出費）を、今日を含む残り日数で割った「今日の目安」から、今日の出費を引いた額です。使いすぎた分は、明日以降の目安に回ります。</li>
          <li><strong>余り</strong>：自由に使える額 − 使った額。次の期間には繰り越さず、毎月リセットします。</li>
          <li><strong>履歴</strong>：期間が終わると、使えた額・使った額・余りを自動で記録します（アプリを開かなかった期間は、そのときの設定で計算します）。終わった期間の出費を直すと、その期間の使った額と余りも直ります。収入・固定費・自由に使える額は、記録した時点のままです。給料日を変えると、前の区切りの履歴はそのまま残り、重なる期間に印がつきます。</li>
        </ul>
      </section>`;
}

/**
 * 設定の「夜の通知」の節（設計書「3.7」）。nt＝notify.status() の結果。
 * 購読情報は、ユーザーがコピーして GitHub の非公開リポジトリの secret に手で貼る（アプリからは送らない）
 */
function notifyHtml(nt) {
  const timeNote = '<p class="hint">通知の時刻（毎晩22時ごろ）は、送る側（GitHub の定時実行）で決まるので、アプリの中では変えられません。少し遅れることがあり、まれに届かない日もあります（その日は、アプリの中のお知らせで気づけます）。</p>';
  let body;
  if (!nt.supported) {
    body = '<p class="set-text">この端末・ブラウザでは、通知を使えません。</p>';
  } else if (nt.permission === 'denied') {
    body = `
      <div class="set-row"><span>夜の通知</span><span class="tag">オフ（許可されていません）</span></div>
      <p class="set-text nt-help">通知が許可されていません。直し方：ホーム画面の ${APP_NAME} のアイコンを長押し →「アプリ情報」→「通知」をオンにします（ブラウザで開いているときは、アドレスバーの左のアイコン →「権限」→「通知」を許可）。直したら、設定を開き直してください。</p>`;
  } else if (nt.subscribed) {
    body = `
      <div class="set-row"><span>夜の通知</span><span class="tag good">${icon('check')}オン</span></div>
      <div class="btn-col">
        <button type="button" class="btn btn-primary" data-action="nt-copy">${icon('copy')}購読情報をコピー</button>
        <button type="button" class="btn" data-action="nt-test">${icon('bell')}テスト通知</button>
        <button type="button" class="btn" data-action="nt-off">通知をやめる</button>
      </div>
      <p class="hint">コピーした購読情報は、GitHub の非公開リポジトリの secret「PUSH_SUBSCRIPTION」に貼ります。購読し直したときは、貼り直してください。テスト通知は、夜と同じ文の通知を今すぐ出します（GitHub は使いません）。</p>
      <details class="nt-detail">
        <summary>購読情報を見る</summary>
        <textarea class="input nt-json" id="nt-json" readonly rows="5" aria-label="購読情報">${esc(nt.json)}</textarea>
      </details>`;
  } else {
    body = `
      <div class="set-row"><span>夜の通知</span><span class="tag">オフ</span></div>
      <p class="set-text">毎晩22時ごろ、今日の出費を記録したかを知らせます（記録した日は「今日の記録 OK」）。外に出るのは、通知の送り先の情報だけです。出費・残高などのデータは出ません。</p>
      <div class="btn-col">
        <button type="button" class="btn btn-primary" data-action="nt-on">${icon('bell')}夜の通知を使う</button>
        ${nt.permission === 'granted' ? `<button type="button" class="btn" data-action="nt-test">${icon('bell')}テスト通知</button>` : ''}
      </div>`;
  }
  return `
      <section class="set-sec" id="nt-settings">
        <h3 class="set-title">${icon('bell')}夜の通知</h3>
        ${body}
        ${nt.supported ? timeNote : ''}
      </section>`;
}

async function refreshNotifySettings() {
  await refreshSettings();
  $('#nt-settings')?.scrollIntoView({ block: 'nearest' });
}

async function turnOnNotify() {
  const r = await notify.subscribe();
  if (r.ok) {
    await refreshNotifySettings();
    toast('夜の通知の準備ができました。「購読情報をコピー」で、GitHub の secret に貼ってください', 5000);
    return;
  }
  if (r.reason === 'denied') {
    await refreshNotifySettings();
    await alertDialog({ title: '通知が許可されませんでした', message: 'このままでは夜の通知を出せません。「夜の通知」の節の直し方で、通知を許可してください。' });
  } else if (r.reason === 'dismissed') {
    toast('通知の許可が選ばれませんでした。もう一度押すと、また聞きます');
  } else if (r.reason === 'unsupported') {
    toast('この端末・ブラウザでは、通知を使えません');
  } else {
    await alertDialog({
      title: '通知の準備ができませんでした',
      message: `電波のよい所で、もう一度押してください。続くときは、Chrome を最新にしてください。\n（${r.message || 'エラー'}）`,
    });
  }
}

async function copySubscription() {
  const st = await notify.status();
  if (!st.subscribed) {
    await refreshNotifySettings();
    return;
  }
  try {
    await navigator.clipboard.writeText(st.json);
    toast('購読情報をコピーしました');
  } catch {
    const d = $('.nt-detail');
    if (d) d.open = true;
    const ta = $('#nt-json');
    ta?.focus();
    ta?.select();
    toast('コピーできませんでした。「購読情報を見る」の欄を長押しして、全部選んでコピーしてください', 5000);
  }
}

async function testNotify() {
  try {
    await notify.testNotify(data);
    toast('テスト通知を出しました');
  } catch (e) {
    toast(`テスト通知を出せませんでした（${e?.message || e}）`, 5000);
  }
}

async function turnOffNotify() {
  const ok = await confirmDialog({
    title: '夜の通知をやめますか？',
    message: 'このスマホの購読を解除します。\nGitHub の送る側も止めてください（secret の PUSH_SUBSCRIPTION を消す）。止めないと、毎晩「購読が切れています」という失敗のメールが届きます。',
    okLabel: 'やめる',
  });
  if (!ok) return;
  const done = await notify.unsubscribe();
  await refreshNotifySettings();
  toast(done ? '夜の通知をやめました' : '購読を解除できませんでした。もう一度試してください');
}

const settingsOpen = () => !!$('#settings-root');
async function refreshSettings() {
  if (settingsOpen()) await openSettings();
}

async function newPinFlow() {
  const first = await askPin({ title: '新しいパスコード', subtitle: '4桁の数字を決めてください' });
  if (!first) return null;
  return askPin({
    title: 'もう一度入力',
    subtitle: '確認のため、同じ4桁を入れてください',
    validate: (pin) => (pin === first ? null : '最初に入れた数字と違います'),
  });
}

async function confirmCurrentPin(title) {
  const pin = await askPin({
    title,
    subtitle: '今のパスコードを入れてください',
    validate: async (p) => {
      const r = await lock.checkPin(p);
      if (r.ok) return null;
      return r.waitMs ? `間違いが続いたため、${Math.ceil(r.waitMs / 1000)}秒待ってから入れてください` : 'パスコードが違います';
    },
  });
  return !!pin;
}

async function addPasskey() {
  if (!vaultUnlocked()) return;
  try {
    await lock.registerPasskey();
    toast('指紋・顔認証を登録しました');
  } catch (e) {
    if (e?.name === 'NotAllowedError' || e?.name === 'AbortError') toast('登録をやめました');
    else await alertDialog({ title: '登録できませんでした', message: lock.describeError(e) });
  }
}

async function setupLock() {
  if (!vaultUnlocked()) return;
  const pin = await newPinFlow();
  if (!pin) return;
  vaultOpen = true; // 設定した本人が今プランを開ける状態なので、開いたままにする（次に終了したらロック）
  await lock.setPin(pin);
  toast('パスコードを設定しました');
  render(); // 「ロックする」のボタンを出す
  if (await lock.passkeySupported()) {
    const ok = await confirmDialog({
      title: '指紋・顔認証も使いますか？',
      message: '次からは、指紋や顔でロックを解除できます。うまくいかないときは、パスコードで解除できます。',
      okLabel: '使う',
      cancelLabel: 'あとで',
    });
    if (ok) await addPasskey();
  }
  await refreshSettings();
}

async function changePin() {
  if (!vaultUnlocked()) return;
  if (!(await confirmCurrentPin('パスコードを変える'))) return;
  const pin = await newPinFlow();
  if (!pin) return;
  await lock.setPin(pin);
  toast('パスコードを変えました');
  await refreshSettings();
}

async function turnOffLock() {
  if (!vaultUnlocked()) return;
  if (!(await confirmCurrentPin('ロックをやめる'))) return;
  await lock.disable();
  toast('ロックをやめました');
  render(); // 「ロックする」のボタンを消す
  await refreshSettings();
}

async function removePasskey() {
  if (!vaultUnlocked()) return;
  const ok = await confirmDialog({
    title: '指紋・顔認証をやめますか？',
    message: '次からは、パスコードだけで解除します。',
    okLabel: 'やめる',
  });
  if (!ok) return;
  await lock.forgetPasskey();
  toast('指紋・顔認証をやめました');
  await refreshSettings();
}

function exportBackup() {
  if (!vaultUnlocked()) return; // バックアップには借金のデータが入るので、ロック中は書き出さない
  const blob = new Blob([makeBackup(data)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `kanzai-navi-backup-${fileDate()}.json`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  data.meta.lastBackupAt = nowISO();
  persist({ touch: false });
  toast('バックアップを書き出しました（ダウンロードに保存）');
  if (settingsOpen()) refreshSettings();
  else render();
}

const BUDGET_EMPTY_TEXT = '入っていません';

/** 家計に入っているものの件数（バックアップの確認ダイアログ用） */
function budgetCountText(b) {
  const parts = [];
  if (b.incomes.length) parts.push(`収入${b.incomes.length}件`);
  if (b.fixed.length) parts.push(`固定費${b.fixed.length}件`);
  if (b.entries.length) parts.push(`変わる収入${b.entries.length}件`);
  if (b.spends.length) parts.push(`出費${b.spends.length}件`);
  return parts.length ? parts.join('・') : BUDGET_EMPTY_TEXT;
}

/** 借り直しの記録の件数（バックアップの確認ダイアログ用） */
function borrowCountText(borrows) {
  const loans = borrows.filter((b) => b.kind === 'loan').length;
  return `借り直し ${borrows.length}件（借入 ${loans}件・後払い ${borrows.length - loans}件）`;
}

async function importBackup(file) {
  if (!vaultUnlocked()) return;
  if (file.size > 5 * 1024 * 1024) {
    await alertDialog({ title: '読み込めませんでした', message: 'ファイルが大きすぎます。書き出したバックアップのファイルを選んでください。' });
    return;
  }
  let parsed;
  try {
    parsed = readBackup(await file.text());
  } catch (e) {
    await alertDialog({ title: '読み込めませんでした', message: e.message });
    return;
  }
  const { lines, danger } = replaceLines(parsed, parsed.exportedAt ? `${dateText(parsed.exportedAt)}に書き出したファイルです。` : '');
  const ok = await confirmDialog({
    title: 'バックアップを読み込みますか？',
    message: lines.join('\n'),
    okLabel: '読み込む',
    danger,
  });
  if (!ok || !vaultUnlocked()) return;
  const next = parsed.data;
  next.meta.lastBackupAt = parsed.exportedAt || data.meta.lastBackupAt;
  // Drive につないでいるかは、ファイルの読み込みでは変えない
  next.meta.lastDriveBackupAt = data.meta.lastDriveBackupAt;
  next.meta.driveConnected = data.meta.driveConnected;
  replaceData(next);
  toast('読み込みました');
}

/**
 * バックアップで入れ替えるときの確認の文（会社・記録・家計・借り直し・ボーナスの件数）。プランを開ける状態のときだけ使う。
 * first：1行目（いつのバックアップか）
 */
function replaceLines(parsed, first) {
  const next = parsed.data;
  const budgetNow = budgetCountText(data.budget);
  const lines = [
    first,
    `会社 ${next.debts.length}社・記録 ${next.records.length}件${parsed.format >= 2 ? `・家計（${budgetCountText(next.budget)}）` : ''}を読み込みます。`,
    `今のデータ（会社 ${data.debts.length}社・記録 ${data.records.length}件・家計（${budgetNow}））は消えて、入れ替わります。`,
  ];
  // 借り直しの記録の件数（読み込むものと、消えるもの）。format 1・2 のファイルには借り直しが入っていない
  if (parsed.format >= 3 && (next.borrows.length || data.borrows.length)) lines.push(`${borrowCountText(next.borrows)}を読み込みます。`);
  if (data.borrows.length) lines.push(`今の${borrowCountText(data.borrows)}は消えて、入れ替わります。`);
  // ボーナスの記録の件数（読み込むものと、消えるもの）。format 1・2 のファイルには入っていない
  if (parsed.format >= 3 && next.bonuses.length) lines.push(`ボーナスの記録 ${next.bonuses.length}件を読み込みます。`);
  if (data.bonuses.length) lines.push(`今のボーナスの記録 ${data.bonuses.length}件は消えて、入れ替わります。`);
  if (parsed.format < 3 && data.borrows.length) lines.push('このファイルは古い形式で、借り直しの記録が入っていません。読み込むと、今の借り直しの記録は空になります。');
  // format 1 のファイルには家計が入っていない。読み込むと、今の家計も空になる
  if (parsed.format < 2 && budgetNow !== BUDGET_EMPTY_TEXT) lines.push('このファイルは古い形式で、家計のデータが入っていません。読み込むと、今の家計は空になります。');
  return { lines: lines.filter(Boolean), danger: data.debts.length > 0 || budgetNow !== BUDGET_EMPTY_TEXT || data.borrows.length > 0 };
}

/** データを入れ替えて保存し、描き直す（ファイルの読み込み・Drive から戻す） */
function replaceData(next) {
  data = next;
  ui.recordFilter = 'all';
  persist();
  closeSheet();
  render();
}

// =====================================================================
// Google Drive への自動バックアップ（設計書 docs/drive-backup-design.md「4」）
// 文言は「Finance のバックアップ」。家計側に出るもの（空の画面のカード・トースト・戻す一覧）に、借金の語を書かない
// =====================================================================

/** 日時の表示（「2026年12月18日 9:05」） */
function dateTimeText(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return `${dateText(iso)} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** ブラウザが自動で消さない設定（navigator.storage.persisted()）か。true・false・null（わからない） */
async function storagePersisted() {
  try {
    return navigator.storage?.persisted ? await navigator.storage.persisted() : null;
  } catch {
    return null;
  }
}

/** Drive へ保存する時期か（1日1回。つないでいて、データがあり、今日〔端末の暦日〕はまだ保存していない） */
const driveSaveDue = () => data.meta.driveConnected && !drive.isEmptyData(data) && drive.isSaveDue(data.meta.lastDriveBackupAt);
/** 今日、自動で Google へ移るのを試したか（同じ日に2回は移らない＝読み直しのくり返しを防ぐ。localStorage の kanzai-navi:drive-auto に日付） */
const autoTriedToday = () => getPref('drive-auto') === drive.localDate();
/** 戻ってきて保存している途中（「Drive に保存」をちらっと出さないため） */
let drivePending = false;
let driveBusy = false;
/**
 * 「Drive に保存」のボタン（家計の「今月」のカード・プランのホームの案内）を出すか：
 * 今日の保存がまだで、自動を試したあと（失敗・Google の画面が要る）か、圏外のとき
 */
const needsDriveSave = () => driveSaveDue() && !drivePending && !driveBusy && (autoTriedToday() || !navigator.onLine);
/** ボタンの説明（家計側にも出る。借金の語を書かない） */
const driveSaveText = (lastAt) =>
  `${navigator.onLine ? '' : '圏外のようです。電波のよいところで押してください。'}最後の保存：${lastAt ? dateTimeText(lastAt) : 'まだありません'}。押すと Google の画面が出て、戻ったら保存します。`;
/** 自動で Google の認可（画面を出さない prompt=none）へ移ってよいか */
const canAutoDrive = () => driveSaveDue() && navigator.onLine && !autoTriedToday() && !drive.hasToken();

/** 1日1回の自動の保存：試した日を先に記録してから（くり返し防止）、画面を出さない認可へ移る。戻ったら保存する */
function autoDriveStart() {
  setPref('drive-auto', drive.localDate());
  drive.startAuth('save', { silent: true });
}

/** 家計の「今月」の上に出す「Drive に保存」のカード（Finance のバックアップ。借金の語を書かない） */
function driveSaveCard() {
  if (ui.tab !== 'month' || !needsDriveSave()) return '';
  return `
    <section class="banner" id="drive-save-card">
      ${icon('upload')}
      <div class="banner-body">
        <strong>今日の Finance のバックアップがまだです</strong>
        <span>${driveSaveText(data.meta.lastDriveBackupAt)}</span>
        <div class="banner-actions">
          <button type="button" class="btn btn-sm btn-primary" data-action="drive-save">${icon('upload')}Drive に保存</button>
        </div>
      </div>
    </section>`;
}
/** Drive から戻してよいか：データが空（失うものがない）か、プランを開ける状態 */
const canDriveRestore = () => drive.isEmptyData(data) || vaultUnlocked();

const DRIVE_FAIL = {
  denied: 'Google の画面で許可されませんでした',
  'no-state': '戻ってきましたが、始めたときの記録が見つかりませんでした。もう一度試してください',
  state: '戻ってきた情報が、始めたときと一致しませんでした。もう一度試してください',
  expired: '始めてから時間がたちすぎました。もう一度試してください',
  'no-token': 'Google から許可の情報が届きませんでした',
};

/** Drive の失敗を、画面に出す文にする */
function driveErrorText(e) {
  if (e?.status === 401) return 'Google の許可が切れました。もう一度試してください';
  if (!e?.status) return 'つながりませんでした。電波のよいところで、もう一度試してください';
  return `Drive の応答がエラーでした（${e.status}）`;
}

/** 設定の「バックアップ」の中の Drive の欄（プランを開ける状態のときだけ出る節）。persisted＝storagePersisted() の結果 */
function driveSettingsHtml(persisted) {
  const on = data.meta.driveConnected;
  const last = data.meta.lastDriveBackupAt;
  const buttons = on
    ? `<button type="button" class="btn btn-primary" data-action="drive-save">${icon('upload')}今すぐ Drive に保存</button>
          <button type="button" class="btn" data-action="drive-restore">${icon('download')}Drive から戻す</button>
          <button type="button" class="btn" data-action="drive-disconnect">Drive を切る</button>`
    : `<button type="button" class="btn btn-primary" data-action="drive-connect">${icon('upload')}Drive につなぐ</button>
          <button type="button" class="btn" data-action="drive-restore">${icon('download')}Drive から戻す</button>`;
  const keep = persisted === true ? `<span class="tag good">${icon('check')}オン</span>` : persisted === false ? '<span class="tag">オフ</span>' : '<span class="tag">わからない</span>';
  return `
        <div class="set-drive" id="settings-drive">
          <div class="set-row"><span>Google Drive に自動で保存</span>${on ? `<span class="tag good">${icon('check')}オン</span>` : '<span class="tag">オフ</span>'}</div>
          <p class="set-text" id="drive-last">最後に Drive へ保存：${last ? dateTimeText(last) : 'まだありません'}</p>
          <div class="btn-col">
          ${buttons}
          </div>
          <p class="hint">Google Drive の「${drive.FOLDER_NAME}」フォルダーに、日ごとに1つ保存して、${drive.KEEP}日分を残します（同じ日は上書き。古いものは Drive のゴミ箱へ）。その日はじめてアプリを開いたとき、自動で Google を通って保存します（許可済みなら、Google の画面は出ずに戻ります）。うまくいかなかったとき・圏外のときは、「今月」とプランのホームに「Drive に保存」が出ます。中身は暗号化されません。</p>
          <div class="set-row" id="persist-row"><span>データの保護（ブラウザが自動で消さない設定）</span>${keep}</div>
          <p class="hint">オフのときは、スマホの空き容量が少なくなると、ブラウザがこのアプリのデータを消すことがあります。</p>
        </div>`;
}

/** 空で起動したとき、「今月」の一番上に出すカード（設計書「4」。データが空なら、つないだことがなくても出す：消えたときは「つないだ」の記録も消えているため） */
function driveRestoreCard() {
  if (ui.tab !== 'month' || !drive.isEmptyData(data) || getFlag('drive-restore-dismissed')) return '';
  return `
    <section class="card drive-restore" id="drive-restore-card">
      <h2>データがありません</h2>
      <p>Drive のバックアップから戻しますか？ Google Drive に Finance のバックアップがあれば、日付を選んで戻せます。</p>
      <div class="btn-col">
        <button type="button" class="btn btn-primary" data-action="drive-restore">${icon('download')}Drive のバックアップから戻す</button>
        <button type="button" class="btn btn-ghost" data-action="drive-restore-dismiss">今はしない</button>
      </div>
    </section>`;
}

/** Drive の状態が変わったあと：開いている画面を描き直す（「今月」の「Drive に保存」のカードも） */
function afterDriveChange() {
  if (settingsOpen()) refreshSettings();
  else if ((ui.tab === 'vault' && vaultUnlocked()) || ui.tab === 'month') render();
}

/** Drive に今日の分を保存する。トークンがなければ Google の画面へ（戻ったら保存）。auto：開いたときの自動の保存 */
async function driveSaveNow({ auto = false } = {}) {
  if (driveBusy) return;
  if (!drive.hasToken()) {
    drive.startAuth('save');
    return;
  }
  if (drive.isEmptyData(data)) {
    if (!auto) toast('データが空なので、Drive には保存しませんでした');
    return;
  }
  driveBusy = true;
  try {
    const r = await drive.saveBackup(data, todayISO());
    data.meta.lastDriveBackupAt = nowISO();
    data.meta.driveConnected = true;
    persist({ touch: false });
    if (r.pruneError) console.warn('drive prune', r.pruneError);
    toast(`Drive に保存しました（${r.name}）`);
  } catch (e) {
    console.warn('drive save', e);
    toast(`Drive に保存できませんでした。${driveErrorText(e)}`, 6000);
  } finally {
    driveBusy = false;
    drivePending = false;
    afterDriveChange();
  }
}

/** 開いたとき：保存の時期で、Google の許可（トークン）が生きていれば、そのまま保存する */
function maybeAutoDriveSave() {
  if (driveSaveDue() && drive.hasToken()) driveSaveNow({ auto: true });
}

/** 「出費を記録」の知らせ（sw.js の kanzai-open）を受けた時刻。直後は自動で Google へ移らない */
let openMessageAt = 0;
const anyDialogOpen = () => ['sheet', 'modal', 'pinpad'].some((id) => document.getElementById(id)?.open);

/**
 * 画面に戻ったとき（日付が変わってから戻ったときも、その日はじめて開いたのと同じに扱う）：
 * トークンがあれば保存。なければ少し待ってから、入力の途中・プランを開いている・「出費を記録」から来た、のどれでもなければ自動で Google へ
 */
function onResumeDrive() {
  if (drive.hasToken()) {
    maybeAutoDriveSave();
    return;
  }
  if (!canAutoDrive()) return;
  setTimeout(() => {
    if (document.visibilityState !== 'visible' || !canAutoDrive()) return;
    if (anyDialogOpen() || ui.tab === 'vault' || launchTarget || Date.now() - openMessageAt < 5000) return;
    autoDriveStart();
  }, 1000);
}

async function driveConnect() {
  drive.startAuth('connect');
}

async function driveDisconnect() {
  const ok = await confirmDialog({
    title: 'Drive への自動保存をやめますか？',
    message: 'Drive にあるバックアップのファイルは、消えずに残ります。\nGoogle 側の許可も外すときは、Google アカウントの「セキュリティ」→「サードパーティのアプリとサービス」から外してください。',
    okLabel: 'やめる',
  });
  if (!ok) return;
  drive.forgetToken();
  data.meta.driveConnected = false;
  persist({ touch: false });
  toast('Drive への自動保存をやめました');
  afterDriveChange();
}

/** 「Drive から戻す」：トークンがなければ Google の画面へ（戻ったら一覧）。あれば、日付の一覧のシートを出す */
async function openDriveRestore() {
  if (!canDriveRestore()) return;
  if (!drive.hasToken()) {
    drive.startAuth('restore');
    return;
  }
  if (driveBusy) return;
  driveBusy = true;
  let list;
  try {
    list = await drive.listBackups();
  } catch (e) {
    console.warn('drive list', e);
    toast(`Drive のバックアップを読めませんでした。${driveErrorText(e)}`, 6000);
    return;
  } finally {
    driveBusy = false;
  }
  if (!list.length) {
    await alertDialog({ title: 'Drive にバックアップがありません', message: `Google Drive の「${drive.FOLDER_NAME}」フォルダーに、Finance のバックアップがまだありません。` });
    return;
  }
  openSheet(`
    ${sheetHead('Drive から戻す')}
    <div id="drive-restore-root">
      <p class="set-text">Google Drive の「${esc(drive.FOLDER_NAME)}」にあるバックアップです。戻す日を選んでください（新しい順）。</p>
      <div class="btn-col">
        ${list
          .map(
            (f) => `<button type="button" class="btn btn-block drive-pick" data-action="drive-restore-pick" data-id="${esc(f.id)}" data-date="${esc(f.date)}">
          <span class="drive-pick-date">${dateText(`${f.date}T00:00:00`)}</span>${f.modifiedTime ? `<span class="drive-pick-time">${esc(dateTimeText(f.modifiedTime))} に保存</span>` : ''}
        </button>`,
          )
          .join('')}
      </div>
    </div>`);
}

/** 一覧から選んだバックアップを読み、readBackup を通して、確かめてから入れ替える */
async function pickDriveRestore(id, date) {
  if (!canDriveRestore() || driveBusy) return;
  driveBusy = true;
  let parsed;
  try {
    parsed = readBackup(await drive.loadBackup(id));
  } catch (e) {
    console.warn('drive load', e);
    await alertDialog({ title: '戻せませんでした', message: e?.status || e instanceof TypeError ? driveErrorText(e) : e.message });
    return;
  } finally {
    driveBusy = false;
  }
  const when = `${dateText(`${date}T00:00:00`)}のバックアップです。`;
  // データが空のとき（家計側の画面から）は、件数を出さない短い確認。データがあるとき（プランを開ける状態）は、ファイルの読み込みと同じ確認
  const empty = drive.isEmptyData(data);
  const { lines, danger } = empty ? { lines: [when, 'このバックアップの内容を読み込みます。'], danger: false } : replaceLines(parsed, when);
  const ok = await confirmDialog({ title: 'Drive のバックアップから戻しますか？', message: lines.join('\n'), okLabel: '戻す', danger });
  if (!ok || !canDriveRestore()) return;
  const next = parsed.data;
  next.meta.lastBackupAt = data.meta.lastBackupAt;
  next.meta.driveConnected = true;
  next.meta.lastDriveBackupAt = parsed.exportedAt || nowISO();
  replaceData(next);
  toast('Drive のバックアップから戻しました');
}

/**
 * Google の認可から戻ったあと（起動時）：intent に合わせて、保存・一覧を続ける。
 * 戻るとページを読み直すので、プランはロックに戻っている（ロックを設定しているとき）
 */
async function finishDriveReturn(res) {
  if (!res.ok) {
    // 自動（画面を出さない認可）で、Google の画面が要ると返ってきた：知らせずに、「Drive に保存」のボタンにする（今日はもう自動で移らない）
    if (res.silent && (res.reason === 'interaction' || res.reason === 'denied')) {
      afterDriveChange();
      return;
    }
    toast(`Drive：${DRIVE_FAIL[res.reason] || `Google の画面でエラーになりました（${res.error || res.reason}）`}`, 8000);
    afterDriveChange();
    return;
  }
  if (res.intent === 'restore') {
    if (canDriveRestore()) await openDriveRestore();
    else toast('Drive につながりました。プランを開いてから、設定の「Drive から戻す」をもう一度押してください', 8000);
    return;
  }
  data.meta.driveConnected = true;
  if (drive.isEmptyData(data)) {
    persist({ touch: false });
    toast('Drive につながりました（データが空なので、まだ保存していません）', 6000);
    return;
  }
  await driveSaveNow();
}

async function wipeAll() {
  await lock.disable();
  removeAllStorage();
  data = emptyData();
  ui.recordFilter = 'all';
  // 家計の「今月」を開き、プランは閉じた状態に（ロックも消えるので、次にプランを押せばそのまま開く）
  vaultOpen = false;
  ui.tab = 'month';
  ui.lastBudgetTab = 'month';
  ui.vtab = 'home';
  budgetView.showMonth();
  closeAllDialogs();
  closeVaultLock();
  render();
  await notify.clearAll(); // 夜の通知の「今日の記録の状況」と、購読も消す（画面を描き直したあと）
  toast('すべてのデータを消しました');
}

async function confirmWipe() {
  if (!vaultUnlocked()) return;
  const ok = await confirmDialog({
    title: 'すべてのデータを消しますか？',
    message: '会社・返済の記録・家計・ロックの設定がすべて消えます。夜の通知の購読も解除します。元には戻せません。\n（バックアップのファイルがあれば、読み込んで戻せます。ロックの設定は戻りません）',
    okLabel: 'すべて消す',
    danger: true,
  });
  if (ok) await wipeAll();
}

// ---- プランのロックの欄（#view の中。全画面にはしない。下のタブはそのまま見えている） ----

let lockPad = null;
let passkeyAbort = null;
let passkeyBusy = false;
let lockWaitTimer = null;
let skipAutoPasskey = false; // 「ロックする」で閉じた直後は、指紋・顔認証を自動で呼ばない（すぐ開いてしまうため）

const vaultLockShown = () => !!lockPad && !!$('#view .vault-lock');

/** プランのロックの欄を出す。プランのタブを押した直後に、指紋・顔認証を呼ぶ */
function showVaultLock() {
  if (vaultLockShown()) return; // もう出している（描き直しで数字キーを作り直さない）
  closeVaultLock();
  document.body.classList.remove('covered');
  const st = lock.info();
  const view = $('#view');
  view.innerHTML = `
    <section class="vault-lock" aria-labelledby="vault-lock-title">
      <div class="lock-inner">
        <div class="lock-icon">${icon('lock')}</div>
        <h2 class="lock-title" id="vault-lock-title">プラン</h2>
        <p class="lock-sub">${st.passkey ? '指紋・顔認証か、パスコードで開きます' : 'パスコードを入れてください'}</p>
        <div class="lock-pad"></div>
        <button type="button" class="link-btn lock-forgot" data-lock-action="forgot">パスコードを忘れたとき</button>
      </div>
    </section>`;
  lockPad = createPinPad({
    onComplete: async (pin, pad) => {
      const res = await lock.checkPin(pin);
      if (res.ok) unlockVault();
      else if (res.waitMs) startLockWait(res.waitMs);
      else pad.error('パスコードが違います');
    },
    leftKey: st.passkey ? { label: '指紋・顔認証で開く', icon: icon('fingerprint'), onPress: () => tryPasskey() } : null,
  });
  $('.lock-pad', view).append(lockPad.el);
  lockPad.attachKeyboard();
  const auto = !skipAutoPasskey;
  skipAutoPasskey = false;
  const wait = lock.waitRemaining();
  if (wait) startLockWait(wait);
  else if (auto && st.passkey && document.visibilityState === 'visible') tryPasskeyAfterPaint();
}

/** ロックの欄を片づける：認証の待ち（passkeyAbort）を止め、数字キーのキーボード受付を外す */
function closeVaultLock() {
  passkeyAbort?.abort();
  clearInterval(lockWaitTimer);
  lockPad?.detachKeyboard();
  lockPad = null;
}

/** 「ロックする」：プランをすぐ閉じる（ロックの欄に戻す） */
function lockVault() {
  if (!lock.isEnabled()) return;
  closeAllDialogs();
  vaultOpen = false;
  skipAutoPasskey = true;
  render();
  window.scrollTo(0, 0);
  toast('プランをロックしました');
}

/**
 * ロックの欄が描かれたら、すぐ指紋・顔認証を呼ぶ（固定の待ち時間は入れない）。
 * 画面にまだフォーカスがないときは、ブラウザが認証を断ることがあるので、フォーカスが来るのを待つ（最大0.3秒）。
 */
function tryPasskeyAfterPaint() {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (!vaultLockShown()) return;
      if (document.hasFocus()) {
        tryPasskey();
        return;
      }
      let called = false;
      const go = () => {
        if (called) return;
        called = true;
        window.removeEventListener('focus', go);
        tryPasskey();
      };
      window.addEventListener('focus', go);
      setTimeout(go, 300);
    }),
  );
}

function startLockWait(ms) {
  if (!lockPad) return;
  clearInterval(lockWaitTimer);
  const until = Date.now() + ms;
  lockPad.reset();
  lockPad.setDisabled(true);
  const tick = () => {
    const left = Math.ceil((until - Date.now()) / 1000);
    if (left <= 0) {
      clearInterval(lockWaitTimer);
      lockPad?.setDisabled(false);
      lockPad?.message('もう一度入れてください');
      return;
    }
    lockPad?.message(`間違いが続いたため、${left}秒待ってください`);
  };
  tick();
  lockWaitTimer = setInterval(tick, 1000);
}

async function tryPasskey() {
  if (passkeyBusy || !vaultLockShown()) return;
  passkeyBusy = true;
  const abort = new AbortController();
  passkeyAbort = abort;
  try {
    const ok = await lock.unlockWithPasskey(abort.signal);
    if (abort.signal.aborted) return; // 家計のタブへ移ったあと
    if (ok) unlockVault();
    else lockPad?.message('指紋・顔認証で確認できませんでした。パスコードを入れてください');
  } catch (e) {
    if (e?.name !== 'NotAllowedError' && e?.name !== 'AbortError') lockPad?.message(lock.describeError(e));
  } finally {
    passkeyBusy = false;
    if (passkeyAbort === abort) passkeyAbort = null;
  }
}

/** 解除した：アプリが終了するまで開いたまま（メモリだけ）。プランの最後の小タブを開く */
function unlockVault() {
  vaultOpen = true;
  closeVaultLock();
  if (ui.tab === 'vault') {
    render();
    window.scrollTo(0, 0);
  }
}

async function forgotPin() {
  const ok = await confirmDialog({
    title: 'パスコードを忘れたとき',
    message:
      'パスコードを確かめる方法はありません。\nすべてのデータを消して、最初からやり直すことはできます。バックアップのファイルがあれば、やり直したあとに読み込んで元に戻せます。',
    okLabel: 'すべて消してやり直す',
    danger: true,
  });
  if (!ok) return;
  const ok2 = await confirmDialog({
    title: '本当に消しますか？',
    message: '会社・返済の記録・家計が、すべて消えます。元には戻せません。',
    okLabel: '消す',
    danger: true,
  });
  if (ok2) await wipeAll();
}

// =====================================================================
// 操作の受け付け
// =====================================================================

async function onClick(e) {
  const t = e.target;
  const lockBtn = t.closest('[data-lock-action]');
  if (lockBtn) {
    if (lockBtn.dataset.lockAction === 'forgot' && vaultLockShown()) forgotPin();
    return;
  }

  const tab = t.closest('.tabbar [data-tab]');
  if (tab) {
    switchTab(tab.dataset.tab);
    return;
  }
  const vtab = t.closest('[data-vtab]');
  if (vtab) {
    switchVaultTab(vtab.dataset.vtab);
    return;
  }
  const go = t.closest('[data-goto]');
  if (go) {
    closeSheet();
    goTo(go.dataset.goto);
    return;
  }
  const btn = t.closest('[data-action]');
  // 家計の操作（b- で始まる）と、ロックに関係のない操作は、いつでも受け付ける
  if (btn?.dataset.action.startsWith('b-')) {
    budgetView.onAction(btn);
    return;
  }
  if (btn && ALWAYS_ACTIONS.has(btn.dataset.action)) {
    await onCommonAction(btn);
    return;
  }
  // ここから下はプランの操作（会社・返済の記録・提案・h- で始まるもの・ロック・バックアップ・すべて消す）。プランを開ける状態のときだけ
  if (!vaultUnlocked()) return;
  const rtype = t.closest('[data-rtype]');
  if (rtype) {
    const form = $('#record-form');
    form.dataset.type = rtype.dataset.rtype;
    for (const b of $$('[data-rtype]', form)) b.setAttribute('aria-pressed', String(b === rtype));
    fillRecordDefaults();
    return;
  }
  if (!btn) return;
  if (btn.dataset.action.startsWith('h-') && (habitView.onAction(btn) || bonusView.onAction(btn))) return; // 借り直し・ボーナス・解約の操作
  const id = btn.dataset.id;
  switch (btn.dataset.action) {
    case 'add-debt':
      openDebtForm();
      break;
    case 'edit-debt':
      openDebtForm(id);
      break;
    case 'delete-debt':
      deleteDebt(id);
      break;
    case 'add-record':
      openRecordForm(id);
      break;
    case 'bulk-record':
      openBulkForm();
      break;
    case 'delete-record':
      deleteRecord(id);
      break;
    case 'record-lump':
      recordLump();
      break;
    case 'scenario':
      ui.scenario = btn.dataset.key;
      ui.scheduleLimit = 12;
      renderScenarioDetail();
      break;
    case 'show-more':
      ui.scheduleLimit += 24;
      renderScenarioDetail();
      break;
    case 'vault-lock':
      lockVault();
      break;
    case 'lock-setup':
      setupLock();
      break;
    case 'pin-change':
      changePin();
      break;
    case 'lock-off':
      turnOffLock();
      break;
    case 'passkey-add':
      await addPasskey();
      await refreshSettings();
      break;
    case 'passkey-remove':
      removePasskey();
      break;
    case 'export':
      exportBackup();
      break;
    case 'import':
      $('#import-file').click();
      break;
    case 'drive-connect':
      driveConnect();
      break;
    case 'drive-disconnect':
      driveDisconnect();
      break;
    case 'wipe':
      confirmWipe();
      break;
    default:
      break;
  }
}

// ロックに関係なく、いつでも受け付ける操作（設定を開く・閉じる・夜の通知・ホーム画面に追加）
// Drive から戻す（drive-restore・drive-restore-pick）は、データが空のときは家計側の画面から使うので、ここで受けて中で確かめる（canDriveRestore）。
// Drive に保存（drive-save）は、家計の「今月」にも出る。保存は画面に何も出さないので、ロック中でも受け付ける
const ALWAYS_ACTIONS = new Set(['open-settings', 'close-sheet', 'nt-on', 'nt-copy', 'nt-test', 'nt-off', 'install', 'dismiss-install', 'drive-restore', 'drive-restore-pick', 'drive-restore-dismiss', 'drive-save']);

async function onCommonAction(btn) {
  switch (btn.dataset.action) {
    case 'open-settings':
      openSettings();
      break;
    case 'close-sheet':
      closeSheet();
      break;
    case 'nt-on':
      await turnOnNotify();
      break;
    case 'nt-copy':
      await copySubscription();
      break;
    case 'nt-test':
      await testNotify();
      break;
    case 'nt-off':
      await turnOffNotify();
      break;
    case 'drive-restore':
      await openDriveRestore();
      break;
    case 'drive-restore-pick':
      await pickDriveRestore(btn.dataset.id, btn.dataset.date);
      break;
    case 'drive-save':
      driveSaveNow();
      break;
    case 'drive-restore-dismiss':
      setFlag('drive-restore-dismissed');
      render();
      break;
    case 'install': {
      const ev = ui.installPrompt;
      if (!ev) break;
      ui.installPrompt = null;
      ev.prompt();
      try {
        await ev.userChoice;
      } catch {
        /* 何もしない */
      }
      if (settingsOpen()) refreshSettings();
      else render();
      break;
    }
    case 'dismiss-install':
      setFlag('install-dismissed');
      render();
      break;
    default:
      break;
  }
}

function onSubmit(e) {
  const form = e.target;
  if (!(form instanceof HTMLFormElement)) return;
  e.preventDefault();
  if (budgetView.onSubmit(form)) return; // 家計のフォームは、いつでも
  if (!vaultUnlocked()) return; // ここから下はプランのフォーム
  if (form.id === 'debt-form') submitDebtForm(form);
  else if (form.id === 'record-form') submitRecordForm(form);
  else if (form.id === 'bulk-form') submitBulkForm(form);
  else if (habitView.onSubmit(form) || bonusView.onSubmit(form)) return;
}

function onPlanInput(input) {
  if (!vaultUnlocked()) return;
  const v = parseYen(input.value);
  if (v !== null && Number.isNaN(v)) {
    setError(input.id, '数字で入れてください（例：50000 または 5万）');
    return;
  }
  setError(input.id, '');
  if (input.id === 'plan-lump') data.plan.lumpSum = v ?? 0;
  else data.plan.monthlyExtra = v ?? 0;
  persist();
  renderPlanResult();
}

function onInput(e) {
  const t = e.target;
  if (budgetView.onInput(t)) return; // 家計の入力欄は、いつでも
  if (!vaultUnlocked()) return; // ここから下はプランの入力欄
  if (t.id === 'plan-lump' || t.id === 'plan-extra') onPlanInput(t);
  else if (t.closest('#debt-form')) updateDebtPreview();
  else if (t.closest('#record-form')) {
    if (t.id === 'r-amount') t.form.dataset.amountDirty = '1';
    if (t.id === 'r-interest') t.form.dataset.interestDirty = '1';
    updateRecordPreview();
  } else if (habitView.onInput(t) || bonusView.onInput(t)) return;
}

function onChange(e) {
  const t = e.target;
  if (isBudgetTab(ui.tab) && budgetView.onChange(t)) return; // 家計の入力欄は、いつでも
  if (!vaultUnlocked()) return; // ここから下はプランの入力欄・バックアップの読み込み
  if (habitView.onChange(t) || bonusView.onChange(t)) return;
  if (t.id === 'record-filter') {
    ui.recordFilter = t.value;
    render();
  } else if (t.id === 'r-debt') {
    fillRecordDefaults();
  } else if (t.id === 'import-file') {
    const file = t.files?.[0];
    t.value = '';
    if (file) importBackup(file);
  }
}

/** 金額の欄から離れたら「12,000」の形にそろえる */
function onFocusOut(e) {
  const t = e.target;
  if (t.matches?.('input[data-yen]')) t.value = yenInputValue(t.value);
  bonusView.onFocusOut(t);
}

/**
 * アプリの切り替え画面（最近使ったアプリ）に中身を映さない：プランを開いているときだけ（家計を開いているときは隠さない）。
 * 離れても再ロックはしない（解除はアプリが終了するまで。設計書「2」の5）
 */
/**
 * アプリの切り替え画面（最近使ったアプリ）に、プランの中身を映さない（body.covered）。
 * Android は、visibilitychange（hidden）より先に切り替え画面の絵を撮ることがある（Pixel 9 で、hidden だけでは映った。2026-12-15）。
 * そのため、ウィンドウがフォーカスを失った時点（blur）でも隠す。通知を引き下ろしたときなども隠れるが、戻れば（focus・visible）見える。
 */
function coverVault() {
  if (lock.isEnabled() && vaultOpen && ui.tab === 'vault') document.body.classList.add('covered');
}

function uncoverVault() {
  document.body.classList.remove('covered');
}

function onVisibility() {
  if (document.visibilityState === 'hidden') coverVault();
  else {
    uncoverVault();
    onResumeDrive(); // 画面に戻ったとき：今日の Drive の保存がまだなら（1日1回）
  }
}

function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('service worker', e));
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) toast('新しいバージョンになりました。次に開いたときから使えます');
  });
  // 夜の通知を押したとき、開いているアプリに sw.js から届く：家計の「今月」へ（ロックはないので、すぐ）
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type !== 'kanzai-open' || e.data.target !== 'spend') return;
    openMessageAt = Date.now();
    launchTarget = 'spend';
    closeAllDialogs();
    render();
    window.scrollTo(0, 0);
  });
  navigator.serviceWorker.startMessages();
}

function init() {
  for (const el of $$('[data-icon]')) el.innerHTML = icon(el.dataset.icon);
  setupDialogs();
  document.addEventListener('click', onClick);
  document.addEventListener('submit', onSubmit);
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);
  document.addEventListener('focusout', onFocusOut);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('blur', coverVault);
  window.addEventListener('pagehide', coverVault);
  window.addEventListener('focus', () => {
    if (document.visibilityState === 'visible') uncoverVault();
  });
  window.addEventListener(
    'resize',
    debounce(() => {
      if (ui.tab === 'vault') {
        if (ui.vtab === 'forecast' && vaultUnlocked()) drawForecastChart();
      } else budgetView.afterRender();
    }, 150),
  );
  // 「ホーム画面に追加」の案内はプランのホームにある
  const onVaultHome = () => ui.tab === 'vault' && ui.vtab === 'home' && vaultUnlocked();
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    ui.installPrompt = e;
    if (onVaultHome()) render();
  });
  window.addEventListener('appinstalled', () => {
    ui.installPrompt = null;
    if (onVaultHome()) render();
  });
  registerServiceWorker();
  notify.writeFlags(data); // 日付が変わっていても、開いたときに今日の状況にしておく
  budgetView.closePeriods(); // 閉じている間に終わった期間の結果を確定する

  // 認可から戻って保存する途中は、「Drive に保存」のカードを出さない
  drivePending = !!driveReturn?.ok && driveReturn.intent !== 'restore' && !drive.isEmptyData(data);
  // 起動はいつも家計側で、ロックなし（プランは、押したときにロックの欄を出す）
  $('#app').hidden = false;
  render();
  window.addEventListener('online', () => ui.tab === 'month' && !anyDialogOpen() && render());
  window.addEventListener('offline', () => ui.tab === 'month' && !anyDialogOpen() && render());
  if (driveReturn) finishDriveReturn(driveReturn);
  else if (!launchedForSpend && canAutoDrive()) autoDriveStart(); // その日はじめて開いたとき：ボタンなしで自動で Google へ（戻ったら保存）
}

init();
