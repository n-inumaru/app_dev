// 画面の通しテストの共通の道具：下のタブ（今月・収支・履歴・もしも・プラン）と、プランの中の小タブ（ホーム・提案・予測・記録）へ移る
// 2.0.0 から：家計の4つは下のタブ、借金の画面は「プラン」（内部名 vault）の中の小タブ。プランはロックを設定しているとロックの欄が出る

export const BUDGET_TABS = ['month', 'items', 'history', 'whatif'];
export const VAULT_TABS = ['home', 'plan', 'forecast', 'records'];

/**
 * 画面を移る。name は家計のタブ（month など）、'vault'、プランの小タブ（home など）、'budget'（最後に開いていた家計のタブ）。
 * プランの小タブは、プランが開ける状態（解除済み・ロック未設定）で使う。ロック中だとロックの欄で止まる。
 */
export async function tab(page, name) {
  if (name === 'budget') {
    const last = await page.evaluate(() => localStorage.getItem('kanzai-navi:tab'));
    name = ['month', 'items', 'history', 'whatif'].includes(last) ? last : 'month';
  }
  if (BUDGET_TABS.includes(name) || name === 'vault') {
    await page.click(`.tabbar [data-tab="${name}"]`);
    return;
  }
  if (!VAULT_TABS.includes(name)) throw new Error(`知らないタブ：${name}`);
  if ((await page.locator('.tabbar [data-tab="vault"][aria-current="page"]').count()) === 0) await page.click('.tabbar [data-tab="vault"]');
  await page.click(`[data-vtab="${name}"]`);
}

/** 今開いている下のタブの内部名 */
export const currentTab = (page) => page.locator('.tabbar [aria-current="page"]').getAttribute('data-tab');

/** プランの中で、今開いている小タブ（プランを開いていなければ null） */
export async function currentVaultTab(page) {
  const el = page.locator('[data-vtab][aria-pressed="true"]');
  return (await el.count()) ? el.getAttribute('data-vtab') : null;
}

/** 家計のタブのどれかが開いているか */
export async function inBudget(page) {
  return BUDGET_TABS.includes(await currentTab(page));
}
