// ボーナスの使い道・返す順番の設定・解約の手続きの画面
//
// 計算は js/habit.js（bonusCandidates・bonusPlan・bonusProgress・activeBonusPlan・pendingCloseDebts）と js/calc.js を呼ぶだけにして、
// ここには書かない（ここにあるのは、表示用の整形と、入力の読み取りだけ）。
// 画面の作り方は habit-view.js と同じ：data-action は "h-" で始める（app.js の onClick・onSubmit・onInput・onChange から呼ばれる）、
// ユーザーの文字は必ず esc() でエスケープする、入力シートの Enter は calmEnter、入力欄に autofocus は付けない。
// 設計は docs/habit-design.md の「2」の決定3、「3.4」「3.5」。

import { STRATEGY_LABEL } from './calc.js';
import { esc, num, yen, parseYen, rateText, todayISO } from './format.js';
import { isValidISO, parseISO } from './dates.js';
import { activeBonusPlan, bonusCandidates, bonusPlan, bonusProgress, pendingCloseDebts, SNOOZE_DAYS } from './habit.js';
import { BUDGET_LIMITS, HABIT_LIMITS, cascadeDeleteBonus, getPref, setPref, uid } from './storage.js';
import { icon } from './icons.js';
import { calmEnter, closeSheet, confirmDialog, openSheet, setError, sheetHead, toast, yenField } from './ui.js';

const FREE_ROWS = 10; // 先に取り分ける「自由な行」の上限（設計書 3.4）
const CAND_ROWS = 30; // 後払いの候補の表示の上限（取り分けの行は40まで保存できる）
const SNOOZE_KEY = 'close-snooze'; // 「あとで」を押した日（{会社id: 'YYYY-MM-DD'}）。画面の一時的な状態なので prefs に置く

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
const ymText = (p) => (p ? `${p.y}年${p.m}月` : null);
const yenText = (n) => `<span class="nobr">${yen(n)}</span>`;

/** 返す順番の選択肢（設計書「2」の決定3） */
const ORDERS = [
  { key: 'recommended', name: 'おすすめ', sub: '2つの返し方のうち、利息の合計が少ない方（今までどおり）' },
  { key: 'avalanche', name: '利率の高い順', sub: '利息が一番少なくなる順番（毎月の返済の総額を変えないとき）' },
  { key: 'snowball', name: '残高の少ない順', sub: '完済する会社が早く出て、管理する会社が減る順番' },
];

/**
 * @param {object} deps
 * @param {() => object} deps.getData
 * @param {(opts?: {touch?: boolean}) => boolean} deps.persist   保存（app.js の persist）
 * @param {() => void} deps.rerender
 * @param {() => void} deps.reopenSettings   設定の画面を開き直す
 * @param {(entry: {debtId, date, type, amount, interest}) => boolean} deps.addRecord   返済の記録を1件足して残高を減らす（app.js）。完済したら true
 * @param {(ids: string[]) => Promise<void>} deps.celebrate   完済のお祝い（app.js）
 */
export function createBonusView({ getData, persist, rerender, reopenSettings, addRecord, celebrate }) {
  const debtOf = (id) => getData().debts.find((d) => d.id === id);
  const orderOf = () => {
    const o = getData().habit.order;
    return o === 'avalanche' || o === 'snowball' ? o : 'recommended';
  };
  const orderName = () => ORDERS.find((x) => x.key === orderOf()).name;
  const labelOf = (strategy) => STRATEGY_LABEL[strategy] ?? '';

  const dateField = (id, label, value, extra = '') => `
    <label class="field">
      <span class="field-label">${label}</span>
      <input class="input input-text" type="date" id="${id}" value="${esc(value)}" ${extra}>
      <span class="field-error" id="${id}-err"></span>
    </label>`;

  // =====================================================================
  // 提案画面の入口
  // =====================================================================

  /** 「返し方の提案」画面の上に置く、ボーナスの使い道の入口。返済中の会社がないときは押せない（理由を書く） */
  function entryHtml() {
    const has = getData().debts.some((d) => d.balance > 0);
    return `
    <section class="card hb-bn-entry" id="hb-bonus-entry">
      <h2 class="card-title">ボーナスの使い道</h2>
      <p class="card-sub">ボーナスが入ったら、先に取り分けるものを引いて、残りをどの会社にいくら返すかを提案します。</p>
      <button type="button" class="btn btn-block" data-action="h-bonus-open" ${has ? '' : 'disabled'}>${icon('wallet')}ボーナスの使い道を決める</button>
      ${has ? '' : '<p class="hint">返済中の会社がないので、使えません。会社を登録すると使えます。</p>'}
      <p class="hint hb-od-note">返す順番：<strong>${esc(orderName())}</strong> <button type="button" class="link-btn" data-action="open-settings">設定で変える</button></p>
    </section>`;
  }

  // =====================================================================
  // ボーナスの使い道のシート
  // =====================================================================

  function openBonusForm() {
    const data = getData();
    const today = todayISO();
    const debts = data.debts.filter((d) => d.balance > 0);
    if (!debts.length) {
      toast('返済中の会社がありません');
      return;
    }
    if (data.bonuses.length >= HABIT_LIMITS.bonuses) {
      toast(`ボーナスの記録は${HABIT_LIMITS.bonuses}件までです。設定の「ボーナスの記録」で、古いものを消してください`);
      return;
    }
    const cands = bonusCandidates(data, today).slice(0, CAND_ROWS);
    const active = activeBonusPlan(data);
    const base = bonusPlan(data, { amount: 0 }, today); // 返す順番に並べた、返済中の会社の一覧（行は、この順で固定）
    const candHtml = cands.length
      ? cands
          .map(
            (b) => `
        <label class="hb-bn-cand">
          <input type="checkbox" data-bn-cand="${esc(b.id)}">
          <span class="hb-bn-cand-text">${esc(b.source)}<small>${md(b.dueDate)}に払う予定${b.memo ? `・${esc(b.memo)}` : ''}</small></span>
          <strong>${yenText(b.amount)}</strong>
        </label>`,
          )
          .join('')
      : '<p class="hint">支払う日が今日以降の後払いは、ありません。</p>';
    const rowsHtml = base.rows
      .map((r, i) => {
        const d = debtOf(r.debtId);
        return `
      <li class="hb-bn-row" data-bn-row="${esc(r.debtId)}">
        <span class="rank">${i + 1}</span>
        <div class="hb-bn-body">
          <span class="hb-bn-name">${esc(r.name)}<small>年${rateText(d.rate)}%・残高 ${yen(r.balance)}</small></span>
          <span class="input-wrap"><input class="input" id="bn-a-${i}" data-yen data-bn-amt="${esc(r.debtId)}" inputmode="numeric" autocomplete="off" aria-label="${esc(r.name)}に入れる額" value="0"><span class="suffix">円</span></span>
          <span class="field-error" id="bn-a-${i}-err"></span>
          <span class="hb-bn-after" data-bn-after></span>
        </div>
      </li>`;
      })
      .join('');
    const carryHtml = active
      ? `
      <label class="hb-bn-carry">
        <input type="checkbox" id="bn-carry" checked>
        <span>前の計画の残り（${active.progress.pending}社・${yenText(active.progress.pendingAmount)}）を、この計画に足す<small>足さないと、前の計画の残りは取りやめになります（返済の記録は消えません）。</small></span>
      </label>`
      : '';

    openSheet(`
    ${sheetHead('ボーナスの使い道')}
    <form id="h-bonus-form" class="hform" novalidate data-free="0">
      ${yenField('bn-amount', 'ボーナスの額（手取り）')}
      ${dateField('bn-date', '入った日', today)}
      <p class="hint">ボーナスは、家計の収入には入れません。</p>

      <h3 class="sub-title">先に取り分けるもの</h3>
      <p class="hint mb-8">チェックした後払いは「ボーナスから払う」ことになり、家計の固定費から外れます。</p>
      <div class="hb-bn-cands">${candHtml}</div>
      <div id="bn-free"></div>
      <button type="button" class="btn btn-block mt-12" data-action="h-bonus-free-add" id="bn-free-add">${icon('plus')}取り分けを足す（生活の予備・年末の出費など）</button>

      <h3 class="sub-title">返済に回す額</h3>
      <p class="hb-bn-avail" id="bn-avail" role="status" aria-live="polite"></p>
      ${carryHtml}

      <h3 class="sub-title">入れ先の提案</h3>
      <p class="hint mb-8">返す順番：<strong>${esc(orderName())}</strong>（設定で変えられます）。会社ごとの額は、直せます。</p>
      <ol class="hb-bn-rows">${rowsHtml}</ol>
      <div class="hb-bn-sum" id="bn-sum" aria-live="polite"></div>
      <p class="note hb-bn-warn">${icon('info')}<span>アプリの残高は、月ごとの目安です。完済する会社は、会社のアプリや Web で「今日返すといくらで完済か」を確かめて、その額を入れてください（返したときの記録でも、額と利息を直せます）。</span></p>

      <button type="submit" class="btn btn-primary btn-block mt-16">この計画で始める</button>
    </form>`);
    const form = $('#h-bonus-form');
    calmEnter(form);
    renderFree(form, []);
    refresh(form);
  }

  /** 自由な取り分けの行を描く（rows＝[{name, amount}]）。入力中の値は、呼ぶ前に readFree で取っておく */
  function renderFree(form, rows) {
    const box = $('#bn-free', form);
    box.innerHTML = rows
      .map(
        (r, i) => `
      <div class="hb-bn-free">
        <label class="field">
          <span class="field-label">取り分けの名前</span>
          <input class="input input-text" id="bn-f-name-${i}" data-bn-free-name maxlength="${HABIT_LIMITS.sourceLen}" autocomplete="off" enterkeyhint="done" placeholder="例：生活の予備" value="${esc(r.name)}">
          <span class="field-error" id="bn-f-name-${i}-err"></span>
        </label>
        <div class="hb-bn-free-amt">
          ${yenField(`bn-f-amt-${i}`, '金額', r.amount, 'data-bn-free-amt')}
          <button type="button" class="icon-btn" data-action="h-bonus-free-del" data-i="${i}" aria-label="この取り分けを消す">${icon('trash')}</button>
        </div>
      </div>`,
      )
      .join('');
    $('#bn-free-add', form).disabled = rows.length >= FREE_ROWS;
    form.dataset.free = String(rows.length);
  }

  const readFree = (form) =>
    $$('[data-bn-free-name]', form).map((el, i) => ({ name: el.value, amount: $(`#bn-f-amt-${i}`, form).value }));

  /** 入力の読み取りと、検証。画面のどこにも書かない */
  function collect(form) {
    const data = getData();
    const today = todayISO();
    const errors = {};
    const amountRaw = parseYen($('#bn-amount').value);
    let amount = 0;
    if (amountRaw === null) errors['bn-amount'] = 'ボーナスの額を入れてください';
    else if (Number.isNaN(amountRaw)) errors['bn-amount'] = '数字で入れてください（例：300000 または 30万）';
    else if (amountRaw < 1) errors['bn-amount'] = '1円以上にしてください';
    else if (amountRaw > BUDGET_LIMITS.yen) errors['bn-amount'] = `大きすぎます（${num(BUDGET_LIMITS.yen)}円まで）`;
    else amount = amountRaw;
    const date = $('#bn-date').value;
    if (!isValidISO(date)) errors['bn-date'] = '日付を選んでください';

    const setAside = [];
    for (const cb of $$('input[data-bn-cand]:checked', form)) {
      const b = data.borrows.find((x) => x.id === cb.dataset.bnCand);
      if (b) setAside.push({ name: b.source, amount: b.amount, borrowId: b.id });
    }
    readFree(form).forEach((r, i) => {
      const name = r.name.trim();
      const raw = parseYen(r.amount);
      const empty = !name && (raw === null);
      if (empty) return;
      if (!name) errors[`bn-f-name-${i}`] = '名前を入れてください';
      if (raw === null) errors[`bn-f-amt-${i}`] = '金額を入れてください';
      else if (Number.isNaN(raw)) errors[`bn-f-amt-${i}`] = '数字で入れてください';
      else if (raw < 1) errors[`bn-f-amt-${i}`] = '1円以上にしてください';
      else if (raw > BUDGET_LIMITS.yen) errors[`bn-f-amt-${i}`] = '大きすぎます';
      if (name && raw !== null && !Number.isNaN(raw) && raw >= 1 && raw <= BUDGET_LIMITS.yen) setAside.push({ name: name.slice(0, HABIT_LIMITS.sourceLen), amount: raw, borrowId: null });
    });

    const active = activeBonusPlan(data);
    const carry = active && $('#bn-carry', form)?.checked ? active.progress.pendingAmount : 0;

    const manual = {};
    const rowInputs = $$('[data-bn-amt]', form);
    rowInputs.forEach((el, i) => {
      if (el.dataset.manual !== '1' || el.value.trim() === '') return;
      const v = parseYen(el.value);
      if (v === null) return;
      if (Number.isNaN(v)) errors[`bn-a-${i}`] = '数字で入れてください';
      else manual[el.dataset.bnAmt] = v;
    });
    const plan = bonusPlan(data, { amount: amount + carry, setAside, manual }, today);
    return { errors, amount, date, setAside, carry, active, plan, today, rowInputs };
  }

  const payoffText = (s) => (!s.finished ? '50年以内に完済できません' : s.payoff ? ymText(s.payoff) : '完済済み');

  /** 入力のたびに、返済に回す額・入れ先・効果を描き直す（入力中の欄は、書き換えない） */
  function refresh(form, leaving = null) {
    const c = collect(form);
    const { plan } = c;
    const submitted = Boolean(form.dataset.submitted);

    // 返済に回す額
    const parts = [`ボーナス ${yenText(c.amount)}`];
    if (plan.setAsideTotal) parts.push(`− 取り分け ${yenText(plan.setAsideTotal)}`);
    if (c.carry) parts.push(`＋ 前の計画の残り ${yenText(c.carry)}`);
    $('#bn-avail').innerHTML = plan.negative
      ? `<span class="hb-bn-err">${icon('alert')}<span>取り分け（${yenText(plan.setAsideTotal)}）が、ボーナスの額より ${yenText(-plan.available)} 多くなっています。取り分けを見直してください。</span></span>`
      : `<strong class="hb-bn-big">${yenText(Math.max(0, plan.available))}</strong><span class="hb-bn-calc">${parts.join(' ')}</span>`;

    // 入れ先の行
    c.rowInputs.forEach((el, i) => {
      const r = plan.rows.find((x) => x.debtId === el.dataset.bnAmt);
      if (!r) return;
      if (el.dataset.manual !== '1' || el.value.trim() === '') {
        if (document.activeElement !== el || el === leaving) {
          el.value = num(r.amount);
          delete el.dataset.manual; // 空にした行は、自動の額に戻る（手で直した印を外す）
        }
      }
      const li = el.closest('.hb-bn-row');
      $('[data-bn-after]', li).innerHTML = `残高 ${yenText(r.balance)} → ${yenText(r.balanceAfter)}${r.paysOff ? ` <span class="tag good">${icon('check')}完済</span>` : ''}`;
    });

    // まとめと、効果
    const lines = [];
    lines.push(`<div class="hb-bn-line"><span>入れ先の合計</span><strong>${yenText(plan.used)}</strong></div>`);
    if (plan.over) lines.push(`<p class="hb-bn-err">${icon('alert')}<span>入れ先の合計が、返済に回す額を ${yenText(plan.overBy)} 超えています。会社ごとの額を見直してください。</span></p>`);
    else if (plan.leftover > 0 && plan.available > 0) lines.push(`<p class="hint">全社を完済しても、${yenText(plan.leftover)} 余ります。</p>`);
    lines.push(`<div class="hb-bn-line"><span>完済する会社</span><strong>${plan.paidOffCount}社</strong></div>`);
    if (plan.freed > 0) lines.push(`<div class="hb-bn-line"><span>毎月の返済が浮く額</span><strong>${yenText(plan.freed)}</strong></div>`);
    if (plan.used > 0) {
      const when = `${payoffText(plan.before)} → ${payoffText(plan.after)}`;
      let note = '';
      if (plan.monthsSaved !== null) note = plan.monthsSaved > 0 ? `（${plan.monthsSaved}か月早まります）` : '（月数は変わりません）';
      lines.push(`<div class="hb-bn-line hb-bn-wrap"><span>完済の見込み（${esc(labelOf(plan.strategy))}）</span><strong>${when}${note}</strong></div>`);
      if (plan.interestSaved !== null) lines.push(`<div class="hb-bn-line"><span>利息の合計</span><strong>${plan.interestSaved > 0 ? `−${yenText(plan.interestSaved)}` : '変わりません'}</strong></div>`);
    }
    $('#bn-sum').innerHTML = lines.join('');

    // 入力のエラー（送信を試みたあとは、いつも出す）
    const ids = ['bn-amount', 'bn-date', ...c.rowInputs.map((_, i) => `bn-a-${i}`), ...$$('[data-bn-free-name]', form).flatMap((_, i) => [`bn-f-name-${i}`, `bn-f-amt-${i}`])];
    for (const id of ids) setError(id, submitted ? c.errors[id] : '');
    return c;
  }

  async function submitBonus(form) {
    form.dataset.submitted = '1';
    const c = refresh(form);
    const first = Object.keys(c.errors)[0];
    if (first) {
      document.getElementById(first)?.focus();
      return;
    }
    if (c.plan.negative || c.plan.over) {
      $('#bn-avail').scrollIntoView?.({ block: 'center' });
      toast(c.plan.negative ? '取り分けが、ボーナスの額を超えています' : '入れ先の合計が、返済に回す額を超えています');
      return;
    }
    const data = getData();
    const now = nowISO();
    const id = uid();
    // 前の計画：残りを足す（carry）か、取りやめにするか。どちらでも、前の計画は終わりにする（計画は1つずつ）
    if (c.active) {
      const old = c.active.bonus;
      old.allocation = old.allocation.filter((a) => c.active.progress.rows.find((r) => r.debtId === a.debtId)?.done);
      old.doneAt = now;
    }
    const allocation = c.plan.rows.filter((r) => r.amount > 0).map((r) => ({ debtId: r.debtId, amount: r.amount, recordId: null }));
    data.bonuses.push({ id, date: c.date, amount: c.amount, memo: '', setAside: c.setAside, allocation, createdAt: now, doneAt: allocation.length ? null : now });
    for (const row of c.setAside) {
      const b = row.borrowId ? data.borrows.find((x) => x.id === row.borrowId) : null;
      if (b) Object.assign(b, { payWith: 'bonus', bonusId: id, updatedAt: now });
    }
    if (!persist()) return;
    closeSheet();
    rerender();
    toast(allocation.length ? '計画を保存しました。ホームの「ボーナスの返済計画」から、返したら記録できます' : '保存しました（返済に回す額はありません）', 4500);
  }

  // =====================================================================
  // ホームの「ボーナスの返済計画」カードと、「返した」の記録
  // =====================================================================

  function planRowHtml(bonus, r) {
    const left = r.done
      ? `残高 ${yenText(r.record.balanceAfter + r.record.principal)} → ${yenText(r.record.balanceAfter)}`
      : r.settled
        ? '残高は0円です'
        : `残高 ${yenText(r.balance)} → ${yenText(r.balance - r.amount)}`;
    const amount = r.done ? r.record.amount : r.amount;
    let right;
    if (r.done) right = `<span class="tag good">${icon('check')}返した（${md(r.record.date)}）</span>`;
    else if (r.settled) right = `<span class="tag good">${icon('check')}完済済み</span>`;
    else right = `${r.amount >= r.balance ? `<span class="tag good">${icon('check')}完済</span> ` : ''}<button type="button" class="btn btn-sm" data-action="h-bonus-paid" data-bonus="${esc(bonus.id)}" data-debt="${esc(r.debtId)}">${icon('check')}返した</button>`;
    return `
      <li class="hb-bn-prow ${r.done ? 'is-done' : ''}">
        <div class="hb-bn-pname">${esc(r.name)}<small>${left}</small></div>
        <div class="hb-bn-pamt">${yenText(amount)}</div>
        <div class="hb-bn-pact">${right}</div>
      </li>`;
  }

  /**
   * ホームの「ボーナスの返済計画」カード。進めている計画があれば、会社ごとに「返した」ボタン。
   * 全部返した日だけは、「完了」の状態のカードを出す（次の日からは、設定の「ボーナスの記録」に残るだけ）
   */
  function planCardHtml() {
    const data = getData();
    const act = activeBonusPlan(data);
    let bonus;
    let progress;
    let finished = false;
    if (act) {
      ({ bonus, progress } = act);
    } else {
      const today = todayISO();
      const done = [...data.bonuses].reverse().find((b) => {
        if (!b.doneAt || !b.allocation.length || todayISO(new Date(b.doneAt)) !== today) return false;
        const p = bonusProgress(data, b);
        return p.doneCount === b.allocation.length;
      });
      if (!done) return '';
      bonus = done;
      progress = bonusProgress(data, done);
      finished = true;
    }
    const aside = bonus.setAside.reduce((s, r) => s + r.amount, 0);
    const sub = `${md(bonus.date)}のボーナス ${yenText(bonus.amount)}${aside ? `・取り分け ${yenText(aside)}` : ''}`;
    return `
    <section class="card hb-bn-plan" id="hb-bonus-plan">
      <div class="hb-bn-plan-head">
        <h2 class="card-title">ボーナスの返済計画</h2>
        ${finished ? `<span class="tag good">${icon('check')}完了</span>` : `<span class="tag accent">あと ${progress.pending}社</span>`}
      </div>
      <p class="card-sub">${sub}</p>
      <ul class="hb-bn-plist">${progress.rows.map((r) => planRowHtml(bonus, r)).join('')}</ul>
      ${finished ? '<p class="hint">全部返しました。この計画は、設定の「ボーナスの記録」に残ります。</p>' : '<p class="hint">会社のアプリや Web で、完済の額を確かめてから返してください。返したら「返した」を押すと、返済の記録になります。</p>'}
    </section>`;
  }

  function openPaidForm(bonusId, debtId) {
    const data = getData();
    const bonus = data.bonuses.find((b) => b.id === bonusId);
    const r = bonus ? bonusProgress(data, bonus).rows.find((x) => x.debtId === debtId) : null;
    if (!r || !r.pending) return;
    openSheet(`
    ${sheetHead(`${r.name} に返した`)}
    <form id="h-paid-form" class="hform" novalidate data-bonus="${esc(bonusId)}" data-debt="${esc(debtId)}">
      ${dateField('bp-date', '払った日', todayISO(), `max="${todayISO()}"`)}
      ${yenField('bp-amount', '払った額', num(r.amount))}
      ${yenField('bp-interest', 'うち利息（わからなければ 0）', '0')}
      <p class="hint">「追加の返済」として記録します。会社の完済額が、アプリの残高より多いときは、増えた分を「うち利息」に入れてください。</p>
      <div class="preview" id="bp-preview"></div>
      <button type="submit" class="btn btn-primary btn-block mt-12">返済として記録する</button>
    </form>`);
    calmEnter($('#h-paid-form'));
    paidPreview();
  }

  function readPaid(form) {
    const d = debtOf(form.dataset.debt);
    const amount = parseYen($('#bp-amount').value);
    const interest = parseYen($('#bp-interest').value) ?? 0;
    const date = $('#bp-date').value;
    const errors = {};
    if (amount === null) errors['bp-amount'] = '払った額を入れてください';
    else if (Number.isNaN(amount)) errors['bp-amount'] = '数字で入れてください';
    else if (amount === 0) errors['bp-amount'] = '1円以上にしてください';
    if (Number.isNaN(interest)) errors['bp-interest'] = '数字で入れてください';
    else if (!errors['bp-amount'] && interest > amount) errors['bp-interest'] = '利息が、払った額より多くなっています';
    if (!errors['bp-amount'] && !errors['bp-interest'] && d && amount - interest > d.balance) {
      errors['bp-amount'] = `元金に充てる額が、残高（${yen(d.balance)}）を超えています。払った額か利息を見直してください`;
    }
    if (!isValidISO(date)) errors['bp-date'] = '日付を選んでください';
    else if (date > todayISO()) errors['bp-date'] = '今日より後の日付にはできません';
    return { d, amount, interest, date, errors };
  }

  function paidPreview() {
    const form = $('#h-paid-form');
    if (!form) return;
    const { d, amount, interest, errors } = readPaid(form);
    if (form.dataset.submitted) for (const id of ['bp-date', 'bp-amount', 'bp-interest']) setError(id, errors[id]);
    const box = $('#bp-preview');
    if (!d || errors['bp-amount'] || errors['bp-interest']) {
      box.innerHTML = '';
      return;
    }
    const principal = amount - interest;
    const after = d.balance - principal;
    box.innerHTML = `元金に充てる額：<strong>${yen(principal)}</strong><br>返済後の残高：<strong>${yen(d.balance)} → ${yen(after)}</strong>${after === 0 ? ` <span class="tag good">${icon('check')}完済</span>` : ''}`;
  }

  async function submitPaid(form) {
    form.dataset.submitted = '1';
    const { d, amount, interest, date, errors } = readPaid(form);
    for (const id of ['bp-date', 'bp-amount', 'bp-interest']) setError(id, errors[id]);
    if (Object.keys(errors).length || !d) return;
    const data = getData();
    const bonus = data.bonuses.find((b) => b.id === form.dataset.bonus);
    const row = bonus?.allocation.find((a) => a.debtId === d.id);
    if (!bonus || !row || row.recordId) return;
    const paidOff = addRecord({ debtId: d.id, date, type: 'extra', amount, interest });
    row.recordId = data.records[data.records.length - 1].id;
    const left = bonusProgress(data, bonus);
    if (left.finished) bonus.doneAt = nowISO();
    if (!persist()) return;
    closeSheet();
    rerender();
    toast(left.finished ? '記録しました。ボーナスの計画は、全部返しました' : '記録しました');
    if (paidOff) await celebrate([d.id]);
  }

  // =====================================================================
  // 設定：返す順番・ボーナスの記録
  // =====================================================================

  function settingsHtml() {
    const data = getData();
    const cur = orderOf();
    const orderRows = ORDERS.map(
      (o) => `
      <button type="button" class="brow hb-od-row" data-action="h-order" data-v="${o.key}" aria-pressed="${o.key === cur}">
        <span class="brow-main"><span class="brow-name">${o.name}</span><span class="brow-sub">${o.sub}</span></span>
        ${o.key === cur ? `<span class="tag accent">${icon('check')}選択中</span>` : ''}
      </button>`,
    ).join('');
    const list = [...data.bonuses].reverse().map((b) => bonusItemHtml(b)).join('');
    return `
    <section class="set-sec" id="hb-order-settings">
      <h3 class="set-title">${icon('list')}返す順番</h3>
      <p class="set-text">余剰金やボーナスを、どの会社から返すかの決め方です。提案の画面・一括返済の記録・ボーナスの使い道が、この順番に従います。</p>
      <div class="brow-list">${orderRows}</div>
    </section>
    <section class="set-sec" id="hb-bonus-settings">
      <h3 class="set-title">${icon('wallet')}ボーナスの記録</h3>
      ${list ? `<ul class="hb-bn-hist">${list}</ul>` : '<p class="empty-text">まだありません。提案の画面の「ボーナスの使い道」から、計画を作れます。</p>'}
    </section>`;
  }

  function bonusItemHtml(b) {
    const data = getData();
    const p = bonusProgress(data, b);
    const running = !b.doneAt && !p.finished;
    const aside = b.setAside.map((r) => `${esc(r.name)} ${yenText(r.amount)}`).join('、');
    const pay = p.rows.map((r) => `${esc(r.name)} ${yenText(r.done ? r.record.amount : r.planned)}${r.done ? '（返した）' : ''}`).join('、');
    return `
    <li class="hb-bn-hitem">
      <div class="hb-bn-hmain">
        <div class="hb-bn-hhead"><strong>${mdy(b.date)}</strong><span>${yenText(b.amount)}</span>${running ? `<span class="tag accent">進行中</span>` : `<span class="tag good">${icon('check')}完了</span>`}</div>
        <div class="hb-bn-hsub">取り分け：${aside || 'なし'}</div>
        <div class="hb-bn-hsub">返済：${pay || 'なし'}</div>
      </div>
      <button type="button" class="icon-btn rec-del" data-action="h-bonus-delete" data-id="${esc(b.id)}" aria-label="このボーナスの記録を削除">${icon('trash')}</button>
    </li>`;
  }

  async function deleteBonus(id) {
    const data = getData();
    const b = data.bonuses.find((x) => x.id === id);
    if (!b) return;
    const bonusPay = data.borrows.filter((x) => x.bonusId === id).length;
    const running = !b.doneAt && !bonusProgress(data, b).finished;
    const lines = [`${mdy(b.date)}・${yen(b.amount)}`];
    if (bonusPay) lines.push(`ボーナスから払うことにしていた後払い（${bonusPay}件）は、家計の固定費に戻ります。`);
    if (running) lines.push('まだ返していない分の計画も、なくなります。');
    lines.push('返済の記録は、消えません。');
    const ok = await confirmDialog({ title: 'このボーナスの記録を削除しますか？', message: lines.join('\n'), okLabel: '削除する', danger: true });
    if (!ok) return;
    cascadeDeleteBonus(data, id);
    if (!persist()) return;
    rerender();
    reopenSettings();
    toast('削除しました');
  }

  function setOrder(v) {
    const data = getData();
    if (!ORDERS.some((o) => o.key === v) || data.habit.order === v) return;
    data.habit.order = v;
    if (!persist()) return;
    rerender();
    reopenSettings();
    toast(`返す順番を「${ORDERS.find((o) => o.key === v).name}」にしました`);
  }

  // =====================================================================
  // 解約の手続き
  // =====================================================================

  function snoozed() {
    try {
      const v = JSON.parse(getPref(SNOOZE_KEY) || '{}');
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  }

  /** ホームの「解約の手続き」カード（残高が0で、まだ解約していない会社。「あとで」で7日間隠した会社は出さない） */
  function closeCardHtml() {
    const list = pendingCloseDebts(getData(), todayISO(), snoozed());
    if (!list.length) return '';
    const items = list
      .map(
        (d) => `
      <li class="hb-cl-item">
        <div class="hb-cl-name">${esc(d.name)}<span class="tag good">${icon('check')}完済</span></div>
        <div class="hb-cl-btns">
          <button type="button" class="btn btn-sm btn-primary" data-action="h-close-open" data-id="${esc(d.id)}">${icon('check')}解約した</button>
          <button type="button" class="btn btn-sm" data-action="h-close-snooze" data-id="${esc(d.id)}">あとで</button>
        </div>
      </li>`,
      )
      .join('');
    return `
    <section class="card hb-cl" id="hb-close">
      <h2 class="card-title">解約の手続き</h2>
      <p class="card-sub">完済した会社は、解約まで済ませると、借り直しを防げます。</p>
      <ol class="hb-cl-steps">
        <li>会社のアプリや Web で、残高が0円になったか確かめる（利息の端数が残ることがあります）</li>
        <li>解約を申し出る（会員ページ・電話など）</li>
        <li>カードを使えなくする（切る・捨てる）</li>
      </ol>
      <ul class="hb-cl-list">${items}</ul>
      <p class="hint">「あとで」を押すと、${SNOOZE_DAYS}日間、この表示を隠します。</p>
    </section>`;
  }

  function openCloseForm(id) {
    const d = debtOf(id);
    if (!d || d.balance > 0) return;
    openSheet(`
    ${sheetHead(`${d.name} を解約した`)}
    <form id="h-close-form" class="hform" novalidate data-id="${esc(id)}">
      ${dateField('hc-date', '解約した日', todayISO(), `max="${todayISO()}"`)}
      <p class="hint">解約済みの会社は、借り直しの記録の選択肢に出なくなります。あとから取り消すこともできます。</p>
      <button type="submit" class="btn btn-primary btn-block">解約済みにする</button>
    </form>`);
    calmEnter($('#h-close-form'));
  }

  function submitClose(form) {
    const d = debtOf(form.dataset.id);
    const date = $('#hc-date').value;
    let err = '';
    if (!isValidISO(date)) err = '日付を選んでください';
    else if (date > todayISO()) err = '今日より後の日にはできません';
    setError('hc-date', err);
    if (err || !d || d.balance > 0) return;
    d.closedAt = date;
    d.updatedAt = nowISO();
    if (!persist()) return;
    closeSheet();
    rerender();
    toast(`${d.name} を解約済みにしました`);
  }

  function snooze(id) {
    const s = snoozed();
    s[id] = todayISO();
    setPref(SNOOZE_KEY, JSON.stringify(s));
    rerender();
    toast(`${SNOOZE_DAYS}日間、隠しました`);
  }

  async function undoClose(id) {
    const d = debtOf(id);
    if (!d || !d.closedAt) return;
    const ok = await confirmDialog({
      title: '解約済みの印を外しますか？',
      message: `${d.name}（${mdy(d.closedAt)}に解約）\n外すのは、アプリの中の印だけです。会社との契約には影響しません。`,
      okLabel: '外す',
    });
    if (!ok) return;
    d.closedAt = null;
    d.updatedAt = nowISO();
    const s = snoozed();
    delete s[id];
    setPref(SNOOZE_KEY, JSON.stringify(s));
    if (!persist()) return;
    rerender();
    toast('解約済みの印を外しました');
  }

  // =====================================================================
  // 操作の受け付け（app.js から呼ばれる）
  // =====================================================================

  /** @returns {boolean} この操作を処理したら true */
  function onAction(btn) {
    const id = btn.dataset.id;
    switch (btn.dataset.action) {
      case 'h-bonus-open':
        openBonusForm();
        return true;
      case 'h-bonus-free-add': {
        const form = btn.closest('form');
        const rows = readFree(form);
        if (rows.length < FREE_ROWS) rows.push({ name: '', amount: '' });
        renderFree(form, rows);
        refresh(form);
        return true;
      }
      case 'h-bonus-free-del': {
        const form = btn.closest('form');
        const rows = readFree(form);
        rows.splice(Number(btn.dataset.i), 1);
        renderFree(form, rows);
        refresh(form);
        return true;
      }
      case 'h-bonus-paid':
        openPaidForm(btn.dataset.bonus, btn.dataset.debt);
        return true;
      case 'h-bonus-delete':
        deleteBonus(id);
        return true;
      case 'h-order':
        setOrder(btn.dataset.v);
        return true;
      case 'h-close-open':
        openCloseForm(id);
        return true;
      case 'h-close-snooze':
        snooze(id);
        return true;
      case 'h-close-undo':
        undoClose(id);
        return true;
      default:
        return false;
    }
  }

  /** @returns {boolean} このシートのフォームなら true */
  function onSubmit(form) {
    if (form.id === 'h-bonus-form') submitBonus(form);
    else if (form.id === 'h-paid-form') submitPaid(form);
    else if (form.id === 'h-close-form') submitClose(form);
    else return false;
    return true;
  }

  /** 入力・選択のたびに呼ばれる。@returns {boolean} このシートの入力欄なら true */
  function onInput(t) {
    const bonus = t.closest?.('#h-bonus-form');
    if (bonus) {
      if (t.matches?.('[data-bn-amt]')) t.dataset.manual = '1'; // 手で直した行（自動の額で上書きしない）
      refresh(bonus);
      return true;
    }
    if (t.closest?.('#h-paid-form')) {
      paidPreview();
      return true;
    }
    return false;
  }

  /** 入力欄から離れたとき：空にした行は、自動の額に戻す */
  function onFocusOut(t) {
    const form = t.closest?.('#h-bonus-form');
    if (form && t.matches?.('[data-bn-amt]')) refresh(form, t);
  }

  return { entryHtml, planCardHtml, closeCardHtml, settingsHtml, onAction, onSubmit, onInput, onChange: onInput, onFocusOut };
}
