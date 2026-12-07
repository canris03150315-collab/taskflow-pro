import { test, expect } from './fixtures';
import { createDept, createUser, uiLogin, clockInApi, openDataCenter } from './helpers';

/**
 * 打卡＋後台出勤 UI／UX 優化（第二梯）：A6 自動更新。
 * 間隔用 window.__attRefreshMs 縮短成 1 秒；「10 秒內操作過就延後」的門檻是固定值，
 * 所以要等到最後一次操作之後 10 秒才會看到更新。
 */

const FAST = () => {
  (window as any).__attRefreshMs = 1000;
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
  await expect(page.getByTestId(`att-state-${a.id}`)).toHaveText('上班中', { timeout: 25000 });
});

test('X2. A6 剛操作過不更新；開著視窗時不更新；關掉視窗之後才更新', async ({ page }) => {
  await page.addInitScript(FAST);
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const a = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工甲' });
  await uiLogin(page, mgr);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId(`att-state-${a.id}`)).toHaveText('尚未打卡');

  let reqs = 0;
  page.on('request', (r) => {
    if (r.url().includes('/attendance/today')) reqs++;
  });
  await page.getByTestId('att-shift-btn').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect((await clockInApi(a)).status).toBe(200);
  // 視窗開著：超過 10 秒也不更新
  await page.waitForTimeout(12000);
  expect(reqs).toBe(0);
  await expect(page.getByTestId(`att-state-${a.id}`)).toHaveText('尚未打卡');

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // 剛按過鍵盤：10 秒內不更新
  await page.waitForTimeout(3000);
  expect(reqs).toBe(0);
  await expect(page.getByTestId(`att-state-${a.id}`)).toHaveText('上班中', { timeout: 20000 });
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
  await expect(page.getByTestId('att-today-stale-error')).toBeVisible({ timeout: 25000 });
  await expect(page.getByTestId(`att-state-${a.id}`)).toHaveText('尚未打卡');
});
