import { test, expect } from './fixtures';
import { createDept, createUser, createSchedule, call, uiLogin, openLeaves } from './helpers';

test.describe('排假', () => {
  test('12a. 員工送出下個月假表 → 主管「排假審核 (1)」→ 打開批准；主管自己的假表沒有審核鈕', async ({
    page,
    newCtx,
  }) => {
    const dept = await createDept();
    const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    await createSchedule(sup, [5, 12]); // 主管自己的假表（API）

    const { page: ep } = await newCtx();
    await uiLogin(ep, emp);
    await openLeaves(ep);
    await ep.getByTestId('tab-schedule').click();
    await ep.getByRole('button', { name: '提交排班', exact: true }).first().click();
    const dlg = ep.getByRole('dialog');
    await expect(dlg).toBeVisible();
    for (const d of ['3', '10', '17'])
      await dlg.getByRole('button', { name: d, exact: true }).click();
    await expect(dlg.getByRole('button', { name: /提交排班 \(3\/8 天\)/ })).toBeEnabled();
    await dlg.getByRole('button', { name: /提交排班 \(3\/8 天\)/ }).click();
    await expect(dlg).toHaveCount(0);

    await uiLogin(page, sup);
    await openLeaves(page);
    await page.getByTestId('tab-schedule').click();
    await expect(page.getByTestId('schedule-review-open')).toContainText('排假審核 (1)');
    await page.getByTestId('schedule-review-open').click();
    const empCard = page.getByTestId('schedule-card').filter({ hasText: emp.name });
    const supCard = page.getByTestId('schedule-card').filter({ hasText: sup.name });
    await expect(empCard).toBeVisible();
    await expect(empCard).toContainText('待審核');
    await expect(supCard).toBeVisible();
    await expect(supCard.getByTestId('schedule-approve')).toHaveCount(0);
    await expect(supCard.getByTestId('schedule-reject')).toHaveCount(0);
    await expect(supCard).toContainText('需由上一層主管審核');
    await empCard.getByTestId('schedule-approve').click();
    await expect(empCard).toContainText('已批准');
    await expect(page.getByTestId('schedule-review-open')).not.toContainText('(');
  });

  test('12b. 員工可撤回自己待審的假表（確認視窗為頁內元件，非原生）', async ({ page, guard }) => {
    const dept = await createDept();
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    await createSchedule(emp);
    await uiLogin(page, emp);
    await openLeaves(page);
    await page.getByTestId('tab-schedule').click();
    // 員工沒有權限列使用者（/api/users 403）：名單拿不到時，今日卡不可誤報「人力不足」
    await expect(page.getByTestId('roster-unknown')).toBeVisible();
    await expect(page.getByText('人力不足警告')).toHaveCount(0);
    await page.getByTestId('schedule-review-open').click();
    const c = page.getByTestId('schedule-card');
    await expect(c).toHaveCount(1);
    await expect(c).toContainText('待審核');
    // 自己的假表要顯示自己的名字，不是「未知用戶」
    await expect(c).toContainText(emp.name);
    await expect(c).not.toContainText('未知用戶');
    await c.getByTestId('schedule-withdraw').click();
    const confirm = page.getByTestId('confirm-dialog');
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('撤回');
    await page.getByTestId('confirm-ok').click();
    await expect(page.getByTestId('schedule-card')).toHaveCount(0);
    expect((await call('GET', '/schedules', emp.token)).json).toEqual([]); // 後端那列也真的刪了
    expect(guard.dialogs).toEqual([]);
  });

  test('12c. 主管駁回排假：頁內駁回視窗、原因必填', async ({ page, newCtx }) => {
    const dept = await createDept();
    const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    await createSchedule(emp);
    await uiLogin(page, sup);
    await openLeaves(page);
    await page.getByTestId('tab-schedule').click();
    await page.getByTestId('schedule-review-open').click();
    const c = page.getByTestId('schedule-card').filter({ hasText: emp.name });
    await c.getByTestId('schedule-reject').click();
    await expect(page.getByTestId('reject-modal')).toBeVisible();
    await expect(page.getByTestId('reject-confirm')).toBeDisabled();
    await page.getByTestId('reject-notes').fill('當月人手不足');
    await page.getByTestId('reject-confirm').click();
    await expect(c).toContainText('已駁回');
    await expect(c).toContainText('當月人手不足');
  });
});
