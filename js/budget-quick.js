// 家計タブ「今月」の1タップ記録と、記録し忘れのお知らせ（アプリの中）
//
// 計算は js/habit.js（quickCounts・recordStatus）を呼ぶだけにして、ここには書かない。
// 画面の作り方は budget-spends.js と同じ：data-action は "b-" で始める、ユーザーの文字は必ず esc() でエスケープする、
// 家計のデータを変えたら必ず commit() を通す（確定した期間の履歴の同期も、commit の中で動く）。
// budget-view.js が createQuickView() を呼び、budget-spends.js の今日のカードに組み込む。
// 設計は docs/habit-design.md の「3.1」と「3.6」。

import { esc, num, todayISO, yen } from './format.js';
import { periodOf, SPEND_CATEGORIES } from './budget.js';
import { quickCounts, recordStatus } from './habit.js';
import { BUDGET_LIMITS, HABIT_LIMITS, getPref, setPref, uid } from './storage.js';
import { icon } from './icons.js';
import { confirmDialog, openSheet, sheetHead, toast, yenField } from './ui.js';

const UNDO_MS = 5000; // 取り消せる時間
const ASK_PREF = 'ask-dismissed'; // 昨日のカードを閉じた日（prefs。データには入れない）

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** 0円の日に足す（日付順・重複なし・上限を超えたら古い方を捨てる） */
function addZeroDay(budget, date) {
  if (budget.zeroDays.includes(date)) return;
  budget.zeroDays.push(date);
  budget.zeroDays.sort();
  if (budget.zeroDays.length > HABIT_LIMITS.zeroDays) budget.zeroDays = budget.zeroDays.slice(-HABIT_LIMITS.zeroDays);
}

/**
 * @param {object} deps
 * @param {() => object} deps.getData
 * @param {() => object} deps.currentPeriod    今見ている期間
 * @param {(message?: string, opts?: object) => boolean} deps.commit   家計のデータの保存（opts.toast＝お知らせのボタンなど）
 * @param {() => void} deps.rerender
 * @param {(prefill?: {date?: string, memo?: string, category?: string}) => void} deps.openSpend   出費の記録シートを開く
 * @param {object} deps.kit   budget-view.js と共有する表示の部品
 */
export function createQuickView({ getData, currentPeriod, commit, rerender, openSpend, kit }) {
  const { readYen, md, textField, refreshForm, calmEnter } = kit;

  const nowISO = () => new Date().toISOString();
  const status = () => recordStatus(getData(), todayISO(), { dismissed: getPref(ASK_PREF), hour: new Date().getHours() });

  // =====================================================================
  // 昨日の出費は？（今日のカードの上）
  // =====================================================================

  /** 昨日の記録がなく、まだ閉じていないときのカード。今日が見ている期間に入っているときだけ出す */
  function askHtml() {
    const y = status().yesterday;
    if (!y.ask || periodOf(getData().budget.settings, todayISO()).key !== currentPeriod().key) return '';
    return `
    <section class="card qk-ask" id="qk-ask" aria-label="昨日の記録">
      <h2 class="card-title">昨日（${md(y.date)}）の出費は？</h2>
      <p class="card-sub">記録がありません。覚えている分だけで大丈夫です。</p>
      <div class="qk-ask-btns">
        <button type="button" class="btn btn-primary" data-action="b-ask-record" data-date="${esc(y.date)}">記録する</button>
        <button type="button" class="btn" data-action="b-ask-zero" data-date="${esc(y.date)}">0円だった</button>
        <button type="button" class="btn btn-ghost" data-action="b-ask-close" data-date="${esc(y.date)}">閉じる</button>
      </div>
    </section>`;
  }

  // =====================================================================
  // 今日のカードの中：記録の状況・1タップのボタン
  // =====================================================================

  function statusHtml(t, late) {
    if (t.count > 0) return '';
    if (t.zero) {
      return `
      <div class="qk-status" id="qk-status">
        <span class="qk-status-text">${icon('check')}今日は「出費なし」にしました</span>
        <button type="button" class="btn btn-sm" data-action="b-zero-off" data-date="${esc(t.date)}">取り消す</button>
      </div>`;
    }
    return `
    <div class="qk-status ${late ? 'is-late' : ''}" id="qk-status">
      <span class="qk-status-text">${late ? `${icon('info')}20時を過ぎました。` : ''}今日はまだ記録がありません</span>
      <button type="button" class="btn btn-sm" data-action="b-zero-today">今日は使っていない</button>
    </div>`;
  }

  function buttonHtml(q, count) {
    const sub = q.amount ? yen(q.amount) : '金額を入れて記録';
    return `
    <button type="button" class="qk-btn" data-action="b-quick" data-id="${esc(q.id)}">
      <span class="qk-name">${esc(q.label)}</span>
      <span class="qk-foot">
        <span class="qk-sub">${esc(sub)}</span>
        ${count > 0 ? `<span class="qk-count" aria-label="今日 ${count}回">×${count}</span>` : ''}
      </span>
    </button>`;
  }

  /** 今日のカードに入れる部分（記録の状況・ボタン・「ほかの出費」・「ボタンを編集」） */
  function blockHtml() {
    const data = getData();
    const quick = data.budget.quick;
    const st = status();
    const counts = quickCounts(data, todayISO());
    const buttons = quick.length
      ? `<div class="qk-grid">${quick.map((q) => buttonHtml(q, counts[q.id] || 0)).join('')}</div>`
      : '<p class="hint">1タップのボタンがありません。「ボタンを編集」から足せます。</p>';
    const needAmount = quick.some((q) => !q.amount);
    return `
    <div class="qk" id="qk">
      ${statusHtml(st.today, st.late)}
      ${buttons}
      <div class="qk-more">
        <button type="button" class="btn" data-action="b-spend-add">${icon('plus')}ほかの出費</button>
        <button type="button" class="btn" data-action="b-quick-edit">${icon('edit')}ボタンを編集</button>
      </div>
      ${needAmount && quick.length ? '<p class="hint">金額を入れると、押すだけで記録できます（「ボタンを編集」から）。</p>' : ''}
    </div>`;
  }

  // =====================================================================
  // 押したとき・0円の日・昨日のカード
  // =====================================================================

  /** 1タップの記録を取り消す（0円の日だった日なら、0円の日に戻す） */
  function undoQuick(spendId, date, hadZero) {
    const b = getData().budget;
    const i = b.spends.findIndex((s) => s.id === spendId);
    if (i < 0) return;
    b.spends.splice(i, 1);
    if (hadZero && !b.spends.some((s) => s.date === date)) addZeroDay(b, date);
    commit('取り消しました');
  }

  function press(id) {
    const b = getData().budget;
    const q = b.quick.find((x) => x.id === id);
    if (!q) return;
    // 金額が空のボタンは、メモとカテゴリを入れた状態で、出費のシートを開く（金額の欄にカーソルは入れない）
    if (!q.amount) {
      openSpend({ memo: q.label, category: q.category });
      return;
    }
    if (b.spends.length >= BUDGET_LIMITS.spends) {
      toast(`出費は${num(BUDGET_LIMITS.spends)}件までです。古い出費を消してください`);
      return;
    }
    const date = todayISO();
    const hadZero = b.zeroDays.includes(date);
    const spend = { id: uid(), date, amount: q.amount, category: q.category, memo: q.label, createdAt: nowISO() };
    b.spends.push(spend);
    b.zeroDays = b.zeroDays.filter((d) => d !== date); // 出費を記録したら、その日の「0円の日」は消す
    // 見ている期間が今日を含まなくても、日付は今日（別の期間なら、そのことを知らせる）
    const note = periodOf(b.settings, date).key === currentPeriod().key ? '' : `（${md(date)}は、別の期間です）`;
    commit(`${q.label} ${yen(q.amount)}を記録しました${note}`, {
      toast: { action: '取り消す', ms: UNDO_MS, onAction: () => undoQuick(spend.id, date, hadZero) },
    });
  }

  function markZero(date, label) {
    const b = getData().budget;
    addZeroDay(b, date);
    commit(`${label}は「出費なし」にしました`, {
      toast: { action: '取り消す', ms: UNDO_MS, onAction: () => unmarkZero(date) },
    });
  }

  function unmarkZero(date) {
    const b = getData().budget;
    if (!b.zeroDays.includes(date)) return;
    b.zeroDays = b.zeroDays.filter((d) => d !== date);
    commit('取り消しました');
  }

  // =====================================================================
  // 「ボタンを編集」のシート（追加・削除・上下の並べ替え。保存するまで、ここだけの下書き）
  // =====================================================================

  /** 編集中の下書き：{ id, label, amount（入力の文字のまま）, category } の配列 */
  let draft = [];

  const rowId = (kind, i) => `qk-${kind}-${i}`;

  const rowHtml = (r, i, n) => `
    <fieldset class="qk-row" data-i="${i}">
      <legend class="qk-row-head">ボタン ${i + 1}</legend>
      <div class="qk-row-tools">
        <button type="button" class="btn btn-sm" data-action="b-quick-up" data-i="${i}" ${i === 0 ? 'disabled' : ''} aria-label="ボタン ${i + 1} を上へ">上へ</button>
        <button type="button" class="btn btn-sm" data-action="b-quick-down" data-i="${i}" ${i === n - 1 ? 'disabled' : ''} aria-label="ボタン ${i + 1} を下へ">下へ</button>
        <button type="button" class="btn btn-sm btn-danger" data-action="b-quick-del" data-i="${i}" aria-label="ボタン ${i + 1} を削除">${icon('trash')}削除</button>
      </div>
      ${textField(rowId('l', i), '名前（10字まで）', r.label, '例：コンビニ', HABIT_LIMITS.quickLabelLen)}
      ${yenField(rowId('a', i), '金額（空でもよい）', r.amount)}
      <label class="field">
        <span class="field-label">カテゴリ</span>
        <select class="input" id="${rowId('c', i)}">
          <option value="" ${r.category === '' ? 'selected' : ''}>カテゴリなし</option>
          ${SPEND_CATEGORIES.map((c) => `<option value="${c.key}" ${c.key === r.category ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
        </select>
      </label>
    </fieldset>`;

  function editHtml() {
    const full = draft.length >= HABIT_LIMITS.quick;
    return `
    ${sheetHead('ボタンを編集')}
    <form id="b-quick-form" class="bform" novalidate>
      <p class="hint qk-edit-hint">金額を入れたボタンは、押すだけで今日の出費に記録されます。金額を空にすると、押したときに金額を入れる画面が開きます。「保存する」を押すまで、変更は反映されません。</p>
      ${draft.length ? draft.map((r, i) => rowHtml(r, i, draft.length)).join('') : '<p class="empty-text">ボタンがありません。足してください。</p>'}
      <button type="button" class="btn btn-block" data-action="b-quick-add" ${full ? 'disabled' : ''}>${icon('plus')}ボタンを足す（${draft.length}/${HABIT_LIMITS.quick}）</button>
      ${full ? `<p class="hint">ボタンは${HABIT_LIMITS.quick}個までです。</p>` : ''}
      <button type="submit" class="btn btn-primary btn-block mt-12">保存する</button>
    </form>`;
  }

  /** 画面に出ている入力を、下書きに写す（並べ替え・追加・削除の前に呼ぶ） */
  function syncDraft() {
    draft = draft.map((r, i) => ({
      id: r.id,
      label: $(`#${rowId('l', i)}`)?.value ?? r.label,
      amount: $(`#${rowId('a', i)}`)?.value ?? r.amount,
      category: $(`#${rowId('c', i)}`)?.value ?? r.category,
    }));
  }

  /** シートを描き直す（スクロールの位置は変えない。入力欄にカーソルは入れない） */
  function paintEdit(scrollToLast = false) {
    const inner = $('#sheet .sheet-inner');
    const top = inner ? inner.scrollTop : 0;
    openSheet(editHtml());
    calmEnter($('#b-quick-form'));
    const now = $('#sheet .sheet-inner');
    if (now) now.scrollTop = top;
    if (scrollToLast) $$('#b-quick-form .qk-row').at(-1)?.scrollIntoView({ block: 'nearest' });
  }

  function openEdit() {
    // 金額の欄の表示は「12,000」の形にそろえる
    draft = getData().budget.quick.map((q) => ({ id: q.id, label: q.label, amount: q.amount ? num(q.amount) : '', category: q.category || '' }));
    paintEdit();
  }

  function readEdit() {
    const errors = {};
    const rows = [];
    draft.forEach((r, i) => {
      const label = ($(`#${rowId('l', i)}`)?.value ?? '').trim();
      if (!label) errors[rowId('l', i)] = '名前を入れてください';
      const amount = readYen(rowId('a', i), { min: 1, required: false, label: '金額' });
      if (amount.error) errors[rowId('a', i)] = amount.error;
      rows.push({ id: r.id, label, amount: amount.value ?? null, category: $(`#${rowId('c', i)}`)?.value ?? '' });
    });
    return { values: { rows }, errors };
  }

  function submitEdit(form) {
    const { values, errors } = readEdit();
    form.dataset.submitted = '1';
    refreshForm(form);
    if (Object.keys(errors).length) {
      // 画面の外にあるエラーも見つけられるように、最初のエラーの場所まで動かす
      $('.field-error:not(:empty)', form)?.scrollIntoView({ block: 'nearest' });
      return;
    }
    getData().budget.quick = values.rows;
    commit('ボタンを保存しました');
  }

  async function deleteRow(i) {
    const r = draft[i];
    if (!r) return;
    const name = ($(`#${rowId('l', i)}`)?.value ?? r.label).trim() || `ボタン ${i + 1}`;
    const ok = await confirmDialog({
      title: 'このボタンを削除しますか？',
      message: `「${name}」\n記録した出費は消えません。「保存する」を押すまで、実際には消えません。`,
      okLabel: '削除する',
      danger: true,
    });
    if (!ok) return;
    syncDraft();
    draft.splice(i, 1);
    paintEdit();
  }

  function move(i, dir) {
    const j = i + dir;
    if (j < 0 || j >= draft.length) return;
    syncDraft();
    [draft[i], draft[j]] = [draft[j], draft[i]];
    paintEdit();
  }

  function addRow() {
    if (draft.length >= HABIT_LIMITS.quick) return;
    syncDraft();
    draft.push({ id: uid(), label: '', amount: '', category: '' });
    paintEdit(true);
  }

  /** @returns {boolean} この操作を処理したら true */
  function onAction(btn) {
    const i = Number(btn.dataset.i);
    switch (btn.dataset.action) {
      case 'b-quick':
        press(btn.dataset.id);
        return true;
      case 'b-quick-edit':
        openEdit();
        return true;
      case 'b-quick-add':
        addRow();
        return true;
      case 'b-quick-del':
        deleteRow(i);
        return true;
      case 'b-quick-up':
        move(i, -1);
        return true;
      case 'b-quick-down':
        move(i, 1);
        return true;
      case 'b-zero-today':
        markZero(todayISO(), '今日');
        return true;
      case 'b-zero-off':
        unmarkZero(btn.dataset.date);
        return true;
      case 'b-ask-record':
        openSpend({ date: btn.dataset.date });
        return true;
      case 'b-ask-zero':
        markZero(btn.dataset.date, '昨日');
        return true;
      case 'b-ask-close':
        setPref(ASK_PREF, btn.dataset.date);
        rerender();
        return true;
      default:
        return false;
    }
  }

  return {
    askHtml,
    blockHtml,
    onAction,
    /** budget-view.js の FORMS に登録するフォームの設定（ids は、いまの行の数に合わせて変わる） */
    form: {
      read: readEdit,
      submit: submitEdit,
      get ids() {
        return draft.flatMap((_, i) => [rowId('l', i), rowId('a', i)]);
      },
    },
  };
}
