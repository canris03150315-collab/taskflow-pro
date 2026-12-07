import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  createLeave,
  nextWindow,
  uiLogin,
  submitLogin,
  openLeaves,
  gotoTab,
  card,
  myLeaveRow,
  leavesOf,
  dayOffset,
} from './helpers';

test.describe('員工申請與即時更新', () => {
  test('8. 即時更新：員工在另一個 context 送出特休，主管畫面不重整數秒內多一張卡', async ({
    page,
    newCtx,
  }) => {
    const dept = await createDept();
    const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    await uiLogin(page, sup);
    await openLeaves(page);
    // 主管沒有待審 → 預設在「我的假」；手動點「待我審核」（點過就不會被自動切走）
    await gotoTab(page, 'review');
    await expect(page.getByTestId('leave-card')).toHaveCount(0);
    await page.evaluate(() => ((window as any).__noReload = 'same-document'));

    const { page: ep } = await newCtx();
    await uiLogin(ep, emp);
    await openLeaves(ep);
    await gotoTab(ep, 'mine');
    await ep.getByTestId('leave-apply-open').click();
    const w = nextWindow();
    await ep.getByTestId('leave-date-custom').click();
    await ep.getByTestId('leave-start').fill(w.start);
    await ep.getByTestId('leave-end').fill(w.start);
    await ep.getByTestId('leave-apply-submit').click();
    await expect(ep.getByTestId('my-leave-row')).toHaveCount(1);

    // 主管這邊不碰任何東西
    await expect(page.getByTestId('leave-card')).toHaveCount(1, { timeout: 15_000 });
    await expect(page.getByTestId('leave-card').first()).toContainText(emp.name);
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (1)');
    expect(await page.evaluate(() => (window as any).__noReload)).toBe('same-document');
  });

  test('9. 員工申請：連點兩下只建一張；重疊日期被擋並顯示錯誤；起始日 min=今天', async ({
    page,
    guard,
  }) => {
    const dept = await createDept();
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    await uiLogin(page, emp);
    await openLeaves(page);
    await gotoTab(page, 'mine');
    await page.getByTestId('leave-apply-open').click();

    await page.getByTestId('leave-date-custom').click();
    await expect(page.getByTestId('leave-start')).toHaveAttribute('min', dayOffset(0));
    const w = nextWindow(3);
    await page.getByTestId('leave-start').fill(w.start);
    await expect(page.getByTestId('leave-end')).toHaveAttribute('min', w.start);
    await page.getByTestId('leave-end').fill(w.end);
    await expect(page.getByTestId('leave-days')).toHaveValue('3');
    await page.getByTestId('leave-apply-submit').dblclick();
    await expect(page.getByTestId('my-leave-row')).toHaveCount(1);
    await expect(page.getByTestId('my-leave-row').first()).toHaveAttribute(
      'data-status',
      'PENDING'
    );
    // 稍候讓任何多餘的請求落地，再用 API 確認
    await expect.poll(async () => (await leavesOf(emp)).length).toBe(1);
    expect((await leavesOf(emp))[0].status).toBe('PENDING');

    // 再申請重疊日期
    guard.expectError(/status of 409|POST \/leaves|申請失敗/); // 預期的 409（瀏覽器網路層＋app 的 console.error）
    await page.getByTestId('leave-apply-open').click();
    await page.getByTestId('leave-date-custom').click();
    await page.getByTestId('leave-start').fill(w.start);
    await page.getByTestId('leave-end').fill(w.start);
    await page.getByTestId('leave-apply-submit').click();
    // 面板內錯誤區（role=alert）；Toast 同時保留但沒有 testid、約 3 秒消失，不再用文字定位
    await expect(page.getByTestId('sheet-error')).toContainText(/你在這段期間已有假單/);
    await expect(page.getByTestId('my-leave-row')).toHaveCount(1);
    expect(await leavesOf(emp)).toHaveLength(1);
  });

  test('11. 登出再換另一個員工登入：看不到前一位（主管）看得到的別人假單', async ({ page }) => {
    const dept = await createDept();
    const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    const dept2 = await createDept();
    const other = await createUser({ role: 'EMPLOYEE', department: dept2.id, label: '他部員工' });
    const empLeave = await createLeave(emp, { start: nextWindow().start });
    const otherLeave = await createLeave(other, { start: nextWindow().start });

    await uiLogin(page, sup);
    await openLeaves(page);
    await expect(card(page, empLeave)).toBeVisible();
    await page.getByRole('button', { name: '登出系統' }).click();
    await expect(page.getByRole('button', { name: '登入系統' })).toBeVisible();

    await submitLogin(page, other.username, other.password);
    await openLeaves(page);
    await gotoTab(page, 'mine');
    await expect(myLeaveRow(page, otherLeave)).toBeVisible();
    await expect(myLeaveRow(page, empLeave)).toHaveCount(0);
    await expect(page.getByTestId('my-leave-row')).toHaveCount(1);
    // 員工沒有收件匣，也不會有任何收件匣卡片
    await expect(page.getByTestId('leave-card')).toHaveCount(0);
  });
});
