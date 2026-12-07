// 借り直しの記録・「借り直しなし ○日連続」・後払いの名前の設定の画面
//
// 計算は js/habit.js（streakOf・milestoneOf・loanImpact・laterImpact・defaultDueDate・borrowedDebt・revertedDebt）と
// js/budget.js を呼ぶだけにして、ここには書かない（ここにあるのは、表示用の整形と、入力の読み取りだけ）。
// 画面の作り方は app.js と同じ：data-action は "h-" で始める（app.js の onClick・onSubmit・onInput・onChange から呼ばれる）、
// ユーザーの文字は必ず esc() でエスケープする、入力シートの Enter は calmEnter、入力欄に autofocus は付けない。
// 設計は docs/habit-design.md の「3.2」「3.3」。

import { esc, num, yen, parseYen, todayISO, dayText } from './format.js';
import { isValidISO, parseISO } from './dates.js';
import { isBudgetEmpty } from './budget.js';
import { borrowedDebt, defaultDueDate, laterImpact, loanImpact, milestoneOf, revertedDebt, streakOf } from './habit.js';
import { BUDGET_LIMITS, HABIT_LIMITS, cascadeDeleteBorrow, uid } from './storage.js';
import { icon } from './icons.js';
import { calmEnter, closeSheet, confirmDialog, openSheet, setError, sheetHead, toast, yenField } from './ui.js';

const OTHER = '__other'; // 後払いの名前の選択肢「ほかの名前」

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const nowISO = () => new Date().toISOString();
const md = (iso) => {
  const p = parseISO(iso);
  return `${p.m}月${p.d}日`;
};
const mdy = (iso) => {
  const p = parseISO(iso);
  return `${p.y}年${p.m}月${p.d}日`;
};
const money = (n) => `${n < 0 ? '−' : ''}${num(Math.abs(n))}`; // マイナスは「−」で表す
const ymText = (p) => (p ? `${p.y}年${p.m}月` : null);

/** 後払いの「支払う日」の表示（0＝月末） */
const payDayText = (d) => (d === 0 ? '毎月 月末' : `毎月 ${d}日`);

/**
 * @param {object} deps
 * @param {() => object} deps.getData
 * @param {(opts?: {touch?: boolean}) => boolean} deps.persist   保存（app.js の persist）
 * @param {() => void} deps.rerender
 * @param {() => void} deps.reopenSettings   設定の画面を開き直す（設定から開いたシートを閉じたあと）
 */
export function createHabitView({ getData, persist, rerender, reopenSettings }) {
  // =====================================================================
  // 借り直しなし ○日連続
  // =====================================================================

  /**
   * 連続日数の表示。kind＝'home'（ホームの一番上のカード。「借り直しを記録」ボタンつき）／'line'（家計「今月」の今日のカードの中の1行）
   * 数え始めていないとき（since がない・今日が数え始めより前）は、ホームはボタンだけ、1行は出さない。
   */
  function streakHtml(kind = 'home') {
    const data = getData();
    const s = streakOf(data, todayISO());
    let text = '';
    let tone = 'is-good';
    let ic = 'check';
    if (s.started) {
      if (s.borrowedToday) {
        text = `今日は借り直しがありました。明日からまた数えます<span class="hb-best">（最長 ${s.longest}日）</span>`;
        tone = 'is-zero';
        ic = 'info';
      } else {
        text = `借り直しなし <strong>${s.days}日</strong>連続<span class="hb-best">（最長 ${s.longest}日）</span>`;
      }
    }
    if (kind === 'line') {
      return s.started ? `<div class="hb-streak hb-streak-line ${tone}" id="hb-streak" role="status">${icon(ic)}<span class="hb-streak-text">${text}</span></div>` : '';
    }
    return `
    <section class="card hb-streak ${s.started ? tone : ''}" id="hb-streak">
      ${s.started ? `<div class="hb-streak-main">${icon(ic)}<span class="hb-streak-text">${text}</span></div>` : '<div class="hb-streak-main hb-streak-quiet">借り直したときは、ここから記録できます</div>'}
      <button type="button" class="btn btn-sm" data-action="h-borrow-add">${icon('plus')}借り直しを記録</button>
    </section>`;
  }

  /**
   * 節目（7・30・60・100・180・365日）のお祝い。描き直すたびに呼ぶ。どこまで祝ったかは data.habit.celebrated に保存するので、1回だけ。
   * 連続がお祝い済みの日数より短くなったら（途中でリセット）、お祝い済みを 0 に戻す。
   */
  function tick() {
    const data = getData();
    const s = streakOf(data, todayISO());
    if (!s.started) return;
    const m = milestoneOf(s.days, data.habit.celebrated);
    if (m.celebrated === data.habit.celebrated) return;
    data.habit.celebrated = m.celebrated;
    persist({ touch: false });
    if (m.due) toast(`借り直しなし ${m.due}日連続です。おめでとうございます！`, 5000);
  }

  // =====================================================================
  // 記録タブの一覧
  // =====================================================================

  const debtOf = (id) => getData().debts.find((d) => d.id === id);

  /** 記録の一覧に並べる1行（借入・後払い）。返済の行（app.js）と同じ時系列に並ぶ。色だけに頼らず、「＋」の印と「借入」「後払い」の文字を付ける */
  function borrowItemHtml(b) {
    const loan = b.kind === 'loan';
    const name = loan ? (debtOf(b.debtId)?.name ?? '（削除した会社）') : b.source;
    const parts = [];
    if (!loan) parts.push(`支払う日 ${md(b.dueDate)}${b.payWith === 'bonus' ? '（ボーナスから払う）' : ''}`);
    if (b.memo) parts.push(b.memo);
    return `
    <li class="rec hb-rec">
      <div class="rec-main">
        <span class="rec-date">${dayText(b.date)}</span>
        <span class="rec-name">${esc(name)}</span>
        <span class="tag hb-tag">${icon('plus')}${loan ? '借入' : '後払い'}</span>
        <span class="rec-amt hb-amt">＋${yen(b.amount)}</span>
      </div>
      ${parts.length ? `<div class="rec-sub">${esc(parts.join('・'))}</div>` : ''}
      <div class="hb-rec-tools">
        <button type="button" class="icon-btn" data-action="h-borrow-edit" data-id="${esc(b.id)}" aria-label="この借り直しの記録を編集">${icon('edit')}</button>
        <button type="button" class="icon-btn rec-del" data-action="h-borrow-delete" data-id="${esc(b.id)}" aria-label="この借り直しの記録を削除">${icon('trash')}</button>
      </div>
    </li>`;
  }

  /** 月ごとの見出しに足す、借り直しの件数と合計（なければ空） */
  function borrowTotalText(list) {
    if (!list.length) return '';
    return `<span class="nobr">借り直し ${list.length}件（＋${yen(list.reduce((s, b) => s + b.amount, 0))}）</span>`;
  }

  // =====================================================================
  // 借り直しの記録シート
  // =====================================================================

  const eligibleDebts = () => getData().debts.filter((d) => !d.closedAt); // 解約済みの会社は出さない

  const dateField = (id, label, value, extra = '') => `
    <label class="field">
      <span class="field-label">${label}</span>
      <input class="input input-text" type="date" id="${id}" value="${esc(value)}" ${extra}>
      <span class="field-error" id="${id}-err"></span>
    </label>`;

  function openBorrowForm(id) {
    const data = getData();
    const b = id ? data.borrows.find((x) => x.id === id) : null;
    if (id && !b) return;
    if (!b && data.borrows.length >= HABIT_LIMITS.borrows) {
      toast(`借り直しの記録は${num(HABIT_LIMITS.borrows)}件までです。古い記録を消してください`);
      return;
    }
    const today = todayISO();
    const debts = eligibleDebts();
    const kind = b ? b.kind : debts.length ? 'loan' : 'later';
    const sources = data.habit.laterSources;
    const known = b && b.kind === 'later' ? sources.find((s) => s.name === b.source) : null;
    const sourceValue = b && b.kind === 'later' ? (known ? known.id : OTHER) : (sources[0]?.id ?? OTHER);
    const date = b?.date ?? today;
    const dueDate = b?.dueDate ?? defaultDueDate(data, sourceValue === OTHER ? '' : sourceValue, date);

    const kindToggle = b
      ? ''
      : `
      <div class="field">
        <span class="field-label">種類</span>
        <div class="segmented" role="group" aria-label="種類">
          <button type="button" data-action="h-borrow-kind" data-v="loan" aria-pressed="${kind === 'loan'}" ${debts.length ? '' : 'disabled'}>借入</button>
          <button type="button" data-action="h-borrow-kind" data-v="later" aria-pressed="${kind === 'later'}">後払い</button>
        </div>
      </div>`;

    const debtOptions = debts
      .map((d) => `<option value="${esc(d.id)}" ${b?.debtId === d.id ? 'selected' : ''}>${esc(d.name)}（${d.balance > 0 ? `残高 ${yen(d.balance)}` : '完済済み'}）</option>`)
      .join('');
    const loanField = b
      ? `<div class="field"><span class="field-label">会社</span><p class="hb-fixed">${esc(debtOf(b.debtId)?.name ?? '（削除した会社）')}<small>会社を変えるときは、この記録を削除して、記録し直してください。</small></p></div>`
      : `<label class="field"><span class="field-label">借りた会社</span><select class="input" id="hb-debt">${debtOptions}</select></label>`;

    const sourceOptions = [...sources.map((s) => `<option value="${esc(s.id)}" ${s.id === sourceValue ? 'selected' : ''}>${esc(s.name)}</option>`), `<option value="${OTHER}" ${sourceValue === OTHER ? 'selected' : ''}>ほかの名前（入力する）</option>`].join('');

    openSheet(`
    ${sheetHead(b ? '借り直しの記録を編集' : '借り直しを記録')}
    <form id="h-borrow-form" class="hform" novalidate data-id="${esc(id || '')}" data-kind="${kind}" ${b ? 'data-due-dirty="1"' : ''}>
      ${kindToggle}
      <div data-hb-kind="loan" ${kind === 'loan' ? '' : 'hidden'}>${loanField}</div>
      <div data-hb-kind="later" ${kind === 'later' ? '' : 'hidden'}>
        <label class="field"><span class="field-label">後払いの名前</span><select class="input" id="hb-source">${sourceOptions}</select></label>
        <label class="field" id="hb-other-wrap" ${sourceValue === OTHER ? '' : 'hidden'}>
          <span class="field-label">名前</span>
          <input class="input input-text" id="hb-other" maxlength="${HABIT_LIMITS.sourceLen}" autocomplete="off" enterkeyhint="done" placeholder="例：後払いサービスA" value="${esc(b && !known ? b.source : '')}">
          <span class="field-error" id="hb-other-err"></span>
        </label>
      </div>
      ${dateField('hb-date', '<span data-hb-kind="loan">借りた日</span><span data-hb-kind="later" hidden>買った日</span>', date, `max="${today}"`)}
      ${yenField('hb-amount', '金額', b ? num(b.amount) : '')}
      <div data-hb-kind="later" ${kind === 'later' ? '' : 'hidden'}>
        ${dateField('hb-due', '支払う日', dueDate)}
        <p class="hint hb-due-hint" id="hb-due-hint"></p>
      </div>
      <label class="field">
        <span class="field-label">メモ（任意）</span>
        <input class="input input-text" id="hb-memo" maxlength="${BUDGET_LIMITS.memoLen}" autocomplete="off" enterkeyhint="done" value="${esc(b?.memo ?? '')}">
        <span class="field-error" id="hb-memo-err"></span>
      </label>
      <p class="hint" data-hb-kind="loan" ${kind === 'loan' ? '' : 'hidden'}>借りたお金そのものは、家計の収入にも出費にも入れません。借りたお金で払ったものは、いつもどおり出費として記録してください。</p>
      <p class="hint" data-hb-kind="later" ${kind === 'later' ? '' : 'hidden'}>買ったものは、出費として記録しません。支払う日を含む期間の固定費に、自動で入ります。</p>
      <button type="submit" class="btn btn-primary btn-block">${b ? '保存する' : '確認する'}</button>
      ${b ? `<button type="button" class="btn btn-danger btn-block mt-12" data-action="h-borrow-delete" data-id="${esc(b.id)}">${icon('trash')}この記録を削除</button>` : '<p class="hint">「確認する」を押すと、記録する前に、返し方への影響を見られます。</p>'}
    </form>`);
    const form = $('#h-borrow-form');
    calmEnter(form);
    syncKind(form);
  }

  /** 種類（借入／後払い）に合わせて、項目を出し入れする */
  function syncKind(form) {
    for (const el of $$('[data-hb-kind]', form)) el.hidden = el.dataset.hbKind !== form.dataset.kind;
    $('#hb-other-wrap', form).hidden = form.dataset.kind !== 'later' || $('#hb-source').value !== OTHER;
    refreshDue(form);
  }

  /** 支払う日の初期値：買った日の翌月の、その名前に決めた支払う日。手で直したあとは変えない */
  function refreshDue(form) {
    if (form.dataset.kind !== 'later') return;
    const date = $('#hb-date').value;
    if (!form.dataset.dueDirty && isValidISO(date)) {
      const src = $('#hb-source').value;
      $('#hb-due').value = defaultDueDate(getData(), src === OTHER ? '' : src, date);
    }
    const due = $('#hb-due').value;
    $('#hb-due-hint').textContent = isValidISO(due) ? `支払う日は ${mdy(due)} です。${form.dataset.dueDirty ? '' : '（買った日の翌月。設定で、名前ごとの支払う日を決められます）'}` : '';
  }

  /** フォームの値と、エラー */
  function readBorrowForm(form) {
    const kind = form.dataset.kind;
    const errors = {};
    const today = todayISO();
    const date = $('#hb-date').value;
    if (!isValidISO(date)) errors['hb-date'] = '日付を選んでください';
    else if (date > today) errors['hb-date'] = '今日より後の日付にはできません';
    const amount = parseYen($('#hb-amount').value);
    if (amount === null) errors['hb-amount'] = '金額を入れてください';
    else if (Number.isNaN(amount)) errors['hb-amount'] = '数字で入れてください（例：50000 または 5万）';
    else if (amount < 1) errors['hb-amount'] = '1円以上にしてください';
    else if (amount > BUDGET_LIMITS.yen) errors['hb-amount'] = `大きすぎます（${num(BUDGET_LIMITS.yen)}円まで）`;
    const memo = $('#hb-memo').value.trim().slice(0, BUDGET_LIMITS.memoLen);
    const v = { kind, date, amount, memo, debtId: null, source: '', dueDate: null };
    if (kind === 'loan') {
      v.debtId = form.dataset.id ? getData().borrows.find((x) => x.id === form.dataset.id)?.debtId : $('#hb-debt')?.value;
      if (!v.debtId || !debtOf(v.debtId)) errors['hb-debt'] = '会社を選んでください';
    } else {
      const sel = $('#hb-source').value;
      v.source = sel === OTHER ? $('#hb-other').value.trim() : (getData().habit.laterSources.find((s) => s.id === sel)?.name ?? '');
      if (!v.source) errors['hb-other'] = '名前を入れてください';
      v.dueDate = $('#hb-due').value;
      if (!isValidISO(v.dueDate)) errors['hb-due'] = '支払う日を選んでください';
      else if (isValidISO(date) && v.dueDate < date) errors['hb-due'] = '買った日より前にはできません';
    }
    return { v, errors };
  }

  const ERROR_IDS = ['hb-debt', 'hb-date', 'hb-amount', 'hb-other', 'hb-due'];

  function showBorrowErrors(form, errors) {
    for (const id of ERROR_IDS) setError(id, errors[id]);
  }

  // ---- 記録の前の確認ダイアログ（影響を見せる。責めない言葉） ----

  /** 借り直しなしの連続への影響の一言 */
  function streakSentence(data, date) {
    const today = todayISO();
    const before = streakOf(data, today);
    if (!before.started) return '';
    if (date < before.since) return `数え始めの日（${md(before.since)}）より前の日付なので、連続日数は変わりません。`;
    const after = streakOf({ ...data, borrows: [...data.borrows, { date }] }, today);
    if (after.days === before.days && after.longest === before.longest) return '連続日数は変わりません。';
    // 今日借りると、今日は借り直しのない日に数えないので、いまの連続は昨日までの日数（最長もその分だけ短くなりうる）として残る
    if (date === today) return `借り直しなしの連続は、今日から数え直しになります（これまでの最長 ${after.longest}日は残ります）。`;
    // 数え始めのあとの過去の日付：その日で連続が切れる。真ん中に入ると、最長も短くなることがある
    const longest = after.longest === before.longest ? `これまでの最長 ${before.longest}日は残ります。` : `最長も ${before.longest}日 → ${after.longest}日になります。`;
    return `借り直しなしの連続は、${before.days}日 → ${after.days}日になります。${longest}`;
  }

  const payoffText = (s) => (!s.finished ? '50年以内に完済できません' : s.payoff ? ymText(s.payoff) : '完済済み');
  const listRow = (label, value) => `<li>${label.startsWith('<span') ? label : `<span>${label}</span>`}<strong>${value}</strong></li>`;

  function loanImpactHtml(v) {
    const data = getData();
    const imp = loanImpact(data, v.debtId, v.amount, todayISO());
    const d = debtOf(v.debtId);
    const rows = [listRow(`<span class="hb-wrap">${esc(d.name)} の残高</span>`, `${yen(imp.balanceBefore)} → ${yen(imp.balanceAfter)}`)];
    if (imp.reopened) rows.push(listRow('完済していた会社', '返済中に戻ります'));
    const when = `${payoffText(imp.before)} → ${payoffText(imp.after)}`;
    let whenNote = '';
    if (imp.monthsDiff !== null) whenNote = imp.monthsDiff > 0 ? `（${imp.monthsDiff}か月のびます）` : imp.monthsDiff < 0 ? `（毎月の返済が増える前提で、${-imp.monthsDiff}か月早まります）` : '（月数は変わりません）';
    rows.push(listRow('完済の見込み', `${when}${whenNote}`));
    if (imp.before.monthlyPayment !== imp.after.monthlyPayment) rows.push(listRow('毎月の返済の合計', `${yen(imp.before.monthlyPayment)} → ${yen(imp.after.monthlyPayment)}`));
    if (imp.interestDiff !== null) rows.push(listRow('利息の合計', imp.interestDiff > 0 ? `＋${yen(imp.interestDiff)}` : imp.interestDiff < 0 ? `−${yen(-imp.interestDiff)}` : '変わりません'));
    return `<ul class="modal-list hb-impact">${rows.join('')}</ul>`;
  }

  function laterImpactHtml(v) {
    const data = getData();
    const imp = laterImpact(data, { amount: v.amount, dueDate: v.dueDate, payWith: 'budget' });
    const range = `${md(imp.period.start)}〜${md(imp.period.end)}`;
    if (isBudgetEmpty(data.budget)) {
      return `<p class="modal-text">${md(v.dueDate)}に ${yen(v.amount)} を払う予定として記録します。家計に収入や固定費がまだ入っていないので、自由に使える額への影響は出していません。</p>`;
    }
    if (imp.settled) {
      return `<p class="modal-text">${md(v.dueDate)}（支払う日）を含む期間（${range}）は、すでに確定しているので、自由に使える額は変わりません。</p>`;
    }
    const neg = imp.after < 0 ? ' マイナスになる見込みです。' : '';
    return `<p class="modal-text">${md(v.dueDate)}（支払う日）を含む期間（${range}）の、自由に使える額が <strong>${yen(imp.diff)}</strong> 減ります（${money(imp.before)}円 → ${money(imp.after)}円）。${neg}</p>`;
  }

  async function confirmImpact(v) {
    const data = getData();
    const body = v.kind === 'loan' ? loanImpactHtml(v) : laterImpactHtml(v);
    const sentence = streakSentence(data, v.date);
    return confirmDialog({
      title: '記録しますか？',
      message: '記録するだけで大丈夫です。今の返し方で計算すると、次のようになります。',
      html: `${body}${sentence ? `<p class="modal-text hb-streak-note">${esc(sentence)}</p>` : ''}`,
      okLabel: '記録する',
      cancelLabel: 'やめる',
    });
  }

  // ---- 保存・削除 ----

  async function submitBorrow(form) {
    form.dataset.submitted = '1';
    const { v, errors } = readBorrowForm(form);
    showBorrowErrors(form, errors);
    const first = ERROR_IDS.find((k) => errors[k]);
    if (first) {
      document.getElementById(first)?.focus();
      return;
    }
    const data = getData();
    const id = form.dataset.id;
    const now = nowISO();
    if (id) {
      saveEdit(id, v, now);
      return;
    }
    if (!(await confirmImpact(v))) return;
    if (v.kind === 'loan') {
      const d = debtOf(v.debtId);
      Object.assign(d, borrowedDebt(d, v.amount, now));
    }
    data.borrows.push({ id: uid(), kind: v.kind, debtId: v.debtId, source: v.source, date: v.date, amount: v.amount, memo: v.memo, dueDate: v.dueDate, payWith: 'budget', bonusId: null, createdAt: now, updatedAt: now });
    if (!persist()) return;
    closeSheet();
    rerender();
    toast('記録しました');
  }

  /** 記録の直し（確認ダイアログは出さない）。借入は、金額が変わった分だけ会社の残高も直す */
  function saveEdit(id, v, now) {
    const data = getData();
    const b = data.borrows.find((x) => x.id === id);
    if (!b) return;
    if (b.kind === 'loan') {
      const d = debtOf(b.debtId);
      const delta = v.amount - b.amount;
      if (d && delta > 0) Object.assign(d, borrowedDebt(d, delta, now));
      else if (d && delta < 0) Object.assign(d, revertedDebt(d, -delta, now));
    }
    Object.assign(b, { date: v.date, amount: v.amount, memo: v.memo, updatedAt: now });
    if (b.kind === 'later') Object.assign(b, { source: v.source, dueDate: v.dueDate });
    if (!persist()) return;
    closeSheet();
    rerender();
    toast('保存しました');
  }

  async function deleteBorrow(id) {
    const data = getData();
    const b = data.borrows.find((x) => x.id === id);
    if (!b) return;
    const d = b.kind === 'loan' ? debtOf(b.debtId) : null;
    const name = b.kind === 'loan' ? (d?.name ?? '（削除した会社）') : b.source;
    const restore = d ? `\n削除すると、残高が ${yen(d.balance)} → ${yen(Math.max(0, d.balance - b.amount))} に戻ります。` : '';
    const ok = await confirmDialog({
      title: 'この借り直しの記録を削除しますか？',
      message: `${name}・${b.date.replace(/-/g, '/')}・${yen(b.amount)}${restore}`,
      okLabel: '削除する',
      danger: true,
    });
    if (!ok) return;
    if (d) Object.assign(d, revertedDebt(d, b.amount, nowISO()));
    cascadeDeleteBorrow(data, id);
    if (!persist()) return;
    closeSheet();
    rerender();
    toast('削除しました');
  }

  // =====================================================================
  // 設定：借り直しなしの数え始め・後払いの名前
  // =====================================================================

  function settingsHtml() {
    const data = getData();
    const since = data.habit.since;
    const sources = data.habit.laterSources;
    const rows = sources
      .map(
        (s) => `
      <button type="button" class="brow" data-action="h-source-edit" data-id="${esc(s.id)}">
        <span class="brow-main"><span class="brow-name">${esc(s.name)}</span><span class="brow-sub">支払う日：${payDayText(s.payDay)}</span></span>
        <span class="brow-go">${icon('chevron-right')}</span>
      </button>`,
      )
      .join('');
    return `
    <section class="set-sec" id="hb-settings">
      <h3 class="set-title">${icon('check')}借り直しの記録</h3>
      <div class="set-row"><span>借り直しなしの数え始め</span><strong class="hb-since">${since ? mdy(since) : 'まだありません'}</strong></div>
      <p class="hint">この日より前の借り直しは、連続日数に数えません。</p>
      <button type="button" class="btn btn-block mt-12" data-action="h-since-edit">数え始めの日を変える</button>
      <h4 class="hb-sub">後払いの名前</h4>
      <p class="set-text">キャリア決済・後払いサービス・カードの分割やリボ払いなど。名前ごとに「毎月◯日に払う」を決めておくと、記録のときに、支払う日が自動で入ります（1回払いは、いつもの出費として記録します）。</p>
      <div class="brow-list">${rows || '<p class="empty-text">名前がありません。追加すると、記録のときに選べます。</p>'}</div>
      <button type="button" class="btn btn-block mt-12" data-action="h-source-add" ${sources.length >= HABIT_LIMITS.laterSources ? 'disabled' : ''}>${icon('plus')}名前を追加（${sources.length}/${HABIT_LIMITS.laterSources}）</button>
    </section>`;
  }

  function openSinceForm() {
    const since = getData().habit.since;
    openSheet(`
    ${sheetHead('数え始めの日')}
    <form id="h-since-form" class="hform" novalidate>
      ${dateField('hs-date', '借り直しなしを数え始める日', since ?? todayISO(), `max="${todayISO()}"`)}
      <p class="hint">この日を1日目として数えます。この日より前の借り直しの記録は、連続日数にも最長にも数えません。今日より後の日にはできません。</p>
      <button type="submit" class="btn btn-primary btn-block">保存する</button>
    </form>`);
    calmEnter($('#h-since-form'));
  }

  function submitSince() {
    const date = $('#hs-date').value;
    let err = '';
    if (!isValidISO(date)) err = '日付を選んでください';
    else if (date > todayISO()) err = '今日より後の日にはできません';
    setError('hs-date', err);
    if (err) return;
    getData().habit.since = date;
    if (!persist()) return;
    closeSheet();
    rerender();
    reopenSettings();
    toast('数え始めの日を変えました');
  }

  function openSourceForm(id) {
    const data = getData();
    const s = id ? data.habit.laterSources.find((x) => x.id === id) : null;
    if (id && !s) return;
    if (!s && data.habit.laterSources.length >= HABIT_LIMITS.laterSources) {
      toast(`後払いの名前は${HABIT_LIMITS.laterSources}件までです`);
      return;
    }
    const days = [[0, '月末'], ...Array.from({ length: 31 }, (_, i) => [i + 1, `${i + 1}日`])];
    openSheet(`
    ${sheetHead(s ? '後払いの名前を編集' : '後払いの名前を追加')}
    <form id="h-source-form" class="hform" novalidate data-id="${esc(id || '')}">
      <label class="field">
        <span class="field-label">名前</span>
        <input class="input input-text" id="hn-name" maxlength="${HABIT_LIMITS.sourceLen}" autocomplete="off" enterkeyhint="done" placeholder="例：キャリア決済" value="${esc(s?.name ?? '')}">
        <span class="field-error" id="hn-name-err"></span>
      </label>
      <label class="field">
        <span class="field-label">支払う日（毎月）</span>
        <select class="input" id="hn-day">${days.map(([v, t]) => `<option value="${v}" ${v === (s?.payDay ?? 0) ? 'selected' : ''}>${t}</option>`).join('')}</select>
      </label>
      <p class="hint">記録のとき、「買った日の翌月のこの日」が、支払う日の初期値になります（記録ごとに直せます）。その月にない日は、月末になります。</p>
      <button type="submit" class="btn btn-primary btn-block">${s ? '保存する' : '追加する'}</button>
      ${s ? `<button type="button" class="btn btn-danger btn-block mt-12" data-action="h-source-delete" data-id="${esc(s.id)}">${icon('trash')}この名前を削除</button>` : ''}
    </form>`);
    calmEnter($('#h-source-form'));
  }

  function submitSource(form) {
    const data = getData();
    const name = $('#hn-name').value.trim();
    const payDay = Number($('#hn-day').value);
    const id = form.dataset.id;
    let err = '';
    if (!name) err = '名前を入れてください';
    else if (data.habit.laterSources.some((s) => s.name === name && s.id !== id)) err = '同じ名前がすでにあります';
    setError('hn-name', err);
    if (err) return;
    if (id) {
      const s = data.habit.laterSources.find((x) => x.id === id);
      if (!s) return;
      Object.assign(s, { name, payDay });
    } else {
      if (data.habit.laterSources.length >= HABIT_LIMITS.laterSources) return;
      data.habit.laterSources.push({ id: uid(), name, payDay });
    }
    if (!persist()) return;
    closeSheet();
    reopenSettings();
    toast(id ? '保存しました' : `${name} を追加しました`);
  }

  async function deleteSource(id) {
    const data = getData();
    const s = data.habit.laterSources.find((x) => x.id === id);
    if (!s) return;
    const ok = await confirmDialog({
      title: `${s.name} を削除しますか？`,
      message: 'この名前で記録した後払いは、そのまま残ります。',
      okLabel: '削除する',
      danger: true,
    });
    if (!ok) return;
    data.habit.laterSources = data.habit.laterSources.filter((x) => x.id !== id);
    if (!persist()) return;
    closeSheet();
    reopenSettings();
    toast('削除しました');
  }

  // =====================================================================
  // 操作の受け付け（app.js から呼ばれる）
  // =====================================================================

  /** @returns {boolean} この操作を処理したら true */
  function onAction(btn) {
    const id = btn.dataset.id;
    switch (btn.dataset.action) {
      case 'h-borrow-add':
        openBorrowForm();
        return true;
      case 'h-borrow-edit':
        openBorrowForm(id);
        return true;
      case 'h-borrow-delete':
        deleteBorrow(id);
        return true;
      case 'h-borrow-kind': {
        const form = btn.closest('form');
        if (btn.disabled) return true;
        for (const b of $$('[data-action="h-borrow-kind"]', form)) b.setAttribute('aria-pressed', String(b === btn));
        form.dataset.kind = btn.dataset.v;
        syncKind(form);
        return true;
      }
      case 'h-since-edit':
        openSinceForm();
        return true;
      case 'h-source-add':
        openSourceForm();
        return true;
      case 'h-source-edit':
        openSourceForm(id);
        return true;
      case 'h-source-delete':
        deleteSource(id);
        return true;
      default:
        return false;
    }
  }

  /** @returns {boolean} 借り直しのフォームなら true */
  function onSubmit(form) {
    if (form.id === 'h-borrow-form') submitBorrow(form);
    else if (form.id === 'h-since-form') submitSince();
    else if (form.id === 'h-source-form') submitSource(form);
    else return false;
    return true;
  }

  /** 入力・選択のたびに呼ばれる。@returns {boolean} 借り直しのフォームの入力欄なら true */
  function onInput(t) {
    const form = t.closest?.('#h-borrow-form');
    if (!form) return false;
    if (t.id === 'hb-due') form.dataset.dueDirty = '1';
    if (t.id === 'hb-source') $('#hb-other-wrap', form).hidden = form.dataset.kind !== 'later' || t.value !== OTHER;
    refreshDue(form);
    if (form.dataset.submitted) showBorrowErrors(form, readBorrowForm(form).errors);
    return true;
  }

  return { streakHtml, tick, borrowItemHtml, borrowTotalText, settingsHtml, onAction, onSubmit, onInput, onChange: onInput };
}
