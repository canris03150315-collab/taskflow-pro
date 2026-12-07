import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  createSchedule,
  nextMonth,
  call,
  bossToken,
  uiLogin,
  openLeaves,
  gotoTab,
  openInbox,
  myScheduleRow,
  schedulesOf,
  insertSchedule,
} from './helpers';

/** 終審修正案例（C1、M2、I1、I2、I3、M3、M4）。 */
async function world() {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  return { dept, sup, emp };
}

const pastMonth = () => {
  const t = new Date();
  const d = new Date(t.getFullYear(), t.getMonth() - 1, 1);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
};

const fail500 = async (page: any) =>
  page.route(/\/api\/schedules$/, async (route: any) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: '伺服器暫時失敗' }),
    });
  });

test.describe('終審修正', () => {
  test('C1. 過去月份的待審排休：沒有「修改」（會整筆消失），仍可「撤回」', async ({ page }) => {
    const { dept, emp } = await world();
    const p = pastMonth();
    const id = insertSchedule({
      user_id: emp.id,
      department_id: dept.id,
      ...p,
      days: [2, 9],
      status: 'PENDING',
    });
    await uiLogin(page, emp);
    await openLeaves(page);
    await page.getByTestId('earlier-records').click(); // 過去月份收在「較早的紀錄」
    const row = myScheduleRow(page, id);
    await expect(row).toHaveAttribute('data-status', 'PENDING');
    await expect(row.getByTestId('schedule-withdraw')).toBeVisible();
    await expect(row.getByTestId('schedule-edit')).toHaveCount(0);
  });

  test('M2. 已駁回的排休：過去月份、或同月已有待審／已批准單 → 不顯示「修改後重送」', async ({
    page,
    newCtx,
  }) => {
    const { dept, sup, emp } = await world();
    // (a) 過去月份的已駁回
    const p = pastMonth();
    const past = insertSchedule({
      user_id: emp.id,
      department_id: dept.id,
      ...p,
      days: [2],
      status: 'REJECTED',
    });
    // (b) 下個月：駁回後又送了一張新的（待審）
    await createSchedule(emp, [3, 10]);
    const first = (await schedulesOf(emp)).find(
      (s: any) => s.year !== p.year || s.month !== p.month
    );
    await call('POST', `/schedules/${first.id}/reject`, sup.token, { review_notes: '不行' });
    await createSchedule(emp, [4, 11]);

    await uiLogin(page, emp);
    await openLeaves(page);
    await page.getByTestId('earlier-records').click();
    await expect(myScheduleRow(page, past)).toHaveAttribute('data-status', 'REJECTED');
    await expect(myScheduleRow(page, past).getByTestId('schedule-resubmit')).toHaveCount(0);
    await expect(myScheduleRow(page, first.id)).toHaveAttribute('data-status', 'REJECTED');
    await expect(myScheduleRow(page, first.id).getByTestId('schedule-resubmit')).toHaveCount(0);

    // (c) 摘要卡同條件：下個月只有已駁回（沒有待審／已批准）時才顯示「修改後重送」
    const emp2 = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工乙' });
    await createSchedule(emp2, [5]);
    const s2 = (await schedulesOf(emp2))[0];
    await call('POST', `/schedules/${s2.id}/reject`, sup.token, { review_notes: '不行' });
    const { page: p2 } = await newCtx();
    await uiLogin(p2, emp2);
    await openLeaves(p2);
    await expect(p2.getByTestId('schedule-summary-card').getByTestId('schedule-open')).toHaveText(
      '修改後重送'
    );
  });

  test('I1. 修改流程中：送出中不可關；「原申請已撤回」時關閉要先確認；失敗有明確 toast', async ({
    page,
    guard,
  }) => {
    guard.expectError(/status of 500|提交失敗|Request failed: POST [/]schedules/);
    const { emp } = await world();
    await createSchedule(emp, [3, 10]);
    const old = (await schedulesOf(emp))[0];
    await uiLogin(page, emp);
    await openLeaves(page);

    // (a) 送出中（撤回請求被拖慢）：Esc、X、點背景都無效
    await myScheduleRow(page, old.id).getByTestId('schedule-edit').click();
    await page.getByTestId('day-17').click();
    await fail500(page);
    await page.route(new RegExp(`/api/schedules/${old.id}$`), async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    await page.getByTestId('schedule-submit').click();
    await page.keyboard.press('Escape');
    await page.getByTestId('sheet-backdrop').click({ position: { x: 5, y: 5 } });
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByTestId('sheet-close')).toBeDisabled();

    // (b) 新單失敗後：toast 明確、面板留著；Esc 先出現確認，取消後面板仍在
    await expect(page.getByTestId('sheet-error')).toContainText('原申請已撤回，請再按一次送出');
    await expect(page.getByText('原申請已撤回，但新的排休沒有送出，請重新提交')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('confirm-dialog')).toContainText(
      '原申請已撤回、新的還沒送出，確定要離開嗎？離開後這個月的排休需要重新提交。'
    );
    await page.getByTestId('confirm-cancel').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    // 確定離開 → 面板關閉
    await page.keyboard.press('Escape');
    await page.getByTestId('confirm-ok').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('I2a. 規則草稿按取消不汙染：班表規則小字與選日面板上限都不變', async ({ page }) => {
    const { sup } = await world();
    await uiLogin(page, sup);
    await openLeaves(page);
    await gotoTab(page, 'team');
    const line = page.getByTestId('team-rules-line');
    await expect(line).toContainText('每月最多 8 天排休');
    await page.getByTestId('rules-open').click();
    await page.getByRole('dialog').locator('input[type="number"]').nth(0).fill('3');
    await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(line).toContainText('每月最多 8 天排休');
    await gotoTab(page, 'mine');
    await page.getByTestId('schedule-open').click();
    await expect(page.getByTestId('schedule-picked-count')).toHaveText('已選 0／上限 8 天');
  });

  test('I2b. 選日面板的上限用「本人部門」的規則，不是班表分頁正在看的部門', async ({ page }) => {
    const deptA = await createDept();
    const deptB = await createDept();
    const boss = await createUser({ role: 'BOSS', department: deptA.id, label: '老闆' });
    const put = await call('PUT', `/schedules/rules/${deptB.id}`, bossToken(), {
      max_days_per_month: 5,
      submission_deadline: 25,
      min_on_duty_staff: 3,
    });
    expect(put.status).toBeLessThan(300);
    await uiLogin(page, boss);
    await openLeaves(page);
    await gotoTab(page, 'team');
    await page.getByTestId('dept-select').selectOption(deptB.id);
    await expect(page.getByTestId('team-rules-line')).toContainText('每月最多 5 天排休');
    await gotoTab(page, 'mine');
    await page.getByTestId('schedule-open').click();
    await expect(page.getByTestId('schedule-picked-count')).toHaveText('已選 0／上限 8 天');
  });

  test('I3. 收件匣停著時，別人送新排休＋回到前景 → 卡片數與 tab-review (N) 一致', async ({
    page,
  }) => {
    const { dept, sup, emp } = await world();
    const emp2 = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工乙' });
    await createSchedule(emp, [3]);
    await uiLogin(page, sup);
    await openLeaves(page);
    await expect(page.getByTestId('tab-review')).toHaveAttribute('aria-selected', 'true');
    await openInbox(page, 'schedule');
    await expect(page.getByTestId('schedule-card')).toHaveCount(1);

    await createSchedule(emp2, [5]);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (2)');
    await expect(page.getByTestId('schedule-card')).toHaveCount(2);
  });

  test('M3. 已刪除／找不到的使用者：卡片顯示「未知用戶」，不是原始 id', async ({ page }) => {
    const { dept, sup } = await world();
    const nm = nextMonth();
    const ghost = `ghost-${Date.now()}`;
    insertSchedule({
      user_id: ghost,
      department_id: dept.id,
      year: nm.year,
      month: nm.month,
      days: [6],
      status: 'PENDING',
    });
    await uiLogin(page, sup);
    await openLeaves(page);
    await gotoTab(page, 'review');
    await openInbox(page, 'schedule');
    const c = page.getByTestId('schedule-card');
    await expect(c).toHaveCount(1);
    await expect(c).toContainText('未知用戶');
    await expect(c).not.toContainText(ghost);
    // 姓名搜尋不會因為沒有姓名而壞掉（BOSS 才有搜尋框，這裡只確認頁面沒有錯誤）
  });

  test('M4. 批准送出中：同卡的駁回鈕與選單也鎖住；重複批准回 409 不跳錯誤 toast', async ({
    page,
    guard,
  }) => {
    guard.expectError(/status of 409|批准失敗|Request failed: POST [/]schedules/);
    const { dept, sup, emp } = await world();
    const emp2 = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工乙' });
    await createSchedule(emp, [3]);
    await createSchedule(emp2, [5]);
    const [a, b] = await Promise.all([schedulesOf(emp), schedulesOf(emp2)]);
    await uiLogin(page, sup);
    await openLeaves(page);
    await openInbox(page, 'schedule');

    // (a) 拖慢批准：期間同一張卡的駁回鈕與選單 disabled
    await page.route(new RegExp(`/api/schedules/${a[0].id}/approve$`), async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      await route.continue();
    });
    const ca = page.locator(`[data-testid="schedule-card"][data-schedule-id="${a[0].id}"]`);
    await ca.getByTestId('schedule-approve').click();
    await expect(ca.getByTestId('schedule-reject')).toBeDisabled();
    await expect(ca.getByTestId('card-menu')).toBeDisabled();
    await expect(ca).toHaveAttribute('data-status', 'APPROVED');

    // (b) 批准回 409「已被處理」：不跳錯誤 toast，靜默重新載入
    await page.route(new RegExp(`/api/schedules/${b[0].id}/approve$`), async (route) => {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ error: '此排班已被處理' }),
      });
    });
    const cb = page.locator(`[data-testid="schedule-card"][data-schedule-id="${b[0].id}"]`);
    await cb.getByTestId('schedule-approve').click();
    await page.waitForTimeout(800);
    await expect(page.getByText('此排班已被處理')).toHaveCount(0);
  });
});
