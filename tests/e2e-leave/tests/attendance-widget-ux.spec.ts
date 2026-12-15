import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  uiLogin,
  submitLogin,
  clockInApi,
  clockOutApi,
  insertAttendance,
  attendanceOf,
  twToday,
  bottomNavTop,
} from './helpers';

/**
 * 員工打卡小工具 UI／UX 優化（核心層）：B1a 網路失敗、B2 定位說明、B3 狀態區、B4 再次上班冷卻。
 */

const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } as const;

test('W1. B1a 網路斷線：顯示不誤導的中文訊息與「再試一次」（≥44px），不顯示 Failed to fetch；按再試一次先確認狀態再重送', async ({
  page,
  guard,
}) => {
  guard.expectError(/Failed to fetch|ERR_FAILED|Request failed|net::ERR/);
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'idle');

  await page.route('**/api/attendance/clock-in', (r) => r.abort('failed'));
  await page.getByTestId('att-clock-in-btn').click();

  const err = page.getByTestId('att-widget-error');
  // 自動確認完會改寫訊息：這次確實沒打成功，請再按一次（不能還寫「會自動確認」）
  await expect(err).toContainText('確認過了，這次沒有打成功，請再按一次');
  await expect(err).not.toContainText('自動確認');
  await expect(err).not.toContainText('Failed to fetch');
  const retry = page.getByTestId('att-widget-retry');
  await expect(retry).toBeVisible();
  expect((await retry.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  // 錯誤訊息與再試一次同一列
  const eb = (await err.boundingBox())!;
  const rb = (await retry.boundingBox())!;
  expect(rb.y).toBeGreaterThanOrEqual(eb.y);
  expect(rb.y + rb.height).toBeLessThanOrEqual(eb.y + eb.height + 1);
  expect(attendanceOf(emp)).toHaveLength(0);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'idle');

  // 網路恢復後按「再試一次」：先確認仍未打卡，再重送，成功
  await page.unroute('**/api/attendance/clock-in');
  await retry.click();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  await expect(page.getByTestId('att-widget-error')).toHaveCount(0);
  await expect.poll(() => attendanceOf(emp).length).toBe(1);
});

test('W2. B1a 其實已經打成功（伺服器收到、回應沒回來）：自動確認並顯示成功狀態，不重複送出', async ({
  page,
  guard,
}) => {
  guard.expectError(/Failed to fetch|ERR_FAILED|Request failed|net::ERR/);
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  await uiLogin(page, emp);

  await page.route('**/api/attendance/clock-in', async (route) => {
    await route.fetch(); // 伺服器照常處理
    await route.abort('failed'); // 但回應沒回到瀏覽器
  });
  await page.getByTestId('att-clock-in-btn').click();

  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  await expect(page.getByTestId('att-widget-notice')).toHaveText(/已確認：你已在 \d{2}:\d{2} 上班/);
  await expect(page.getByTestId('att-widget-error')).toHaveCount(0);
  await expect(page.getByTestId('att-widget-retry')).toHaveCount(0);
  expect(attendanceOf(emp)).toHaveLength(1);
});

test('W3. B1a 簽退時網路斷線：同樣不說 Failed to fetch；已簽退成功的情況自動確認', async ({
  page,
  guard,
}) => {
  guard.expectError(/Failed to fetch|ERR_FAILED|Request failed|net::ERR/);
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  insertAttendance({
    user_id: emp.id,
    date: twToday(),
    clock_in: new Date(Date.now() - 65 * 60000).toISOString(),
  });
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');

  await page.route('**/api/attendance/clock-out', async (route) => {
    await route.fetch();
    await route.abort('failed');
  });
  await page.getByTestId('att-clock-out-btn').click();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'done');
  await expect(page.getByTestId('att-widget-notice')).toContainText('已確認：你已在');
  await expect(page.getByTestId('att-widget-notice')).toContainText('下班，本班 1 小時');
  await expect(page.getByTestId('att-widget-error')).toHaveCount(0);
});

test('W4. B4 簽退後 2 秒內「再次上班」不可按；重新整理後看到已下班狀態不套冷卻；沒有確認框', async ({
  page,
}) => {
  // 冷卻拉長成 6 秒：不靠「2 秒內剛好看到」，避免機器慢時第一個斷言偶發失敗
  await page.addInitScript(() => {
    (window as any).__attCooldownMs = 6000;
  });
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  insertAttendance({
    user_id: emp.id,
    date: twToday(),
    clock_in: new Date(Date.now() - 65 * 60000).toISOString(),
  });
  await uiLogin(page, emp);
  await page.getByTestId('att-clock-out-btn').click();

  const again = page.getByTestId('att-clock-in-btn');
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'done');
  await expect(again).toContainText('再次上班');
  await expect(again).toBeDisabled();
  // 次要樣式：白底綠框
  await expect(again).toHaveClass(/bg-white/);
  await expect(again).toHaveClass(/border-green-600/);
  await expect(again).toBeEnabled({ timeout: 10000 });
  expect(attendanceOf(emp)).toHaveLength(1);

  // 重新整理後看到「已下班」：不套冷卻，馬上可按
  await page.reload();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'done');
  await expect(page.getByTestId('att-clock-in-btn')).toBeEnabled();
  // 按下去直接開新的一班（沒有確認框）
  await page.getByTestId('att-clock-in-btn').click();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  expect(attendanceOf(emp)).toHaveLength(2);
});

test('W5. B3 狀態區：24 小時制時鐘、「已上班 HH:mm」「已上班 X 小時 Y 分」、已下班顯示本班時數', async ({
  page,
}) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  insertAttendance({
    user_id: emp.id,
    date: twToday(),
    clock_in: new Date(Date.now() - (7 * 60 + 1) * 60000).toISOString(),
  });
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget-clock')).toHaveText(
    /^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/
  );
  const status = page.getByTestId('att-widget-status');
  await expect(status).toContainText(/已上班 \d{2}:\d{2}/);
  await expect(status).toContainText('已上班 7 小時 1 分');
  await expect(status).not.toContainText('本次已上');
  await page.getByTestId('att-clock-out-btn').click();
  await expect(page.getByTestId('att-widget-status')).toContainText('已下班，本班 7 小時');
});

test('W6. B2 手機 390×844、定位被封鎖：打卡鈕完整在第一屏；定位說明在鈕下方、預設收成一行，點了才展開；仍可打卡', async ({
  newCtx,
}) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const { page } = await newCtx(MOBILE);
  await page.addInitScript(() => {
    // 模擬瀏覽器已封鎖位置權限
    const denied = {
      state: 'denied',
      addEventListener() {},
      removeEventListener() {},
    };
    Object.defineProperty(navigator, 'permissions', {
      value: { query: async () => denied },
      configurable: true,
    });
  });
  await page.goto('/');
  await submitLogin(page, emp.username, emp.password, true);

  const guide = page.getByTestId('att-widget-permission-guide');
  await expect(guide).toBeVisible();
  const summary = page.getByTestId('att-widget-permission-summary');
  await expect(summary).toHaveText('定位未開啟，仍可打卡｜怎麼開啟');
  expect(await guide.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
  expect((await summary.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);

  // 打卡鈕完整在第一屏（底緣不超過底部導覽列上緣），說明在鈕下方
  const btn = page.getByTestId('att-clock-in-btn');
  const bb = (await btn.boundingBox())!;
  const navTop = await bottomNavTop(page);
  expect(navTop).not.toBeNull();
  expect(bb.y).toBeGreaterThanOrEqual(0);
  expect(bb.y + bb.height).toBeLessThanOrEqual(navTop as number);
  const sb = (await summary.boundingBox())!;
  expect(sb.y).toBeGreaterThan(bb.y + bb.height - 1);

  await summary.click();
  expect(await guide.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(true);
  await expect(page.getByRole('button', { name: '我已開啟，重試' })).toBeVisible();

  // 沒開定位仍可打卡
  await btn.click();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
});

test('W7. B4 補充：上班鈕（尚未打卡）維持主要樣式，只有「再次上班」降為次要', async ({ page }) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  await uiLogin(page, emp);
  const btn = page.getByTestId('att-clock-in-btn');
  await expect(btn).toContainText('上班打卡');
  await expect(btn).toHaveClass(/bg-emerald-600/);
  expect((await clockInApi(emp)).status).toBe(200);
  expect((await clockOutApi(emp)).status).toBe(200);
  await page.reload();
  await expect(page.getByTestId('att-clock-in-btn')).toContainText('再次上班');
  await expect(page.getByTestId('att-clock-in-btn')).toHaveClass(/border-green-600/);
});

test('W8. B5 「上一班忘了打下班？」確認框講明哪一班與後果；連結離下班鈕至少 16px、高度至少 44px', async ({
  page,
}) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  expect((await clockInApi(emp)).status).toBe(200);
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  const link = page.getByTestId('att-forgot-prev-link');
  await expect(link).toHaveText('上一班忘了打下班？');
  const out = (await page.getByTestId('att-clock-out-btn').boundingBox())!;
  const lk = (await link.boundingBox())!;
  // 次像素誤差容許 0.5px
  expect(lk.y - (out.y + out.height)).toBeGreaterThanOrEqual(15.5);
  expect(lk.height).toBeGreaterThanOrEqual(43.5);

  await link.click();
  const dlg = page.getByTestId('confirm-dialog');
  await expect(dlg).toContainText(/今天 \d{2}:\d{2} 開始的這一班/);
  await expect(dlg).toContainText(
    '，按下後會立刻開始新的一班，再請你補上這一班的下班時間；補登確認前，這段先不計工時。'
  );
  await page.getByRole('button', { name: '取消' }).click();
  await expect(dlg).toHaveCount(0);
});

test('W9. B1b 送出很慢：先顯示「網路較慢，仍在處理…」，到時間就放棄等待、解鎖按鈕並走網路失敗流程', async ({
  page,
  guard,
}) => {
  guard.expectError(/Failed to fetch|ERR_FAILED|Request failed|net::ERR/);
  // 正式是 8 秒／25 秒；測試縮成 1 秒／3 秒
  await page.addInitScript(() => {
    (window as any).__attSlowMs = 1000;
    (window as any).__attGiveUpMs = 3000;
  });
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'idle');

  // 打卡請求卡 6 秒才送出去
  await page.route('**/api/attendance/clock-in', async (route) => {
    await new Promise((r) => setTimeout(r, 6000));
    await route.continue().catch(() => undefined);
  });
  let statusCalls = 0;
  page.on('request', (r) => {
    if (r.method() === 'GET' && /\/api\/attendance\/(status|latest|me)/.test(r.url()))
      statusCalls++;
  });
  await page.getByTestId('att-clock-in-btn').click();
  await expect(page.getByTestId('att-widget-slow')).toHaveText('網路較慢，仍在處理…');
  await expect(page.getByTestId('att-clock-in-btn')).toBeDisabled();

  // 放棄等待：慢速提示消失、按鈕解鎖、有「再試一次」，且確認完訊息已改寫（不再寫「會自動確認」）
  const err = page.getByTestId('att-widget-error');
  await expect(err).toContainText('確認過了，這次沒有打成功，請再按一次', { timeout: 10000 });
  await expect(err).not.toContainText('自動確認');
  await expect(page.getByTestId('att-widget-retry')).toBeVisible();
  await expect(page.getByTestId('att-widget-slow')).toHaveCount(0);
  await expect(page.getByTestId('att-clock-in-btn')).toBeEnabled();
  expect(statusCalls).toBeGreaterThan(0);

  // 原請求放行後才落地：延後重抓（5 秒、15 秒）會接住，自動轉成成功狀態並清掉錯誤
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working', {
    timeout: 25000,
  });
  await expect(page.getByTestId('att-widget-notice')).toContainText('已確認：你已在');
  await expect(page.getByTestId('att-widget-error')).toHaveCount(0);
  expect(attendanceOf(emp)).toHaveLength(1);
});

test('W10. I2 打卡請求與 /status 都卡住：到時間按鈕就解鎖（不會永遠「處理中」），訊息說無法確認', async ({
  page,
  guard,
}) => {
  guard.expectError(/Failed to fetch|ERR_FAILED|Request failed|net::ERR/);
  await page.addInitScript(() => {
    (window as any).__attSlowMs = 1000;
    (window as any).__attGiveUpMs = 2500;
  });
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'idle');

  // 兩條都卡 60 秒（測試結束時 context 關閉就中止）
  const stall = async () => {
    await new Promise((r) => setTimeout(r, 60000));
  };
  await page.route('**/api/attendance/clock-in', async (route) => {
    await stall();
    await route.abort().catch(() => undefined);
  });
  await page.route('**/api/attendance/status', async (route) => {
    await stall();
    await route.abort().catch(() => undefined);
  });
  await page.getByTestId('att-clock-in-btn').click();
  await expect(page.getByTestId('att-clock-in-btn')).toBeDisabled();
  // 放棄等待約 2.5 秒；確認狀態再逾時 2.5 秒；按鈕在放棄當下就解鎖，不等確認
  await expect(page.getByTestId('att-clock-in-btn')).toBeEnabled({ timeout: 5000 });
  await expect(page.getByTestId('att-widget-error')).toContainText(
    '目前無法確認是否打成功，請稍後按「再試一次」',
    { timeout: 10000 }
  );
  await expect(page.getByTestId('att-widget-retry')).toBeEnabled();
});

test('W11. B1b 簽退路徑：簽退請求卡住也會顯示較慢、放棄等待、解鎖，之後確認到已簽退就轉成功', async ({
  page,
  guard,
}) => {
  guard.expectError(/Failed to fetch|ERR_FAILED|Request failed|net::ERR/);
  await page.addInitScript(() => {
    (window as any).__attSlowMs = 1000;
    (window as any).__attGiveUpMs = 3000;
  });
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  insertAttendance({
    user_id: emp.id,
    date: twToday(),
    clock_in: new Date(Date.now() - 65 * 60000).toISOString(),
  });
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');

  await page.route('**/api/attendance/clock-out', async (route) => {
    await new Promise((r) => setTimeout(r, 6000));
    await route.continue().catch(() => undefined);
  });
  await page.getByTestId('att-clock-out-btn').click();
  await expect(page.getByTestId('att-widget-slow')).toHaveText('網路較慢，仍在處理…');
  await expect(page.getByTestId('att-clock-out-btn')).toBeDisabled();
  await expect(page.getByTestId('att-widget-error')).toContainText(
    '確認過了，這次沒有打成功，請再按一次',
    { timeout: 10000 }
  );
  await expect(page.getByTestId('att-clock-out-btn')).toBeEnabled();
  // 請求落地後由延後重抓接住
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'done', {
    timeout: 25000,
  });
  await expect(page.getByTestId('att-widget-notice')).toContainText('下班，本班');
  await expect(page.getByTestId('att-widget-error')).toHaveCount(0);
});

test('W12. M2 反向代理回 HTML 錯誤頁（502）：不顯示 Unexpected token，走「可能沒打成功」流程並有再試一次', async ({
  page,
  guard,
}) => {
  guard.expectError(
    /Failed to fetch|ERR_FAILED|Request failed|net::ERR|status of 502|Unexpected token|JSON/
  );
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'idle');

  await page.route('**/api/attendance/clock-in', (route) =>
    route.fulfill({
      status: 502,
      contentType: 'text/html',
      body: '<html><body><h1>502 Bad Gateway</h1></body></html>',
    })
  );
  await page.getByTestId('att-clock-in-btn').click();
  const err = page.getByTestId('att-widget-error');
  await expect(err).toContainText('確認過了，這次沒有打成功，請再按一次');
  await expect(err).not.toContainText('Unexpected');
  await expect(err).not.toContainText('JSON');
  await expect(page.getByTestId('att-widget-retry')).toBeVisible();
});
