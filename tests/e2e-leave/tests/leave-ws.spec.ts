import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  createSchedule,
  call,
  uiLogin,
  openLeaves,
  gotoTab,
  myScheduleRow,
  schedulesOf,
} from './helpers';

// 等待上限一律 8 秒（遠小於 60 秒輪詢），才能證明畫面是被推播更新、不是被輪詢更新
const PUSH_WAIT = { timeout: 8_000 };

test.describe('排休即時推播', () => {
  test('ws1. 員工送排休 → 審核者不重新整理，tab-review 與側欄數字變 1', async ({
    page,
    newCtx,
  }) => {
    const dept = await createDept();
    const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });

    await uiLogin(page, sup);
    await openLeaves(page);
    await expect(page.getByTestId('tab-review')).not.toContainText('(');
    await expect(page.getByTestId('nav-leaves-badge')).toHaveCount(0);

    // 員工在另一個瀏覽器 context 登入並送出排休（走畫面，不是直接打 API）
    const { page: ep } = await newCtx();
    await uiLogin(ep, emp);
    await openLeaves(ep);
    await gotoTab(ep, 'mine');
    await ep.getByTestId('schedule-open').click();
    const dlg = ep.getByRole('dialog');
    await expect(dlg).toBeVisible();
    await dlg.getByTestId('day-3').click();
    await dlg.getByTestId('schedule-submit').click();
    await expect(dlg).toHaveCount(0);

    // 審核者的畫面完全沒動過，5 秒內數字就要變 1
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (1)', PUSH_WAIT);
    await expect(page.getByTestId('nav-leaves-badge')).toHaveText('1', PUSH_WAIT);
  });

  test('ws2. 審核者批准 → 員工停在「我的假」，該列 data-status 變 APPROVED', async ({ page }) => {
    const dept = await createDept();
    const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    await createSchedule(emp, [3]);
    const sch = (await schedulesOf(emp))[0];

    await uiLogin(page, emp);
    await openLeaves(page);
    await gotoTab(page, 'mine');
    const row = myScheduleRow(page, sch.id);
    await expect(row).toHaveAttribute('data-status', 'PENDING');

    // 主管用 API 批准（員工那邊沒有任何操作）
    const r = await call('POST', `/schedules/${sch.id}/approve`, sup.token, {});
    expect(r.status).toBe(200);
    await expect(row).toHaveAttribute('data-status', 'APPROVED', PUSH_WAIT);
  });

  test('ws3. 員工撤回待審排休 → 審核者的待審數字回到 0', async ({ page }) => {
    const dept = await createDept();
    const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    await createSchedule(emp, [3]);
    const sch = (await schedulesOf(emp))[0];

    await uiLogin(page, sup);
    await openLeaves(page);
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (1)');

    const r = await call('DELETE', `/schedules/${sch.id}`, emp.token);
    expect(r.status).toBe(200);
    await expect(page.getByTestId('tab-review')).not.toContainText('(', PUSH_WAIT);
  });
});
