import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  uiLogin,
  submitLogin,
  call,
  bossToken,
  insertPunch,
  insertAttendance,
  attendanceOf,
  twDayOffset,
  noHorizontalScroll,
  TestUser,
} from './helpers';

/** 員工端：漏打下班卡的提醒與自助補登（設計 6.1–6.4）。 */

const mine = async (u: TestUser) => (await call('GET', '/attendance/fixes/mine', u.token)).json;
const submitFix = (u: TestUser, body: Record<string, unknown>) =>
  call('POST', '/attendance/fixes', u.token, body);
const md = (d: string) => d.slice(5).replace('-', '/');
const twHm = (ms: number) => {
  const d = new Date(ms + 8 * 3600000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};
const twMinutesNow = () => {
  const d = new Date(Date.now() + 8 * 3600000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
};

async function newEmp(label = '員工') {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label });
  return { dept, emp };
}

async function pickReason(page: any, key = 'forgot') {
  await page.getByTestId(`fix-reason-${key}`).click();
}

test('昨天忘打下班卡：按上班打卡 → 卡先成立 → 面板跳出 → 送出 → 橫幅變「等主管確認」', async ({
  page,
}) => {
  const { emp } = await newEmp();
  const d = twDayOffset(-1);
  const recId = insertPunch(emp, { twDate: d, twTime: '08:30', missing: true });
  await uiLogin(page, emp);

  // 還沒打卡就已經有橫幅
  await expect(page.getByTestId('fix-banner')).toContainText('沒有下班卡');
  await page.getByTestId('att-clock-in-btn').click();
  await expect(page.getByText(/已上班打卡 \d{2}:\d{2}/)).toBeVisible();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');

  const sheet = page.getByTestId('fix-sheet');
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId('fix-just-in')).toContainText(/今天 \d{2}:\d{2} 已上班/);
  // 打卡後自動跳出的漏下班卡面板：次要按鈕維持「晚點再補」
  await expect(page.getByTestId('fix-later')).toHaveText('晚點再補');
  await expect(page.getByTestId('fix-time')).toHaveValue('');
  await expect(page.getByTestId('fix-submit')).toBeDisabled();

  await page.getByTestId('fix-time').fill('17:00');
  await expect(page.getByTestId('fix-submit')).toBeDisabled(); // 還沒選原因
  await pickReason(page);
  await expect(page.getByTestId('fix-preview')).toContainText(`${md(d)} 08:30 → ${md(d)} 17:00`);
  await expect(page.getByTestId('fix-submit')).toBeEnabled();
  await page.getByTestId('fix-submit').click();

  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('att-widget-notice')).toHaveText('已送出，等主管確認');
  await expect(page.getByTestId('fix-banner')).toContainText('等主管確認');
  // 焦點回到打卡主按鈕（現在是下班鈕）
  await expect(page.getByTestId('att-clock-out-btn')).toBeFocused();

  // 打卡紀錄本身沒被改：待補登的那筆原樣，今天的班還在上班中
  const rows = attendanceOf(emp);
  expect(rows).toHaveLength(2);
  const old = rows.find((r) => r.id === recId);
  expect(old.clockout_missing).toBe(1);
  expect(old.duration_minutes).toBe(0);
  const m = await mine(emp);
  expect(m.requests).toHaveLength(1);
  expect(m.requests[0].status).toBe('PENDING');
  expect(m.requests[0].minutes).toBe(510);
});

test('晚點再補兩次後不再跳出，橫幅仍在；換一個瀏覽器環境也不再跳', async ({ page, newCtx }) => {
  const { emp } = await newEmp();
  insertPunch(emp, { twDate: twDayOffset(-1), twTime: '20:00', missing: true });
  await uiLogin(page, emp);

  for (let i = 1; i <= 2; i++) {
    await page.getByTestId('att-clock-in-btn').click();
    await expect(page.getByTestId('fix-sheet')).toBeVisible();
    await page.getByTestId('fix-later').click();
    await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
    await expect(page.getByTestId('fix-banner')).toBeVisible();
    await page.getByTestId('att-clock-out-btn').click();
    await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'done');
  }
  expect((await mine(emp)).missing[0].promptCount).toBe(2);

  // 第三次：不再跳
  await page.getByTestId('att-clock-in-btn').click();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  await page.waitForTimeout(1500);
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  await expect(page.getByTestId('fix-banner')).toContainText('沒有下班卡');
  await page.getByTestId('att-clock-out-btn').click();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'done');

  // 換一個瀏覽器環境（全新 context 重新登入）
  const { page: p2 } = await newCtx();
  await uiLogin(p2, emp);
  await expect(p2.getByTestId('fix-banner')).toBeVisible();
  await p2.getByTestId('att-clock-in-btn').click();
  await expect(p2.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  await p2.waitForTimeout(1500);
  await expect(p2.getByTestId('fix-sheet')).toHaveCount(0);
});

test('夜班預覽文字為 12 小時 10 分，自動切到隔天', async ({ page }) => {
  const { emp } = await newEmp();
  const d = twDayOffset(-2);
  insertPunch(emp, { twDate: d, twTime: '20:00', missing: true });
  await uiLogin(page, emp);

  await page.getByTestId('fix-open').click();
  await expect(page.getByTestId('fix-sheet')).toBeVisible();
  await expect(page.getByTestId('fix-nextday')).toHaveAttribute('aria-pressed', 'false');
  await page.getByTestId('fix-time').fill('08:10');
  await expect(page.getByTestId('fix-nextday')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('fix-preview')).toHaveText(
    `${md(d)} 20:00 → ${md(twDayOffset(-1))} 08:10，共 12 小時 10 分`
  );
  await pickReason(page, 'battery');
  await page.getByTestId('fix-submit').click();
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  const m = await mine(emp);
  expect(m.requests[0].minutes).toBe(730);
  expect(m.requests[0].reason).toBe('手機沒電');
});

test('被退回：看到理由，改完重送', async ({ page }) => {
  const { emp } = await newEmp();
  const d = twDayOffset(-2);
  const recId = insertPunch(emp, { twDate: d, twTime: '09:00', missing: true });
  const sub = await submitFix(emp, {
    kind: 'CLOCK_OUT',
    recordId: recId,
    clockOut: '18:00',
    reason: '忘了打',
  });
  expect(sub.status).toBe(200);
  const rej = await call('POST', `/attendance/fixes/${sub.json.request.id}/reject`, bossToken(), {
    version: sub.json.request.version,
    reason: '時間不對',
  });
  expect(rej.status).toBe(200);

  await uiLogin(page, emp);
  const banner = page.getByTestId('fix-banner');
  await expect(banner).toContainText('已退回');
  await expect(banner).toContainText('時間不對');
  await page.getByTestId('fix-resend').click();
  const sheet = page.getByTestId('fix-sheet');
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId('fix-time')).toHaveValue('18:00');
  // 修改面板的次要按鈕是「取消」，按了只關面板，不動申請
  await expect(page.getByTestId('fix-later')).toHaveText('取消');
  await page.getByTestId('fix-later').click();
  await expect(sheet).toHaveCount(0);
  await expect(banner).toContainText('已退回');
  await page.getByTestId('fix-resend').click();
  await expect(sheet).toBeVisible();
  await page.getByTestId('fix-time').fill('17:30');
  await page.getByTestId('fix-submit').click();
  await expect(sheet).toHaveCount(0);
  await expect(banner).toContainText('等主管確認');
  const m = await mine(emp);
  expect(m.requests).toHaveLength(1);
  expect(m.requests[0].status).toBe('PENDING');
  expect(m.requests[0].minutes).toBe(510);
});

test('GET fixes/mine 回 500：打卡照常成功、沒有橫幅、沒有錯誤提示', async ({ page, guard }) => {
  guard.expectError(/fixes\/mine|status of 500|Failed to load punch fixes/);
  const { emp } = await newEmp();
  insertPunch(emp, { twDate: twDayOffset(-1), twTime: '20:00', missing: true });
  await page.route('**/api/attendance/fixes/mine', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: '伺服器內部錯誤' }),
    })
  );
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'idle');
  await page.getByTestId('att-clock-in-btn').click();
  await expect(page.getByText(/已上班打卡 \d{2}:\d{2}/)).toBeVisible();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  await page.waitForTimeout(800);
  await expect(page.getByTestId('fix-banner')).toHaveCount(0);
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  await expect(page.getByTestId('att-widget-error')).toHaveCount(0);
  await expect(page.getByTestId('att-widget-load-error')).toHaveCount(0);
});

test('補登打卡選到 20 天前有漏卡的日期：切到那一筆並可送出', async ({ page, guard }) => {
  guard.expectError(/status of 409|fixes/);
  const { emp } = await newEmp();
  const d = twDayOffset(-20);
  insertPunch(emp, { twDate: d, twTime: '20:00', missing: true });
  await uiLogin(page, emp);
  // 超過 14 天：橫幅不提醒
  await expect(page.getByTestId('fix-banner')).toHaveCount(0);

  await page.getByTestId('fix-day-open').click();
  await expect(page.getByTestId('fix-sheet')).toBeVisible();
  await expect(page.getByTestId('fix-sheet')).toContainText(
    '超過 14 天不再提醒，31 天內仍可補登；更早的請找主管'
  );
  await expect(page.getByTestId('fix-submit')).toBeDisabled();
  await page.getByTestId('fix-day-other').click();
  await page.getByTestId('fix-day-date').fill(d);
  await page.getByTestId('fix-in-time').fill('09:00');
  await page.getByTestId('fix-time').fill('12:00');
  await pickReason(page);
  await page.getByTestId('fix-submit').click();

  // 那天有漏卡：切到那一筆的面板（上班時間是 20:00，下班欄空白）
  await expect(page.getByTestId('fix-in')).toContainText('20:00');
  await expect(page.getByTestId('fix-time')).toHaveValue('');
  await expect(page.getByTestId('fix-in-time')).toHaveCount(0);
  await page.getByTestId('fix-time').fill('23:00');
  await expect(page.getByTestId('fix-submit')).toBeEnabled(); // 原因沿用
  await page.getByTestId('fix-submit').click();
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  const m = await mine(emp);
  expect(m.requests).toHaveLength(1);
  expect(m.requests[0].kind).toBe('CLOCK_OUT');
  expect(m.requests[0].minutes).toBe(180);
});

test('中午才打上班卡：當天從補登打卡補 08:30–12:00 並送出', async ({ page }) => {
  // 用「相對現在」的時間代替固定的 08:30–12:00，這樣任何時段都不會碰到「下班晚於現在」
  test.skip(
    twMinutesNow() < 100 || twMinutesNow() > 23 * 60 + 20,
    '太靠近午夜，換日會讓時間算不準'
  );
  const { emp } = await newEmp();
  const outMs = Math.floor((Date.now() - 20 * 60000) / 60000) * 60000;
  const inHm = twHm(outMs - 60 * 60000);
  const outHm = twHm(outMs);
  insertPunch(emp, { startedHoursAgo: 10 / 60 }); // 剛打上班卡
  await uiLogin(page, emp);

  await page.getByTestId('fix-day-open').click();
  await expect(page.getByTestId('fix-sheet')).toBeVisible();
  // 「補登打卡」面板的次要按鈕是「取消」
  await expect(page.getByTestId('fix-later')).toHaveText('取消');
  await page.getByTestId('fix-day-today').click();
  await expect(page.getByTestId('fix-day-today')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('fix-in-time').fill(inHm);
  await page.getByTestId('fix-time').fill(outHm);
  await pickReason(page);
  await expect(page.getByTestId('fix-preview')).toContainText('共 1 小時');
  await page.getByTestId('fix-submit').click();
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  await expect(page.getByTestId('att-widget-notice')).toHaveText('已送出，等主管確認');
  await expect(page.getByTestId('fix-banner')).toContainText('等主管確認');
  const m = await mine(emp);
  expect(m.requests).toHaveLength(1);
  expect(m.requests[0].kind).toBe('FULL_DAY');
  expect(m.requests[0].minutes).toBe(60);
});

test('上班 14 小時後按下班：出現「用剛才按下班的時間」，不點時欄位是空白', async ({ page }) => {
  test.setTimeout(120_000);
  const { emp } = await newEmp();
  // 再 20 秒才滿 13 小時：頁面載入時還算上班中，等過 13 小時再按下班
  const secsToLimit = 20;
  insertPunch(emp, { startedHoursAgo: 13 - secsToLimit / 3600 });
  const t0 = Date.now();
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  const wait = secsToLimit * 1000 + 1500 - (Date.now() - t0);
  if (wait > 0) await page.waitForTimeout(wait);

  await page.getByTestId('att-clock-out-btn').click();
  const sheet = page.getByTestId('fix-sheet');
  await expect(sheet).toBeVisible();
  const attempt = page.getByTestId('fix-attempt');
  await expect(attempt).toHaveText(/^用剛才按下班的時間 \d{2}:\d{2}$/);
  const hm = (await attempt.innerText()).slice(-5);
  await expect(page.getByTestId('fix-time')).toHaveValue('');
  await expect(page.getByTestId('fix-submit')).toBeDisabled();
  await attempt.click();
  await expect(page.getByTestId('fix-time')).toHaveValue(hm);
  // 下班時自動跳出的面板不計次
  await page.getByTestId('fix-later').click();
  await expect(sheet).toHaveCount(0);
  expect((await mine(emp)).missing[0].promptCount).toBe(0);
});

test('送出時連線中斷但伺服器已收到：顯示已送出，不會多一筆', async ({ page, guard }) => {
  guard.expectError(/ERR_FAILED|Request failed|Failed to fetch|fixes/);
  const { emp } = await newEmp();
  insertPunch(emp, { twDate: twDayOffset(-2), twTime: '09:00', missing: true });
  await uiLogin(page, emp);
  await page.getByTestId('fix-open').click();
  await page.getByTestId('fix-time').fill('18:00');
  await pickReason(page);

  await page.route('**/api/attendance/fixes', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch(); // 伺服器收到了
    await route.abort('failed'); // 但回應回不來
  });
  await page.getByTestId('fix-submit').click();
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  await expect(page.getByTestId('att-widget-notice')).toHaveText('已送出，等主管確認');
  await expect(page.getByTestId('fix-banner')).toContainText('等主管確認');
  await page.waitForTimeout(500);
  const m = await mine(emp);
  expect(m.requests).toHaveLength(1);
});

test('送出時連線中斷且伺服器沒收到：顯示「網路不穩，尚未送出」，內容保留', async ({
  page,
  guard,
}) => {
  guard.expectError(/ERR_FAILED|Request failed|Failed to fetch|fixes/);
  const { emp } = await newEmp();
  insertPunch(emp, { twDate: twDayOffset(-2), twTime: '09:00', missing: true });
  await uiLogin(page, emp);
  await page.getByTestId('fix-open').click();
  await page.getByTestId('fix-time').fill('18:00');
  await pickReason(page, 'system');

  await page.route('**/api/attendance/fixes', (route) =>
    route.request().method() === 'POST' ? route.abort('failed') : route.continue()
  );
  await page.getByTestId('fix-submit').click();
  await expect(page.getByTestId('fix-error')).toHaveText('網路不穩，尚未送出，請再試一次');
  await expect(page.getByTestId('fix-error')).toHaveAttribute('role', 'alert');
  await expect(page.getByTestId('fix-time')).toHaveValue('18:00');
  await expect(page.getByTestId('fix-reason-system')).toHaveAttribute('aria-pressed', 'true');
  expect((await mine(emp)).requests).toHaveLength(0);

  // 網路回來後再送一次：成功
  await page.unroute('**/api/attendance/fixes');
  await page.getByTestId('fix-submit').click();
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  expect((await mine(emp)).requests).toHaveLength(1);
});

test('面板開著時主管直接處理：顯示已處理完成，不能送出', async ({ page }) => {
  const { emp } = await newEmp();
  const recId = insertPunch(emp, { twDate: twDayOffset(-2), twTime: '09:00', missing: true });
  await uiLogin(page, emp);
  await page.getByTestId('fix-open').click();
  await page.getByTestId('fix-time').fill('18:00');
  await pickReason(page);
  await expect(page.getByTestId('fix-submit')).toBeEnabled();

  const r = await call('POST', `/attendance/${recId}/resolve`, bossToken(), {
    clockOut: '18:30',
    reason: '主管代補',
  });
  expect(r.status).toBe(200);

  // 這種情況沒有申請可推播：回到前景時才重抓（切回分頁、手機解鎖）
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByTestId('fix-closed')).toHaveText('這筆已經處理完成');
  await expect(page.getByTestId('fix-submit')).toBeDisabled();
  // 畫面沒被清掉：已填的內容還在，只能關閉
  await expect(page.getByTestId('fix-time')).toHaveValue('18:00');
  await page.getByTestId('fix-close').click();
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  await expect(page.getByTestId('fix-banner')).toHaveCount(0);
  expect((await mine(emp)).requests.length).toBeLessThanOrEqual(1);
});

test('A 登出換 B 登入：B 看不到 A 的橫幅', async ({ page }) => {
  const { dept, emp: a } = await newEmp('甲');
  const b = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '乙' });
  insertPunch(a, { twDate: twDayOffset(-1), twTime: '20:00', missing: true });
  await uiLogin(page, a);
  await expect(page.getByTestId('fix-banner')).toBeVisible();

  await page.getByRole('button', { name: '登出系統' }).click();
  await submitLogin(page, b.username, b.password);
  await expect(page.getByTestId('att-widget')).toBeVisible();
  await page.waitForTimeout(800);
  await expect(page.getByTestId('fix-banner')).toHaveCount(0);
  await page.getByTestId('att-clock-in-btn').click();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  await page.waitForTimeout(800);
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
});

test('375px：面板可捲動、按鈕高度都至少 44px、沒有水平捲動', async ({ newCtx }) => {
  const { emp } = await newEmp();
  insertPunch(emp, { twDate: twDayOffset(-2), twTime: '20:00', missing: true });
  insertPunch(emp, { twDate: twDayOffset(-4), twTime: '20:00', missing: true });
  const { page } = await newCtx({
    viewport: { width: 375, height: 667 },
    isMobile: true,
    hasTouch: true,
  });
  await page.goto('/');
  await submitLogin(page, emp.username, emp.password, true);
  await noHorizontalScroll(page);

  const banner = page.getByTestId('fix-banner');
  await expect(banner).toBeVisible();
  await expect(page.getByTestId('fix-banner-more')).toContainText('還有 1 筆');
  const tall = async (loc: any) => {
    const n = await loc.count();
    for (let i = 0; i < n; i++) {
      const box = await loc.nth(i).boundingBox();
      if (box) expect(box.height, `第 ${i} 個`).toBeGreaterThanOrEqual(43.5);
    }
  };
  await tall(banner.locator('button'));

  await page.getByTestId('fix-open').first().click();
  const sheet = page.getByTestId('fix-sheet');
  await expect(sheet).toBeVisible();
  await tall(sheet.locator('button'));
  await tall(sheet.locator('input'));
  await noHorizontalScroll(page);
  // 送出鈕固定在面板底部、一直看得到；內容區可捲動
  await expect(page.getByTestId('fix-submit')).toBeInViewport();
  const scroller = await sheet.evaluate((el) => {
    const s = el.querySelector('.overflow-y-auto') as HTMLElement | null;
    return s ? getComputedStyle(s).overflowY : null;
  });
  expect(scroller).toBe('auto');
  const box = (await sheet.boundingBox())!;
  expect(box.width).toBeLessThanOrEqual(375);
  expect(box.y + box.height).toBeLessThanOrEqual(667 + 1);
});

test('上班時間損毀的漏卡：橫幅照列，面板顯示請找老闆處理、不能送出、不自動跳出', async ({
  page,
}) => {
  const { emp } = await newEmp();
  insertAttendance({
    user_id: emp.id,
    date: twDayOffset(-2),
    clock_in: 'garbage',
    clock_out: 'garbage',
    clockout_missing: 1,
  });
  await uiLogin(page, emp);
  await expect(page.getByTestId('fix-banner')).toContainText('沒有下班卡');
  await page.getByTestId('att-clock-in-btn').click();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  await page.waitForTimeout(1000);
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  await page.getByTestId('fix-open').click();
  await expect(page.getByTestId('fix-corrupt')).toHaveText('上班時間損毀，請找老闆處理');
  await expect(page.getByTestId('fix-submit')).toBeDisabled();
});

test('橘色提醒：上班滿 11 小時 30 分，狀態區改橘色並提醒下班', async ({ page }) => {
  const { emp } = await newEmp();
  insertPunch(emp, { startedHoursAgo: 11.6 });
  await uiLogin(page, emp);
  const st = page.getByTestId('att-widget-status');
  await expect(st).toContainText(/已上班 11 小時 3\d 分，下班記得打卡/);
  await expect(st).toHaveAttribute('data-warn', 'true');

  const { emp: emp2 } = await newEmp();
  insertPunch(emp2, { startedHoursAgo: 11.2 });
  await page.getByRole('button', { name: '登出系統' }).click();
  await submitLogin(page, emp2.username, emp2.password);
  await expect(page.getByTestId('att-widget-status')).toContainText('已上班 11 小時 1');
  await expect(page.getByTestId('att-widget-status')).not.toContainText('下班記得打卡');
});

test('橫幅各狀態：等確認可撤回、已確認可關閉、主管已直接處理可關閉', async ({ page }) => {
  const { emp } = await newEmp();
  const r1 = insertPunch(emp, { twDate: twDayOffset(-2), twTime: '09:00', missing: true });
  const r2 = insertPunch(emp, { twDate: twDayOffset(-3), twTime: '09:00', missing: true });
  const r3 = insertPunch(emp, { twDate: twDayOffset(-4), twTime: '09:00', missing: true });
  const s1 = await submitFix(emp, {
    kind: 'CLOCK_OUT',
    recordId: r1,
    clockOut: '18:00',
    reason: '忘了打',
  });
  const s2 = await submitFix(emp, {
    kind: 'CLOCK_OUT',
    recordId: r2,
    clockOut: '18:00',
    reason: '忘了打',
  });
  const s3 = await submitFix(emp, {
    kind: 'CLOCK_OUT',
    recordId: r3,
    clockOut: '18:00',
    reason: '忘了打',
  });
  // s1 等確認；s2 確認；s3 主管直接處理
  const ap = await call('POST', `/attendance/fixes/${s2.json.request.id}/approve`, bossToken(), {
    version: s2.json.request.version,
  });
  expect(ap.status).toBe(200);
  const rs = await call('POST', `/attendance/${r3}/resolve`, bossToken(), {
    clockOut: '19:00',
    reason: '主管代補',
  });
  expect(rs.status).toBe(200);

  await uiLogin(page, emp);
  const banner = page.getByTestId('fix-banner');
  await expect(banner).toContainText('等主管確認'); // 第一項
  await expect(page.getByTestId('fix-banner-more')).toContainText('還有 2 筆');
  await page.getByTestId('fix-banner-more').click();
  await expect(banner).toContainText(new RegExp(`${md(twDayOffset(-3))}（.）已確認，工時 9 小時`));
  await expect(banner).toContainText(new RegExp(`${md(twDayOffset(-4))}（.）這一班主管已直接處理`));
  await page.getByTestId('fix-dismiss').first().click();
  await page.getByTestId('fix-dismiss').first().click();
  await expect(page.getByTestId('fix-dismiss')).toHaveCount(0);
  await expect(banner).toContainText('等主管確認');

  // 撤回
  await page.getByTestId('fix-withdraw').click();
  await page.getByTestId('confirm-ok').click();
  // 撤回後那筆回到「沒有下班卡」，可以重新補登
  await expect(banner).toContainText('沒有下班卡');
  await expect(banner).not.toContainText('等主管確認');
  const m = await mine(emp);
  expect(m.requests.filter((r: any) => r.id === s1.json.request.id)).toHaveLength(0);
  expect(s3.status).toBe(200);
});

test('整天補登撤回：確認框寫「這筆申請會取消」，撤回後申請不再出現', async ({ page }) => {
  const { emp } = await newEmp();
  const d = twDayOffset(-3);
  const sub = await submitFix(emp, {
    kind: 'FULL_DAY',
    date: d,
    clockIn: '09:00',
    clockOut: '18:00',
    reason: '忘了打',
  });
  expect(sub.status).toBe(200);
  await uiLogin(page, emp);
  await page.getByTestId('fix-withdraw').click();
  await expect(page.getByTestId('confirm-dialog')).toContainText(
    '撤回後這筆申請會取消，需要時可以重新補登。'
  );
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('fix-banner')).toHaveCount(0);
  const m = await mine(emp);
  expect(m.requests.filter((r: any) => r.status === 'PENDING')).toHaveLength(0);
});

test('打卡後補登資料的請求被較新的請求取代，面板仍照舊跳出', async ({ page }) => {
  const { emp } = await newEmp();
  insertPunch(emp, { twDate: twDayOffset(-1), twTime: '20:00', missing: true });
  await uiLogin(page, emp);
  await expect(page.getByTestId('fix-banner')).toContainText('沒有下班卡');

  // 打卡後的第一個 mine 請求故意拖慢；期間另一個請求先回來，讓它變成「較舊的請求」
  let armed = true;
  let calls = 0;
  await page.route('**/api/attendance/fixes/mine', async (route) => {
    calls++;
    if (armed) {
      armed = false;
      await new Promise((r) => setTimeout(r, 1500));
    }
    await route.continue();
  });
  await page.getByTestId('att-clock-in-btn').click();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  await expect.poll(() => calls).toBe(1);
  await page.evaluate(() => window.dispatchEvent(new Event('punch-fix-updated')));
  await expect.poll(() => calls).toBe(2);
  // 較舊的那個回來後，面板仍要跳出
  await expect(page.getByTestId('fix-sheet')).toBeVisible({ timeout: 8000 });
  await expect(page.getByTestId('fix-just-in')).toContainText(/今天 \d{2}:\d{2} 已上班/);
});

test('連續關閉兩筆結果通知：第一筆的請求還沒回來時按第二筆，兩筆都要送出並消失', async ({
  page,
}) => {
  const { emp } = await newEmp();
  for (const n of [2, 3]) {
    const rid = insertPunch(emp, { twDate: twDayOffset(-n), twTime: '09:00', missing: true });
    const s = await submitFix(emp, {
      kind: 'CLOCK_OUT',
      recordId: rid,
      clockOut: '18:00',
      reason: '忘了打',
    });
    const ap = await call('POST', `/attendance/fixes/${s.json.request.id}/approve`, bossToken(), {
      version: s.json.request.version,
    });
    expect(ap.status).toBe(200);
  }
  const seen: string[] = [];
  await page.route('**/api/attendance/fixes/*/seen', async (route) => {
    seen.push(route.request().url());
    await new Promise((r) => setTimeout(r, 1000));
    await route.continue();
  });

  await uiLogin(page, emp);
  await expect(page.getByTestId('fix-banner-more')).toContainText('還有 1 筆');
  await page.getByTestId('fix-banner-more').click();
  await expect(page.getByTestId('fix-dismiss')).toHaveCount(2);
  await page.getByTestId('fix-dismiss').nth(0).click();
  await page.getByTestId('fix-dismiss').nth(1).click();

  await expect(page.getByTestId('fix-dismiss')).toHaveCount(0);
  expect(seen).toHaveLength(2);
  expect(new Set(seen).size).toBe(2);
  expect((await mine(emp)).requests).toHaveLength(0);
});

test('關閉成功但緊接的重抓失敗：之後同編號的通知仍在新資料裡時會再顯示', async ({
  page,
  guard,
}) => {
  guard.expectError(/ERR_FAILED|Failed to fetch|Failed to load punch fixes|fixes\/mine/);
  const { emp } = await newEmp();
  const rid = insertPunch(emp, { twDate: twDayOffset(-2), twTime: '09:00', missing: true });
  const s = await submitFix(emp, {
    kind: 'CLOCK_OUT',
    recordId: rid,
    clockOut: '18:00',
    reason: '忘了打',
  });
  const ap = await call('POST', `/attendance/fixes/${s.json.request.id}/approve`, bossToken(), {
    version: s.json.request.version,
  });
  expect(ap.status).toBe(200);

  // 「已讀」回成功但不真的寫入：新資料裡同一個編號的通知還在
  await page.route('**/api/attendance/fixes/*/seen', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  );
  let failNextMine = false;
  let mineFailed = 0;
  await page.route('**/api/attendance/fixes/mine', async (route) => {
    if (failNextMine) {
      failNextMine = false;
      mineFailed++;
      await route.abort('failed');
      return;
    }
    await route.continue();
  });

  await uiLogin(page, emp);
  await expect(page.getByTestId('fix-dismiss')).toHaveCount(1);
  failNextMine = true;
  await page.getByTestId('fix-dismiss').click();
  await expect(page.getByTestId('fix-dismiss')).toHaveCount(0);
  await expect.poll(() => mineFailed).toBe(1);

  // 之後有新的更新（例如推播）：同編號的通知在新資料裡，要顯示出來
  await page.evaluate(() => window.dispatchEvent(new Event('punch-fix-updated')));
  await expect(page.getByTestId('fix-dismiss')).toHaveCount(1);
});
