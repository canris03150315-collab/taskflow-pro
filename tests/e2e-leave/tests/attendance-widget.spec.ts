import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  uiLogin,
  clockInApi,
  clockOutApi,
  attendanceOf,
  insertAttendance,
  twToday,
  twIso,
} from './helpers';

/** 員工打卡小工具（計畫 4.7）。定位在 headless 預設被拒，剛好驗證「不等定位也能打卡」。 */

test('A1. 上班：成功提示立刻出現、連點只產生一筆、狀態變上班中', async ({ page }) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  await uiLogin(page, emp);

  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'idle');
  await page.getByTestId('att-clock-in-btn').dblclick();

  await expect(page.getByText(/已上班打卡 \d{2}:\d{2}/)).toBeVisible();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  await expect(page.getByTestId('att-widget-status')).toContainText('上班中');
  await expect(page.getByTestId('att-clock-in-btn')).toHaveCount(0);
  await expect(page.getByTestId('att-clock-out-btn')).toBeVisible();
  await expect(page.getByTestId('att-forgot-prev-link')).toBeVisible();

  await expect.poll(() => attendanceOf(emp).length).toBe(1);
  // 等一下確認沒有第二筆慢慢跑進來
  await page.waitForTimeout(800);
  expect(attendanceOf(emp)).toHaveLength(1);
});

test('A2. 第二台裝置已上班：這台按上班顯示「你已在 HH:mm 上班」，不是錯誤，也沒有第二筆', async ({
  page,
}) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-clock-in-btn')).toBeVisible();

  // 另一台裝置先上班（頁面還是舊狀態）
  const other = await clockInApi(emp);
  expect(other.status).toBe(200);

  await page.getByTestId('att-clock-in-btn').click();
  await expect(page.getByTestId('att-widget-notice')).toHaveText(/你已在 \d{2}:\d{2} 上班/);
  await expect(page.getByTestId('att-widget-error')).toHaveCount(0);
  await expect(page.getByTestId('att-clock-out-btn')).toBeVisible();
  expect(attendanceOf(emp)).toHaveLength(1);
});

test('A3. 下班：提示本班時數、狀態變已下班', async ({ page }) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  // 一小時前上班（直接寫，API 無法指定過去時間）
  insertAttendance({
    user_id: emp.id,
    date: twToday(),
    clock_in: new Date(Date.now() - 65 * 60000).toISOString(),
  });
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');

  await page.getByTestId('att-clock-out-btn').click();
  await expect(page.getByText(/已下班，本班 1 小時 \d+ 分/).first()).toBeVisible();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'done');
  await expect(page.getByTestId('att-widget-status')).toContainText('已下班，本班 1 小時');
  await expect(page.getByTestId('att-clock-in-btn')).toContainText('再次上班');
  await expect(page.getByTestId('att-clock-out-btn')).toHaveCount(0);
});

test('A4. 第二台裝置已下班：這台按下班顯示「你已在 HH:mm 下班」而不是錯誤', async ({
  page,
  guard,
}) => {
  // 後端對「已沒有未簽退紀錄」回 400，前端 console 會記下這次預期中的失敗
  guard.expectError(/status of 400/);
  guard.expectError(/尚未打卡/);
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  expect((await clockInApi(emp)).status).toBe(200);
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-clock-out-btn')).toBeVisible();

  expect((await clockOutApi(emp)).status).toBe(200); // 另一台下班
  await page.getByTestId('att-clock-out-btn').click();

  await expect(page.getByTestId('att-widget-notice')).toHaveText(/你已在 \d{2}:\d{2} 下班/);
  await expect(page.getByTestId('att-widget-error')).toHaveCount(0);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'done');
});

test('A5. 上一班忘了打下班：取消不變；確認後上一筆變待補登、開新的一班', async ({ page }) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  expect((await clockInApi(emp)).status).toBe(200);
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  const firstId = attendanceOf(emp)[0].id;

  // 取消
  await page.getByTestId('att-forgot-prev-link').click();
  await expect(page.getByTestId('confirm-dialog')).toContainText('這段先不計工時');
  await page.getByRole('button', { name: '取消' }).click();
  expect(attendanceOf(emp)).toHaveLength(1);

  // 確認
  await page.getByTestId('att-forgot-prev-link').click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByText(/已開始新的一班.*請補上一班的下班時間/)).toBeVisible();
  // 開新班後補登面板會跳出（這一筆沒申請過）：先按晚點再補，這裡只驗打卡本身
  await page.getByTestId('fix-later').click();
  await expect.poll(() => attendanceOf(emp).length).toBe(2);
  const rows = attendanceOf(emp);
  const old = rows.find((r) => r.id === firstId);
  const fresh = rows.find((r) => r.id !== firstId);
  expect(old.clockout_missing).toBe(1);
  expect(old.duration_minutes).toBe(0);
  expect(fresh.clock_out).toBeNull();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
});

test('A6. 昨天忘了下班（未滿 13 小時的跨午夜班）：畫面顯示上班中，下班鈕可用', async ({ page }) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const clockIn = new Date(Date.now() - 3 * 3600000);
  insertAttendance({
    user_id: emp.id,
    date: new Date(clockIn.getTime() + 8 * 3600000).toISOString().slice(0, 10),
    clock_in: clockIn.toISOString(),
  });
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  await expect(page.getByTestId('att-widget-status')).toContainText('已上班 3 小時');
});

test('A7. 已標記待補登的上一班：小工具顯示待補登說明，仍可重新上班', async ({ page }) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  insertAttendance({
    user_id: emp.id,
    date: twToday(),
    clock_in: twIso(twToday(), '00:01'),
    clock_out: twIso(twToday(), '00:01'),
    clockout_missing: 1,
  });
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'pending');
  await expect(page.getByTestId('att-widget-status')).toContainText('上一班沒有下班卡');
  await expect(page.getByTestId('att-clock-in-btn')).toContainText('上班打卡');
});
