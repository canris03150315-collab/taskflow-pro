import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import {
  createDept,
  createUser,
  createLeave,
  createSchedule,
  nextWindow,
  call,
  uiLogin,
  submitLogin,
  openLeaves,
  gotoTab,
  myLeaveRow,
  scheduleCard,
  schedulesOf,
  TestUser,
} from './helpers';

/** A1-2 新增案例：自動切分頁時序（N3、N4）、結果提示（N11-N13）、側欄待審數（N14）、摘要卡優先序（N18）。 */
async function world() {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  return { dept, sup, emp };
}

/** 登入但不等「假單回應」：測延遲回應時不能用 submitLogin（它會等 GET /api/leaves 回來）。 */
async function rawLogin(page: Page, u: TestUser) {
  await page.goto('/');
  await page.getByPlaceholder('請輸入您的員工帳號').fill(u.username);
  await page.getByPlaceholder('請輸入登入密碼').fill(u.password);
  await page.getByRole('button', { name: '登入系統' }).click();
  await expect(page.getByRole('button', { name: '登出系統' })).toBeVisible();
}

/** 延遲 GET /api/leaves（只動清單，不動 /leaves/rules 等子路徑）。 */
async function delayLeaves(page: Page, ms: number) {
  await page.route(/\/api\/leaves$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await new Promise((r) => setTimeout(r, ms));
    await route.continue();
  });
}

/** 重新整理後回到假表頁（必要時重新登入）。 */
async function reopen(page: Page, u: TestUser) {
  await page.reload();
  if (
    await page
      .getByPlaceholder('請輸入您的員工帳號')
      .isVisible()
      .catch(() => false)
  ) {
    await submitLogin(page, u.username, u.password);
  } else {
    await expect(page.getByRole('button', { name: '登出系統' })).toBeVisible();
  }
  await openLeaves(page);
}

/** 模擬「回到前景」：派發 visibilitychange（不等 60 秒計時器）。 */
const backToForeground = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

test.describe('A1-2 新增案例', () => {
  test('N3. 資料晚到：審核者先落在「我的假」，待審資料到了自動切到「待我審核」一次', async ({
    page,
  }) => {
    const { sup, emp } = await world();
    await createLeave(emp, { start: nextWindow().start });
    await delayLeaves(page, 2500);
    await rawLogin(page, sup);
    await openLeaves(page);
    await expect(page.getByTestId('tab-mine')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('tab-review')).not.toContainText('(');
    await expect(page.getByTestId('tab-review')).toHaveAttribute('aria-selected', 'true', {
      timeout: 10_000,
    });
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (1)');
  });

  test('N4. 手動點過就不再切；自動切過一次後切回「我的假」，之後再有待審也不再切', async ({
    page,
    newCtx,
  }) => {
    const { sup, emp } = await world();
    await createLeave(emp, { start: nextWindow().start });

    // (1) 資料晚到之前手動點了「部門班表」→ 資料到了也不切走
    await delayLeaves(page, 2500);
    await rawLogin(page, sup);
    await openLeaves(page);
    await gotoTab(page, 'team');
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (1)', {
      timeout: 10_000,
    });
    await page.waitForTimeout(500);
    await expect(page.getByTestId('tab-team')).toHaveAttribute('aria-selected', 'true');

    // (2) 另一個瀏覽器：自動切過一次 → 手動切回「我的假」→ 新增待審 → 回到前景 → 仍停在「我的假」
    const { page: p2 } = await newCtx();
    await uiLogin(p2, sup);
    await openLeaves(p2);
    await expect(p2.getByTestId('tab-review')).toHaveAttribute('aria-selected', 'true');
    await gotoTab(p2, 'mine');
    await createLeave(emp, { start: nextWindow().start });
    await backToForeground(p2);
    await expect(p2.getByTestId('tab-review')).toContainText('待我審核 (2)');
    await expect(p2.getByTestId('tab-mine')).toHaveAttribute('aria-selected', 'true');
  });

  test('N11. 新結果：批准後員工重新進頁看到「新結果」＋小圓點；停留 3 秒或離開分頁後消失', async ({
    page,
  }) => {
    const { sup, emp } = await world();
    const a = await createLeave(emp, { start: nextWindow().start });
    await uiLogin(page, emp);
    await openLeaves(page);
    await expect(myLeaveRow(page, a)).toHaveAttribute('data-status', 'PENDING');
    await expect(page.getByTestId('result-new')).toHaveCount(0);
    await expect(page.getByTestId('tab-mine-dot')).toHaveCount(0);
    await page.waitForTimeout(500); // 讓第一次基準寫入

    expect((await call('POST', `/leaves/${a}/approve`, sup.token, {})).status).toBeLessThan(300);
    await reopen(page, emp);
    await expect(myLeaveRow(page, a)).toHaveAttribute('data-status', 'APPROVED');
    await expect(myLeaveRow(page, a).getByTestId('result-new')).toHaveText('新結果');
    await expect(page.getByTestId('tab-mine-dot')).toBeVisible();
    // 停留滿 3 秒 → 寫回已看過
    await expect(page.getByTestId('result-new')).toHaveCount(0, { timeout: 8000 });
    await expect(page.getByTestId('tab-mine-dot')).toHaveCount(0);

    // 離開分頁也算看過
    const b = await createLeave(emp, { start: nextWindow().start });
    await reopen(page, emp);
    await expect(myLeaveRow(page, b)).toHaveAttribute('data-status', 'PENDING');
    await page.waitForTimeout(3600); // 基準：b 的 PENDING 已寫入
    expect((await call('POST', `/leaves/${b}/approve`, sup.token, {})).status).toBeLessThan(300);
    await reopen(page, emp);
    await expect(myLeaveRow(page, b).getByTestId('result-new')).toBeVisible();
    await gotoTab(page, 'team');
    await gotoTab(page, 'mine');
    await expect(page.getByTestId('result-new')).toHaveCount(0);
    await expect(page.getByTestId('tab-mine-dot')).toHaveCount(0);
  });

  test('N12. 全新瀏覽器（沒有紀錄）有多張歷史單 → 沒有任何「新結果」與小圓點', async ({
    newCtx,
  }) => {
    const { sup, emp } = await world();
    const a = await createLeave(emp, { start: nextWindow().start });
    const b = await createLeave(emp, { start: nextWindow().start });
    await createLeave(emp, { start: nextWindow().start });
    await call('POST', `/leaves/${a}/approve`, sup.token, {});
    await call('POST', `/leaves/${b}/reject`, sup.token, { approval_notes: '人手不足' });
    await createSchedule(emp, [5, 12]);
    const sid = (await schedulesOf(emp))[0].id;
    await call('POST', `/schedules/${sid}/approve`, sup.token, {});

    const { page } = await newCtx();
    await uiLogin(page, emp);
    await openLeaves(page);
    await expect(myLeaveRow(page, a)).toHaveAttribute('data-status', 'APPROVED');
    await expect(myLeaveRow(page, b)).toHaveAttribute('data-status', 'REJECTED');
    await expect(page.getByTestId('result-new')).toHaveCount(0);
    await expect(page.getByTestId('tab-mine-dot')).toHaveCount(0);
    await page.waitForTimeout(1000);
    await expect(page.getByTestId('result-new')).toHaveCount(0);
  });

  test('N13. 同一瀏覽器換人登入：甲看過的結果，乙仍會看到（鍵含使用者 id）', async ({ page }) => {
    const { dept, sup, emp } = await world();
    const emp2 = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工乙' });
    const a = await createLeave(emp, { start: nextWindow().start });
    const b = await createLeave(emp2, { start: nextWindow().start });

    const logout = async () => {
      await page.getByRole('button', { name: '登出系統' }).click();
      await expect(page.getByPlaceholder('請輸入您的員工帳號')).toBeVisible();
    };
    // 兩人各自先進頁一次（寫下各自的基準：待審）
    await uiLogin(page, emp);
    await openLeaves(page);
    await expect(myLeaveRow(page, a)).toBeVisible();
    await page.waitForTimeout(500);
    await logout();
    await page.goto('/');
    await submitLogin(page, emp2.username, emp2.password);
    await openLeaves(page);
    await expect(myLeaveRow(page, b)).toBeVisible();
    await page.waitForTimeout(500);
    await logout();

    await call('POST', `/leaves/${a}/approve`, sup.token, {});
    await call('POST', `/leaves/${b}/approve`, sup.token, {});

    // 甲看到並看過（等它消失）
    await page.goto('/');
    await submitLogin(page, emp.username, emp.password);
    await openLeaves(page);
    await expect(myLeaveRow(page, a).getByTestId('result-new')).toBeVisible();
    await expect(page.getByTestId('result-new')).toHaveCount(0, { timeout: 8000 });
    await logout();

    // 乙仍然看得到自己的新結果
    await page.goto('/');
    await submitLogin(page, emp2.username, emp2.password);
    await openLeaves(page);
    await expect(myLeaveRow(page, b).getByTestId('result-new')).toBeVisible();
  });

  test('N14. 側欄待審數：與 tab-review (N) 相同（桌面）、審完歸零、回到前景會更新', async ({
    page,
  }) => {
    const { sup, emp } = await world();
    const lid = await createLeave(emp, { start: nextWindow().start });
    await createSchedule(emp, [6, 13]);
    await uiLogin(page, sup);

    const badge = page.getByTestId('nav-leaves-badge');
    await expect(badge).toHaveText('2');
    await expect(page.getByTestId('nav-leaves')).toHaveAttribute(
      'aria-label',
      '假表管理，2 筆待審'
    );
    await openLeaves(page);
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (2)');

    // 審完歸零：兩邊同時消失
    const sid = (await schedulesOf(emp))[0].id;
    await page.getByTestId('leave-card').getByTestId('leave-approve').click();
    await expect(badge).toHaveText('1');
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (1)');
    await scheduleCard(page, sid).getByTestId('schedule-approve').click();
    await expect(badge).toHaveCount(0);
    await expect(page.getByTestId('tab-review')).not.toContainText('(');
    await expect(page.getByTestId('nav-leaves')).not.toHaveAttribute('aria-label', /待審/);
    expect(lid).toBeTruthy();

    // 別人新送一張請假＋一張排休 → 回到前景後數字更新（不等 60 秒計時器）
    await createLeave(emp, { start: nextWindow().start });
    await backToForeground(page);
    await expect(badge).toHaveText('1');
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (1)');
  });

  test('N14b. 側欄待審數：手機選單（開漢堡）也讀得到，數字與 tab-review 相同', async ({
    newCtx,
  }) => {
    const { sup, emp } = await world();
    await createLeave(emp, { start: nextWindow().start });
    await createSchedule(emp, [7]);
    const { page } = await newCtx({
      viewport: { width: 375, height: 812 },
      isMobile: true,
      hasTouch: true,
    });
    await page.goto('/');
    await submitLogin(page, sup.username, sup.password, true);
    await page.locator('header button.md\\:hidden').first().click();
    await expect(page.getByTestId('nav-leaves-badge')).toBeVisible();
    await expect(page.getByTestId('nav-leaves-badge')).toHaveText('2');
    await page.getByTestId('nav-leaves').click();
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (2)');
  });

  test('N14c. 員工（非審核者）沒有側欄數字', async ({ page }) => {
    const { emp } = await world();
    await createLeave(emp, { start: nextWindow().start });
    await uiLogin(page, emp);
    await expect(page.getByTestId('nav-leaves')).toBeVisible();
    await expect(page.getByTestId('nav-leaves-badge')).toHaveCount(0);
  });

  test('N18. 同月排休摘要卡優先序：待審 > 已批准 > 最新駁回；取消視同沒有', async ({
    page,
    newCtx,
  }) => {
    const { sup, emp } = await world();
    await createSchedule(emp, [3, 10]);
    const sid = (await schedulesOf(emp))[0].id;
    await call('POST', `/schedules/${sid}/reject`, sup.token, { review_notes: '人手不足' });
    await uiLogin(page, emp);
    await openLeaves(page);
    const sum = page.getByTestId('schedule-summary-card');
    await expect(sum).toContainText('被駁回：人手不足');

    // 再送一張同月排休 → 待審優先
    await createSchedule(emp, [4, 11]);
    await reopen(page, emp);
    await expect(sum).toContainText('待審中，共 2 天');

    // 批准它 → 已批准優先於較舊的駁回
    const pend = (await schedulesOf(emp)).find((s: any) => s.status === 'PENDING');
    await call('POST', `/schedules/${pend.id}/approve`, sup.token, {});
    await reopen(page, emp);
    await expect(sum).toContainText('已批准，共 2 天');

    // 另一人：送出後自己取消 → 視同沒有
    const emp2 = await createUser({
      role: 'EMPLOYEE',
      department: sup.department,
      label: '員工丙',
    });
    await createSchedule(emp2, [8]);
    const s2 = (await schedulesOf(emp2))[0];
    expect((await call('DELETE', `/schedules/${s2.id}`, emp2.token)).status).toBeLessThan(300);
    const { page: p2 } = await newCtx();
    await uiLogin(p2, emp2);
    await openLeaves(p2);
    await expect(p2.getByTestId('schedule-summary-card')).toContainText('尚未提交');
  });
});
