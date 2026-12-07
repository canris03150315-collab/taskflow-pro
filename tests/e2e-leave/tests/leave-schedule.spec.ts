import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  createSchedule,
  call,
  uiLogin,
  openLeaves,
  gotoTab,
  openInbox,
  myScheduleRow,
  schedulesOf,
} from './helpers';

test.describe('排休', () => {
  test('12a. 員工送出下個月排休 → 主管「待我審核 (1)」→ 打開批准；主管自己的排休不在收件匣、沒有審核鈕', async ({
    page,
    newCtx,
  }) => {
    const dept = await createDept();
    const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    await createSchedule(sup, [5, 12]); // 主管自己的排休（API）
    const supSchedule = (await schedulesOf(sup))[0];

    const { page: ep } = await newCtx();
    await uiLogin(ep, emp);
    await openLeaves(ep);
    await gotoTab(ep, 'mine');
    await ep.getByTestId('schedule-open').click();
    const dlg = ep.getByRole('dialog');
    await expect(dlg).toBeVisible();
    for (const d of ['3', '10', '17']) await dlg.getByTestId(`day-${d}`).click();
    await expect(dlg.getByTestId('schedule-picked-count')).toHaveText('已選 3／上限 8 天');
    await expect(dlg.getByTestId('schedule-submit')).toBeEnabled();
    await dlg.getByTestId('schedule-submit').click();
    await expect(dlg).toHaveCount(0);

    await uiLogin(page, sup);
    await openLeaves(page);
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (1)');
    await openInbox(page, 'schedule');
    const empCard = page.getByTestId('schedule-card').filter({ hasText: emp.name });
    await expect(empCard).toBeVisible();
    await expect(empCard).toHaveAttribute('data-status', 'PENDING');
    await expect(empCard.getByTestId('status-chip')).toContainText('待審');
    // 主管自己的排休不在收件匣，只在「我的假」，沒有批准／駁回鈕、有提示
    await expect(page.getByTestId('schedule-card').filter({ hasText: sup.name })).toHaveCount(0);
    await gotoTab(page, 'mine');
    const supRow = myScheduleRow(page, supSchedule.id);
    await expect(supRow).toBeVisible();
    await expect(supRow.getByTestId('schedule-approve')).toHaveCount(0);
    await expect(supRow.getByTestId('schedule-reject')).toHaveCount(0);
    await expect(supRow).toContainText('需由上一層主管審核');
    await openInbox(page, 'schedule');
    await empCard.getByTestId('schedule-approve').click();
    await expect(empCard).toHaveAttribute('data-status', 'APPROVED'); // 動作後卡片留在原位
    await expect(empCard).toContainText('已批准');
    await expect(page.getByTestId('tab-review')).not.toContainText('(');
  });

  test('12b. 員工可撤回自己待審的排休（確認視窗為頁內元件，非原生）', async ({ page, guard }) => {
    const dept = await createDept();
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    await createSchedule(emp);
    await uiLogin(page, emp);
    await openLeaves(page);
    // 員工沒有權限列使用者（/api/users 403）：名單拿不到時，班表不可誤報「人力不足」
    await gotoTab(page, 'team');
    await expect(page.getByTestId('roster-unknown')).toBeVisible();
    await expect(page.getByTestId('team-today-summary')).toHaveCount(0);
    await expect(page.getByText('人力不足警告')).toHaveCount(0);
    // 自己的名字不可顯示成「未知用戶」（整頁都不出現）
    await expect(page.getByText('未知用戶')).toHaveCount(0);
    await gotoTab(page, 'mine');
    const row = page.getByTestId('my-schedule-row');
    await expect(row).toHaveCount(1);
    await expect(row).toHaveAttribute('data-status', 'PENDING');
    await expect(row.getByTestId('status-chip')).toContainText('待審');
    await expect(page.getByText('未知用戶')).toHaveCount(0);
    await row.getByTestId('schedule-withdraw').click();
    const confirm = page.getByTestId('confirm-dialog');
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText('撤回');
    await page.getByTestId('confirm-ok').click();
    await expect(page.getByTestId('my-schedule-row')).toHaveCount(0);
    expect((await call('GET', '/schedules', emp.token)).json).toEqual([]); // 後端那列也真的刪了
    expect(guard.dialogs).toEqual([]);
  });

  test('12c. 主管駁回排休：頁內駁回視窗、原因必填', async ({ page }) => {
    const dept = await createDept();
    const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    await createSchedule(emp);
    await uiLogin(page, sup);
    await openLeaves(page);
    await openInbox(page, 'schedule');
    const c = page.getByTestId('schedule-card').filter({ hasText: emp.name });
    await c.getByTestId('schedule-reject').click();
    await expect(page.getByTestId('reject-modal')).toBeVisible();
    await expect(page.getByTestId('reject-confirm')).toBeDisabled();
    await page.getByTestId('reject-notes').fill('當月人手不足');
    await page.getByTestId('reject-confirm').click();
    await expect(c).toHaveAttribute('data-status', 'REJECTED');
    await expect(c).toContainText('已駁回');
    await expect(c).toContainText('當月人手不足');
  });
});
