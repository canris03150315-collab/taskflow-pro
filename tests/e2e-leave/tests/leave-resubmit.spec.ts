import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  createLeave,
  insertLegacyLeave,
  call,
  uiLogin,
  openLeaves,
  gotoTab,
  myLeaveRow,
  leavesOf,
  nextWindow,
  dayOffset,
} from './helpers';

test.describe('被駁回請假改期重送', () => {
  test('rs1. 駁回 → 出現「改期重送」→ 面板帶入假別／原因／駁回原因／原日期 → 改期送出 → 新單 PENDING、舊單仍 REJECTED', async ({
    page,
  }) => {
    const dept = await createDept();
    const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    const w = nextWindow(2);
    const oldId = await createLeave(emp, {
      start: w.start,
      end: w.end,
      type: 'SICK',
      reason: '看醫生',
    });
    const rj = await call('POST', `/leaves/${oldId}/reject`, sup.token, {
      approval_notes: '當天人力不足請改期',
    });
    expect(rj.status).toBe(200);

    await uiLogin(page, emp);
    await openLeaves(page);
    await gotoTab(page, 'mine');
    const oldRow = myLeaveRow(page, oldId);
    await expect(oldRow).toHaveAttribute('data-status', 'REJECTED');
    await oldRow.getByTestId('leave-resubmit').click();

    // 面板帶入：駁回原因、假別、原因、原日期（原開始日還沒過）
    const sheet = page.getByTestId('leave-apply-sheet');
    await expect(sheet.getByTestId('leave-resubmit-notice')).toContainText(
      '上次被駁回：當天人力不足請改期'
    );
    await expect(sheet.getByTestId('leave-type-SICK')).toHaveAttribute('aria-pressed', 'true');
    await expect(sheet.locator('#leave-reason')).toHaveValue('看醫生');
    await expect(sheet.getByTestId('leave-start')).toHaveValue(w.start);
    await expect(sheet.getByTestId('leave-end')).toHaveValue(w.end);

    // 改期後送出
    const w2 = nextWindow(2);
    await sheet.getByTestId('leave-start').fill(w2.start);
    await sheet.getByTestId('leave-end').fill(w2.end);
    await sheet.getByTestId('leave-apply-submit').click();
    await expect(sheet).toHaveCount(0);

    await expect.poll(async () => (await leavesOf(emp)).length).toBe(2);
    const all = await leavesOf(emp);
    const fresh = all.find((l) => l.id !== oldId)!;
    expect(fresh.status).toBe('PENDING');
    expect(fresh.start_date).toBe(w2.start);
    expect(fresh.leave_type).toBe('SICK');
    expect(fresh.reason).toBe('看醫生');
    await expect(myLeaveRow(page, fresh.id)).toHaveAttribute('data-status', 'PENDING');
    await expect(myLeaveRow(page, oldId)).toHaveAttribute('data-status', 'REJECTED');
  });

  test('rs2. 原開始日已過 → 面板日期為空、送出鈕停用；選了新日期後可送出', async ({ page }) => {
    const dept = await createDept();
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    const past = dayOffset(-5);
    const oldId = insertLegacyLeave({
      user_id: emp.id,
      department_id: dept.id,
      leave_type: 'PERSONAL',
      start_date: past,
      status: 'REJECTED',
      reason: '家裡有事',
    });

    await uiLogin(page, emp);
    await openLeaves(page);
    await gotoTab(page, 'mine');
    // 已過日期的紀錄預設收在「較早」，先展開
    const row = myLeaveRow(page, oldId);
    if (!(await row.isVisible())) await page.getByText(/較早/).first().click();
    await row.getByTestId('leave-resubmit').click();

    const sheet = page.getByTestId('leave-apply-sheet');
    await expect(sheet.getByTestId('leave-type-PERSONAL')).toHaveAttribute('aria-pressed', 'true');
    await expect(sheet.locator('#leave-reason')).toHaveValue('家裡有事');
    await expect(sheet.getByTestId('leave-apply-submit')).toBeDisabled();
    const w = nextWindow(1);
    await sheet.getByTestId('leave-date-custom').click();
    await sheet.getByTestId('leave-start').fill(w.start);
    await expect(sheet.getByTestId('leave-apply-submit')).toBeEnabled();
  });

  test('rs3. 待審與已批准的請假沒有「改期重送」鈕', async ({ page }) => {
    const dept = await createDept();
    const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    const pendingId = await createLeave(emp, nextWindow(1));
    const approvedId = await createLeave(emp, nextWindow(1));
    const ap = await call('POST', `/leaves/${approvedId}/approve`, sup.token, {});
    expect(ap.status).toBe(200);

    await uiLogin(page, emp);
    await openLeaves(page);
    await gotoTab(page, 'mine');
    await expect(myLeaveRow(page, pendingId)).toHaveAttribute('data-status', 'PENDING');
    await expect(myLeaveRow(page, approvedId)).toHaveAttribute('data-status', 'APPROVED');
    await expect(page.getByTestId('leave-resubmit')).toHaveCount(0);
  });
});
