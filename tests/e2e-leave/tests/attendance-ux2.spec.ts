import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  uiLogin,
  clockInApi,
  openDataCenter,
  setShiftRuleApi,
  insertAttendance,
  twToday,
  twDayOffset,
  twIso,
  openFixBanner,
} from './helpers';

/**
 * 打卡＋後台出勤 UI／UX 優化（第二梯）：A6 自動更新。
 * 間隔與「剛操作過」門檻都用 window.__att* 縮成 1 秒（只有開發建置讀得到，且不得低於 1 秒）；
 * 10 秒的正式門檻由 jest 的 autoRefreshDecision 驗。等待一律用 expect 的條件逾時，不用固定秒數 sleep。
 */

const FAST = () => {
  (window as any).__attRefreshMs = 1000;
  (window as any).__attQuietMs = 1000; // 「剛操作過」門檻也縮成 1 秒（正式是 10 秒，由 jest 驗）
};

test('X1. A6 自動更新：別人打卡後，不必操作就會更新', async ({ page }) => {
  await page.addInitScript(FAST);
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const a = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工甲' });
  await uiLogin(page, mgr);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId(`att-state-${a.id}`)).toHaveText('尚未打卡');

  expect((await clockInApi(a)).status).toBe(200);
  // 最後一次操作後要靜止 10 秒才會自動更新
  await expect(page.getByTestId(`att-state-${a.id}`)).toHaveText('上班中', { timeout: 15000 });
});

test('X2. A6 開著視窗時不更新；關掉視窗之後才更新', async ({ page }) => {
  await page.addInitScript(FAST);
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const a = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工甲' });
  await uiLogin(page, mgr);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId(`att-state-${a.id}`)).toHaveText('尚未打卡');

  await page.getByTestId('att-shift-btn').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  // 開窗之後才開始數請求：視窗開著時，連續好幾個間隔（1 秒）都不該有今日總覽請求
  let reqs = 0;
  page.on('request', (r) => {
    if (r.url().includes('/attendance/today')) reqs++;
  });
  expect((await clockInApi(a)).status).toBe(200);
  await page.waitForTimeout(3500);
  expect(reqs).toBe(0);
  await expect(page.getByTestId(`att-state-${a.id}`)).toHaveText('尚未打卡');

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId(`att-state-${a.id}`)).toHaveText('上班中', { timeout: 15000 });
});

test('X3. A6 更新失敗：沿用原本的錯誤提示，名單不會被清掉', async ({ page, guard }) => {
  guard.expectError(/Failed to fetch|ERR_FAILED|Request failed|net::ERR/);
  await page.addInitScript(FAST);
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const a = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工甲' });
  await uiLogin(page, mgr);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId(`att-state-${a.id}`)).toHaveText('尚未打卡');

  await page.route('**/attendance/today**', (route) => route.abort());
  await expect(page.getByTestId('att-today-stale-error')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId(`att-state-${a.id}`)).toHaveText('尚未打卡');
});

test('X4. A5 遲到滿 60 分顯示「X 小時 Y 分」（今日總覽與明細）；上班中的工時顯示「上班中」', async ({
  page,
}) => {
  const dept = await createDept();
  await setShiftRuleApi(dept.id, '00:00', 0);
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const a = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工甲' });
  const b = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工乙' });
  const c = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工丙' });
  const today = twToday();
  const past = twDayOffset(-2);
  // 甲：現在才打卡，上班時間 00:00，所以遲到＝現在的時間（半夜 0 點到 1 點之間會是不滿 60 分）
  expect((await clockInApi(a)).status).toBe(200);
  // 乙：前天 02:30 打卡（遲到 150 分）；丙：前天 00:20 打卡（遲到 20 分）
  for (const [u, hm, out] of [
    [b, '02:30', '11:30'],
    [c, '00:20', '09:20'],
  ] as const) {
    insertAttendance({
      user_id: u.id,
      date: past,
      clock_in: twIso(past, hm),
      clock_out: twIso(past, out),
      duration_minutes: 540,
    });
  }

  await uiLogin(page, mgr);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);
  const twHour = new Date(Date.now() + 8 * 3600_000).getUTCHours();
  await expect(page.getByTestId(`att-late-${a.id}`)).toHaveText(
    twHour >= 1 ? /^遲到 \d+ 小時( \d+ 分)?$/ : /^遲到 \d+ 分$/
  );

  await page.getByTestId('att-subtab-detail').click();
  await expect(page.getByTestId(`att-day-minutes-${a.id}-${today}`)).toHaveText('上班中');
  await expect(page.getByTestId(`att-day-late-${b.id}-${past}`)).toHaveText('遲到 2 小時 30 分');
  await expect(page.getByTestId(`att-day-late-${c.id}-${past}`)).toHaveText('遲到 20 分');
  await expect(page.getByTestId(`att-day-minutes-${b.id}-${past}`)).toHaveText('9h 0m');
});

test('X5. C4 補登面板：原因快選、超過 13 小時軟警告（不擋）、送出錯誤時捲到並聚焦該欄', async ({
  page,
}) => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const date = twDayOffset(-2);
  const recId = insertAttendance({
    user_id: emp.id,
    date,
    clock_in: twIso(date, '09:00'),
    clock_out: twIso(date, '09:00'),
    clockout_missing: 1,
  });
  await uiLogin(page, sup);
  await openDataCenter(page);
  await openFixBanner(page);
  await page.getByTestId(`att-resolve-btn-${recId}`).click();
  await expect(page.getByTestId('att-resolve-sheet')).toBeVisible();

  // 什麼都沒填就送出：焦點在下班時間欄
  await page.getByTestId('att-resolve-submit').click();
  await expect(page.getByTestId('att-resolve-out-error')).toBeVisible();
  await expect(page.getByTestId('att-resolve-out-time')).toBeFocused();

  // 快選填入原因，可再編輯，不動下班時間
  await page.getByTestId('att-resolve-out-time').fill('23:30');
  await page.getByTestId('att-resolve-reason-chip-1').click();
  await expect(page.getByTestId('att-resolve-reason')).toHaveValue('手機沒電');
  await page.getByTestId('att-resolve-reason').fill('手機沒電，已和本人確認');
  await page.getByTestId('att-resolve-reason-chip-0').click();
  await expect(page.getByTestId('att-resolve-reason')).toHaveValue('忘記簽退');
  await expect(page.getByTestId('att-resolve-out-time')).toHaveValue('23:30');

  // 14.5 小時：軟警告，但仍可送出
  await expect(page.getByTestId('att-resolve-long-warning')).toHaveText(
    '這一班超過 13 小時，請確認上午／下午有沒有選對'
  );
  await expect(page.getByTestId('att-resolve-submit')).toBeEnabled();
  // 改成 18:00 警告消失；很短（09:05）也沒有「太短」警告
  await page.getByTestId('att-resolve-out-time').fill('18:00');
  await expect(page.getByTestId('att-resolve-long-warning')).toHaveCount(0);
  await page.getByTestId('att-resolve-out-time').fill('09:05');
  await expect(page.getByTestId('att-resolve-long-warning')).toHaveCount(0);

  // 原因清空後送出：焦點在原因欄
  await page.getByTestId('att-resolve-reason').fill('');
  await page.getByTestId('att-resolve-submit').click();
  await expect(page.getByTestId('att-resolve-reason-error')).toBeVisible();
  await expect(page.getByTestId('att-resolve-reason')).toBeFocused();

  // 填好後照常送出成功（警告只是提醒）
  await page.getByTestId('att-resolve-out-time').fill('23:30');
  await page.getByTestId('att-resolve-reason-chip-2').click();
  await page.getByTestId('att-resolve-submit').click();
  await expect(page.getByTestId('att-resolve-sheet')).toHaveCount(0);
});

test('X6. C5 整天補登改用底部面板：欄位有標籤、Esc 關閉、底部按鈕固定、員工下拉跟著目前選的部門', async ({
  page,
}) => {
  const d1 = await createDept();
  const d2 = await createDept();
  const boss = await createUser({ role: 'MANAGER', department: d1.id, label: '經理' });
  const e1 = await createUser({ role: 'EMPLOYEE', department: d1.id, label: '甲部員工' });
  const e2 = await createUser({ role: 'EMPLOYEE', department: d2.id, label: '乙部員工' });
  await uiLogin(page, boss);
  await openDataCenter(page);

  // 選了乙部：名單只有乙部員工
  await page.getByTestId('att-dept-filter').selectOption(d2.id);
  await page.getByTestId('att-manual-open').click();
  const sheet = page.getByTestId('att-manual-modal');
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute('role', 'dialog');
  const opts = page.getByTestId('att-manual-user').locator('option');
  await expect(opts.filter({ hasText: e2.name })).toHaveCount(1);
  await expect(opts.filter({ hasText: e1.name })).toHaveCount(0);
  // 欄位有標籤
  await expect(sheet.getByLabel(/選擇員工/)).toBeVisible();
  await expect(sheet.getByLabel(/^日期/)).toBeVisible();
  await expect(sheet.getByLabel(/上班時間/)).toBeVisible();
  await expect(sheet.getByLabel(/下班時間/)).toBeVisible();
  await expect(sheet.getByLabel(/補登原因/)).toBeVisible();
  // 底部按鈕固定（在面板內容外的 footer）、不被擠出面板
  const sb = (await sheet.boundingBox())!;
  const sub = (await page.getByTestId('att-manual-submit').boundingBox())!;
  expect(sub.y + sub.height).toBeLessThanOrEqual(sb.y + sb.height + 1);
  expect(sub.height).toBeGreaterThanOrEqual(43.5);
  // Esc 關閉
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);

  // 切回全部：兩部的員工都有
  await page.getByTestId('att-dept-filter').selectOption('ALL');
  await page.getByTestId('att-manual-open').click();
  const opts2 = page.getByTestId('att-manual-user').locator('option');
  await expect(opts2.filter({ hasText: e1.name })).toHaveCount(1);
  await expect(opts2.filter({ hasText: e2.name })).toHaveCount(1);
  await page.getByTestId('att-manual-cancel').click();
  await expect(sheet).toHaveCount(0);
});

test('X7. C3b 明細統計卡：待補登與遲到可點成篩選（再點取消）；「只看有問題（N）」帶人數', async ({
  page,
}) => {
  const dept = await createDept();
  await setShiftRuleApi(dept.id, '09:00', 0);
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const a = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工甲' });
  const b = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工乙' });
  const c = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工丙' });
  const dA = twDayOffset(-2);
  const dB = twDayOffset(-3);
  const dC = twDayOffset(-4);
  insertAttendance({
    user_id: a.id,
    date: dA,
    clock_in: twIso(dA, '09:00'),
    clock_out: twIso(dA, '09:00'),
    clockout_missing: 1,
  });
  insertAttendance({
    user_id: b.id,
    date: dB,
    clock_in: twIso(dB, '10:30'),
    clock_out: twIso(dB, '18:30'),
    duration_minutes: 480,
  });
  insertAttendance({
    user_id: c.id,
    date: dC,
    clock_in: twIso(dC, '08:50'),
    clock_out: twIso(dC, '17:50'),
    duration_minutes: 540,
  });

  await uiLogin(page, mgr);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);
  await page.getByTestId('att-subtab-detail').click();
  await expect(page.getByTestId(`att-day-row-${c.id}-${dC}`)).toBeVisible();
  await expect(page.getByTestId('att-filter-problem')).toBeVisible();
  await expect(
    page.locator('label', { has: page.getByTestId('att-filter-problem') })
  ).toContainText('只看有問題（2）');

  const rows = page.locator('[data-testid^="att-day-row-"]');
  await expect(rows).toHaveCount(3);
  await page.getByTestId('att-sum-pending').click();
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId(`att-day-row-${a.id}-${dA}`)).toBeVisible();
  await expect(page.getByTestId('att-sum-pending')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('att-sum-pending').click();
  await expect(rows).toHaveCount(3);

  await page.getByTestId('att-sum-late').click();
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId(`att-day-row-${b.id}-${dB}`)).toBeVisible();
  await page.getByTestId('att-sum-late').click();
  await expect(rows).toHaveCount(3);
});

test('X8. D1 主管首頁「今日出勤」小卡：沒設定上班時間顯示「尚未設定上班時間」；設定後有數字；點了進今日總覽', async ({
  page,
}) => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工甲' });

  await uiLogin(page, sup);
  const card = page.getByTestId('att-dash-card');
  await expect(card).toBeVisible();
  await expect(page.getByTestId('att-dash-unset')).toHaveText('尚未設定上班時間，請經理設定');
  await expect(page.getByTestId('att-dash-overdue')).toHaveText('—');
  await expect(page.getByTestId('att-dash-late')).toHaveText('—');
  await expect(page.getByTestId('att-dash-missing')).toHaveText('0');

  // 設定上班時間 00:00 後重新載入：沒到 2（主管與員工甲都還沒打卡）
  await setShiftRuleApi(dept.id, '00:00', 0);
  await page.reload();
  await expect(page.getByTestId('att-dash-card')).toBeVisible();
  await expect(page.getByTestId('att-dash-unset')).toHaveCount(0);
  await expect(page.getByTestId('att-dash-overdue')).toHaveText('2');
  await expect(page.getByTestId('att-dash-late')).toHaveText('0');

  // 點卡片：進部門資料的今日總覽
  await page.getByTestId('att-dash-card').click();
  await expect(page.getByTestId('att-tab')).toBeVisible();
  await expect(page.getByTestId('att-today-title')).toBeVisible();
});

test('X9. D1 員工首頁沒有「今日出勤」小卡', async ({ page }) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toBeVisible();
  await expect(page.getByTestId('att-dash-card')).toHaveCount(0);
});

test('X10. M4 匯出鈕寫明列數；有篩選時寫「匯出篩選後 N 列」', async ({ page }) => {
  const dept = await createDept();
  await setShiftRuleApi(dept.id, '09:00', 0);
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const a = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工甲' });
  const b = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工乙' });
  const dA = twDayOffset(-2);
  const dB = twDayOffset(-3);
  insertAttendance({
    user_id: a.id,
    date: dA,
    clock_in: twIso(dA, '09:00'),
    clock_out: twIso(dA, '09:00'),
    clockout_missing: 1,
  });
  insertAttendance({
    user_id: b.id,
    date: dB,
    clock_in: twIso(dB, '08:50'),
    clock_out: twIso(dB, '17:50'),
    duration_minutes: 540,
  });
  await uiLogin(page, mgr);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);
  await page.getByTestId('att-subtab-detail').click();
  await expect(page.getByTestId('att-export')).toContainText('匯出 2 列');
  await expect(page.getByTestId('att-export')).not.toContainText('篩選後');
  await page.getByTestId('att-sum-pending').click();
  await expect(page.getByTestId('att-export')).toContainText('匯出篩選後 1 列');
  await page.getByTestId('att-sum-pending').click();
  await expect(page.getByTestId('att-export')).toContainText('匯出 2 列');
  await page.getByTestId('att-filter-problem').check();
  await expect(page.getByTestId('att-export')).toContainText('匯出篩選後 1 列');
});

test('X11. M5–M8 文字與對比：首頁小卡「—」夠深、待補登標 30 天；補登整天面板標題與鈕名一致；沒設定的計數卡不整張半透明', async ({
  page,
}) => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  await uiLogin(page, sup);
  await expect(page.getByTestId('att-dash-card')).toContainText('待補登（30 天）');
  // 「—」用 slate-500（對比 4.76）而不是 slate-400
  await expect(page.getByTestId('att-dash-overdue')).toHaveText('—');
  await expect(page.getByTestId('att-dash-overdue')).toHaveClass(/text-slate-500/);

  await page.getByTestId('att-dash-card').click();
  await expect(page.getByTestId('att-tab')).toBeVisible();
  // 沒設定上班時間的計數卡：不用 opacity 降低文字對比
  const card = page.getByTestId('att-count-overdue');
  await expect(card).toHaveAttribute('aria-disabled', 'true');
  await expect(card).not.toHaveClass(/opacity-/);
  await expect(page.getByTestId('att-count-overdue-note')).toHaveText('未設定上班時間，請經理設定');

  // 補登整天：入口鈕名與面板標題一致
  await expect(page.getByTestId('att-manual-open')).toContainText('補登整天紀錄');
  await page.getByTestId('att-manual-open').click();
  await expect(page.getByTestId('att-manual-modal').getByRole('heading')).toHaveText(
    '補登整天紀錄'
  );
});

test('X12. M13 「重新整理」按下去有回饋：請求期間轉圈並暫時 disabled，結束後恢復', async ({
  page,
}) => {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  await uiLogin(page, mgr);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId('att-updated-at')).toBeVisible();

  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  await page.route('**/attendance/today**', async (route) => {
    await gate;
    await route.continue();
  });
  const btn = page.getByTestId('att-today-refresh');
  await btn.click();
  await expect(btn).toBeDisabled();
  await expect(btn).toHaveAttribute('aria-busy', 'true');
  await expect(btn.locator('svg')).toHaveClass(/animate-spin/);
  release();
  await expect(btn).toBeEnabled();
  await expect(btn.locator('svg')).not.toHaveClass(/animate-spin/);
});
