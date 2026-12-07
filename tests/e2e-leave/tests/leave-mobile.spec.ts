import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  createLeave,
  nextWindow,
  submitLogin,
  openLeaves,
  card,
  noHorizontalScroll,
} from './helpers';

test('13. 手機 375x812：看得到卡、批准鈕點得到、頁面沒有橫向捲動', async ({ newCtx }) => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const id = await createLeave(emp, { start: nextWindow().start });
  const { page } = await newCtx({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  });
  await page.goto('/');
  await submitLogin(page, sup.username, sup.password, true);
  await openLeaves(page, true);

  await expect(page.getByTestId('tab-review')).toContainText('待我審核 (1)');
  const c = card(page, id);
  await expect(c).toBeVisible();
  await expect(c.getByTestId('leave-approve')).toBeInViewport();
  await noHorizontalScroll(page);
  await c.getByTestId('leave-approve').tap();
  await expect(c).toHaveAttribute('data-status', 'APPROVED');
  await expect(page.getByTestId('tab-review')).not.toContainText('(');
  await noHorizontalScroll(page);
});
