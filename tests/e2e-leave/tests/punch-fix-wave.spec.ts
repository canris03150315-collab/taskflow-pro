import path from 'path';
import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  uiLogin,
  openLeaves,
  call,
  bossToken,
  insertPunch,
  twDayOffset,
  twToday,
  twIso,
  noHorizontalScroll,
  REPO,
  TEST_DB,
  TestUser,
} from './helpers';

/** 總檢查修正輪：撤回、逾時防護、斷線後的結果判斷、60 秒更新（I1、I2、M2、M3、M4、M5）。 */

const mine = async (u: TestUser) => (await call('GET', '/attendance/fixes/mine', u.token)).json;
const submitFix = (u: TestUser, body: Record<string, unknown>) =>
  call('POST', '/attendance/fixes', u.token, body);
const NET_NOISE = /ERR_FAILED|Request failed|Failed to fetch|fixes|status of (400|409)/;

async function newEmp(label = '員工') {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label });
  return { dept, emp };
}
async function worldWithSup() {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  return { dept, sup };
}
async function mkFix(emp: TestUser, o: { date: string; inHm?: string; outHm?: string }) {
  const recId = insertPunch(emp, { twDate: o.date, twTime: o.inHm ?? '09:00', missing: true });
  const r = await submitFix(emp, {
    kind: 'CLOCK_OUT',
    recordId: recId,
    clockOut: o.outHm ?? '18:00',
    reason: '忘了打',
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return { recId, id: r.json.request.id as string, version: r.json.request.version as number };
}
const pickReason = (page: any, key = 'forgot') => page.getByTestId(`fix-reason-${key}`).click();
const punchCard = (page: any, id: string) =>
  page.locator(`[data-testid="punch-card"][data-punch-id="${id}"]`);
async function enterInbox(page: any, sup: TestUser) {
  await uiLogin(page, sup);
  await openLeaves(page);
  await expect(page.getByTestId('tab-review')).toHaveAttribute('aria-selected', 'true');
}
/** 直接改測試資料庫（只動測試副本） */
function dbRun(sql: string, params: unknown[]) {
  const Database = require(path.join(REPO, 'backend', 'node_modules', 'better-sqlite3'));
  const db = new Database(TEST_DB, { timeout: 10_000 });
  try {
    db.prepare(sql).run(...params);
  } finally {
    db.close();
  }
}
/** 這個請求永遠不回應（模擬訊號很差） */
const hang = () => new Promise<void>(() => {});

// ---------------------------------------------------------------------------
// I1
// ---------------------------------------------------------------------------
test('I1 退回列有［改完重送］與［撤回］兩顆（同一列、至少 44px）；撤回後回到「沒有下班卡」，可重新補登', async ({
  page,
}) => {
  const { emp } = await newEmp();
  const f = await mkFix(emp, { date: twDayOffset(-2), inHm: '09:00', outHm: '18:00' });
  const rej = await call('POST', `/attendance/fixes/${f.id}/reject`, bossToken(), {
    version: f.version,
    reason: '時間不對',
  });
  expect(rej.status).toBe(200);

  await uiLogin(page, emp);
  const row = page.locator('[data-testid="fix-banner"] [data-kind="rejected"]');
  await expect(row).toContainText('時間不對');
  const resend = row.getByTestId('fix-resend');
  const withdraw = row.getByTestId('fix-withdraw');
  await expect(resend).toBeVisible();
  await expect(withdraw).toBeVisible();
  const a = (await resend.boundingBox())!;
  const b = (await withdraw.boundingBox())!;
  expect(a.height).toBeGreaterThanOrEqual(43.5);
  expect(b.height).toBeGreaterThanOrEqual(43.5);
  expect(Math.abs(a.y - b.y)).toBeLessThan(2); // 同一列
  expect(Math.abs(a.width - b.width)).toBeLessThan(2); // 與待確認列一樣平分

  await withdraw.click();
  await expect(page.getByTestId('confirm-dialog')).toContainText('回到「沒有下班卡」');
  await page.getByTestId('confirm-ok').click();
  await expect(page.locator('[data-testid="fix-banner"] [data-kind="rejected"]')).toHaveCount(0);
  await expect(page.getByTestId('fix-banner')).toContainText('沒有下班卡');
  expect((await mine(emp)).requests.filter((r: any) => r.id === f.id)).toHaveLength(0);

  // 另送一張（10:00–17:00 的概念：上班時間不能改，這裡補 17:00）也不再被舊的退回單擋住
  await page.getByTestId('fix-open').click();
  await page.getByTestId('fix-time').fill('17:00');
  await pickReason(page);
  await page.getByTestId('fix-submit').click();
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  await expect(page.getByTestId('fix-banner')).toContainText('等主管確認');
  await expect(page.locator('[data-testid="fix-banner"] [data-kind="rejected"]')).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// I2：員工端
// ---------------------------------------------------------------------------
test('I2 送出請求卡住：25 秒後結束送出中，顯示「網路不穩，尚未送出」，面板可以關閉、打卡鈕不被擋', async ({
  page,
  guard,
}) => {
  guard.expectError(NET_NOISE);
  const { emp } = await newEmp();
  insertPunch(emp, { twDate: twDayOffset(-2), twTime: '09:00', missing: true });
  await page.clock.install();
  await uiLogin(page, emp);
  await page.getByTestId('fix-open').click();
  await page.getByTestId('fix-time').fill('18:00');
  await pickReason(page);

  await page.route('**/api/attendance/fixes', (route) =>
    route.request().method() === 'POST' ? hang() : route.continue()
  );
  await page.getByTestId('fix-submit').click();
  await expect(page.getByTestId('fix-submit')).toContainText('送出中');
  await expect(page.getByTestId('fix-later')).toBeDisabled();

  await page.clock.fastForward(26000);
  await expect(page.getByTestId('fix-error')).toHaveText('網路不穩，尚未送出，請再試一次');
  await expect(page.getByTestId('fix-submit')).not.toContainText('送出中');
  await expect(page.getByTestId('fix-later')).toBeEnabled();
  await expect(page.getByTestId('fix-time')).toHaveValue('18:00'); // 內容保留
  await page.getByTestId('fix-later').click();
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  await expect(page.getByTestId('att-clock-in-btn')).toBeEnabled();
  expect((await mine(emp)).requests).toHaveLength(0);
});

test('I2 送出與重抓都卡住：兩段各自逾時，面板一定能關', async ({ page, guard }) => {
  guard.expectError(NET_NOISE);
  const { emp } = await newEmp();
  insertPunch(emp, { twDate: twDayOffset(-2), twTime: '09:00', missing: true });
  await page.clock.install();
  await uiLogin(page, emp);
  await page.getByTestId('fix-open').click();
  await page.getByTestId('fix-time').fill('18:00');
  await pickReason(page);

  await page.route('**/api/attendance/fixes', (route) =>
    route.request().method() === 'POST' ? hang() : route.continue()
  );
  await page.route('**/api/attendance/fixes/mine', () => hang());
  await page.getByTestId('fix-submit').click();
  await expect(page.getByTestId('fix-submit')).toContainText('送出中');
  await page.clock.fastForward(26000); // 送出逾時 → 開始重抓（也卡住）
  await expect(page.getByTestId('fix-submit')).toContainText('送出中'); // 還在等重抓
  await page.waitForTimeout(300);
  await page.clock.fastForward(26000); // 重抓逾時
  await expect(page.getByTestId('fix-error')).toHaveText('網路不穩，尚未送出，請再試一次');
  await expect(page.getByTestId('fix-later')).toBeEnabled();
  await page.getByTestId('fix-later').click();
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
});

test('I2 送出卡住但伺服器其實收到了：逾時後重抓發現已是等確認，當成已送出', async ({
  page,
  guard,
}) => {
  guard.expectError(NET_NOISE);
  const { emp } = await newEmp();
  insertPunch(emp, { twDate: twDayOffset(-2), twTime: '09:00', missing: true });
  await page.clock.install();
  await uiLogin(page, emp);
  await page.getByTestId('fix-open').click();
  await page.getByTestId('fix-time').fill('18:00');
  await pickReason(page);

  await page.route('**/api/attendance/fixes', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch(); // 伺服器收到並處理了，但回應一直沒回來
    await hang();
  });
  await page.getByTestId('fix-submit').click();
  await page.clock.fastForward(26000);
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  await expect(page.getByTestId('att-widget-notice')).toHaveText('已送出，等主管確認');
  expect((await mine(emp)).requests).toHaveLength(1);
});

test('I2 橫幅撤回請求卡住：25 秒後按鈕恢復並提示網路不穩，不顯示英文', async ({ page, guard }) => {
  guard.expectError(NET_NOISE);
  const { emp } = await newEmp();
  const f = await mkFix(emp, { date: twDayOffset(-2) });
  await page.clock.install();
  await uiLogin(page, emp);
  await page.route('**/api/attendance/fixes/*/withdraw', () => hang());
  const btn = page.getByTestId('fix-withdraw');
  await btn.click();
  await page.getByTestId('confirm-ok').click();
  await expect(btn).toBeDisabled();
  await page.clock.fastForward(26000);
  await expect(page.getByText('網路不穩，請稍後再試')).toBeVisible();
  await expect(page.getByText('Failed to fetch')).toHaveCount(0);
  await expect(btn).toBeEnabled();
  expect((await mine(emp)).requests.find((r: any) => r.id === f.id).status).toBe('PENDING');
});

// ---------------------------------------------------------------------------
// I2、M3：主管端
// ---------------------------------------------------------------------------
test('I2 主管確認請求卡住：25 秒後按鈕恢復並提示網路不穩', async ({ page, guard }) => {
  guard.expectError(NET_NOISE);
  const { dept, sup } = await worldWithSup();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id });
  const f = await mkFix(emp, { date: twDayOffset(-2) });
  await page.clock.install();
  await enterInbox(page, sup);
  const c = punchCard(page, f.id);
  await page.route('**/api/attendance/fixes/*/approve', () => hang());
  await c.getByTestId('punch-approve').click();
  await expect(c.getByTestId('punch-approve')).toBeDisabled();
  await page.clock.fastForward(26000);
  await expect(page.getByText('網路不穩，請稍後再試')).toBeVisible();
  await expect(c.getByTestId('punch-approve')).toBeEnabled();
  await expect(c).toHaveAttribute('data-status', 'PENDING');
});

test('I2 主管退回請求卡住：25 秒後退回面板恢復、顯示網路不穩、可再試或取消', async ({
  page,
  guard,
}) => {
  guard.expectError(NET_NOISE);
  const { dept, sup } = await worldWithSup();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id });
  const f = await mkFix(emp, { date: twDayOffset(-2) });
  await page.clock.install();
  await enterInbox(page, sup);
  await page.route('**/api/attendance/fixes/*/reject', () => hang());
  await punchCard(page, f.id).getByTestId('punch-reject').click();
  await page.getByRole('button', { name: '時間不對' }).click();
  await page.getByTestId('punch-reject-confirm').click();
  await expect(page.getByTestId('punch-reject-confirm')).toContainText('送出中');
  await page.clock.fastForward(26000);
  await expect(page.getByTestId('punch-reject-error')).toHaveText('網路不穩，請稍後再試');
  await expect(page.getByTestId('punch-reject-confirm')).toBeEnabled();
  await page.getByRole('button', { name: '取消' }).click();
  await expect(page.getByTestId('punch-reject-sheet')).toHaveCount(0);
});

test('M2 退回用打開面板那一刻的版本：員工在這之後改過，伺服器回 409，顯示文字並重抓', async ({
  page,
  guard,
}) => {
  guard.expectError(NET_NOISE);
  const { dept, sup } = await worldWithSup();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id });
  const f = await mkFix(emp, { date: twDayOffset(-2), outHm: '18:00' });
  await enterInbox(page, sup);
  const c = punchCard(page, f.id);
  await expect(c).toContainText('18:00');

  await c.getByTestId('punch-reject').click();
  await page.getByRole('button', { name: '時間不對' }).click();
  // 面板開著的時候，員工把申請改了（版本變新）；主管背景的清單會更新成新內容
  const ed = await call('PUT', `/attendance/fixes/${f.id}`, emp.token, {
    version: f.version,
    clockOut: '19:30',
    reason: '改過了',
  });
  expect(ed.status, JSON.stringify(ed.json)).toBe(200);
  await expect(c).toContainText('19:30', { timeout: 15000 });

  await page.getByTestId('punch-reject-confirm').click();
  await expect(page.getByText('這筆已變更，請重新整理')).toBeVisible();
  await expect(page.getByTestId('punch-reject-sheet')).toHaveCount(0);
  // 沒有退回成功：仍是新內容的待確認
  await expect(c).toHaveAttribute('data-status', 'PENDING');
  await expect(c).toContainText('19:30');
  const r = (await mine(emp)).requests.find((x: any) => x.id === f.id);
  expect(r.status).toBe('PENDING');
});

test('M3 確認時斷線、伺服器沒收到：顯示「網路不穩，請稍後再試」（不是英文），並重抓清單', async ({
  page,
  guard,
}) => {
  guard.expectError(NET_NOISE);
  const { dept, sup } = await worldWithSup();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id });
  const f = await mkFix(emp, { date: twDayOffset(-2) });
  await enterInbox(page, sup);
  const c = punchCard(page, f.id);
  let reviewGets = 0;
  page.on('request', (r) => {
    if (/\/fixes\/review\?status=pending/.test(r.url())) reviewGets++;
  });
  await page.route('**/api/attendance/fixes/*/approve', (route) => route.abort('failed'));
  await c.getByTestId('punch-approve').click();
  await expect(page.getByText('網路不穩，請稍後再試')).toBeVisible();
  await expect(page.getByText('Failed to fetch')).toHaveCount(0);
  await expect.poll(() => reviewGets).toBeGreaterThanOrEqual(1);
  await expect(c).toHaveAttribute('data-status', 'PENDING');
  await expect(c.getByTestId('punch-approve')).toBeEnabled();

  // 網路回來後再按：成功
  await page.unroute('**/api/attendance/fixes/*/approve');
  await c.getByTestId('punch-approve').click();
  await expect(c).toHaveAttribute('data-status', 'APPROVED');
});

test('M3 確認時回應掉了、但伺服器已處理：重抓後顯示「這筆已處理完成」，不顯示失敗', async ({
  page,
  guard,
}) => {
  guard.expectError(NET_NOISE);
  const { dept, sup } = await worldWithSup();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id });
  const f = await mkFix(emp, { date: twDayOffset(-2) });
  await enterInbox(page, sup);
  const c = punchCard(page, f.id);
  await page.route('**/api/attendance/fixes/*/approve', async (route) => {
    await route.fetch();
    await route.abort('failed');
  });
  await c.getByTestId('punch-approve').click();
  await expect(page.getByText('這筆已處理完成')).toBeVisible();
  await expect(page.getByText('網路不穩，請稍後再試')).toHaveCount(0);
  await expect(page.getByText('Failed to fetch')).toHaveCount(0);
  await expect(c).toHaveCount(0); // 已不在待確認清單
  expect((await mine(emp)).requests.find((x: any) => x.id === f.id).status).toBe('APPROVED');
});

test('M3 退回時斷線、伺服器沒收到：面板內顯示「網路不穩，請稍後再試」，面板保留可再試', async ({
  page,
  guard,
}) => {
  guard.expectError(NET_NOISE);
  const { dept, sup } = await worldWithSup();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id });
  const f = await mkFix(emp, { date: twDayOffset(-2) });
  await enterInbox(page, sup);
  let reviewGets = 0;
  page.on('request', (r) => {
    if (/\/fixes\/review\?status=pending/.test(r.url())) reviewGets++;
  });
  await page.route('**/api/attendance/fixes/*/reject', (route) => route.abort('failed'));
  await punchCard(page, f.id).getByTestId('punch-reject').click();
  await page.getByRole('button', { name: '時間不對' }).click();
  await page.getByTestId('punch-reject-confirm').click();
  await expect(page.getByTestId('punch-reject-error')).toHaveText('網路不穩，請稍後再試');
  await expect.poll(() => reviewGets).toBeGreaterThanOrEqual(1);
  await expect(page.getByTestId('punch-reject-confirm')).toBeEnabled();

  await page.unroute('**/api/attendance/fixes/*/reject');
  await page.getByTestId('punch-reject-confirm').click();
  await expect(page.getByTestId('punch-reject-sheet')).toHaveCount(0);
  await expect(punchCard(page, f.id)).toHaveAttribute('data-status', 'REJECTED');
});

test('M3 退回時回應掉了、但伺服器已處理：面板關閉，顯示「這筆已處理完成」', async ({
  page,
  guard,
}) => {
  guard.expectError(NET_NOISE);
  const { dept, sup } = await worldWithSup();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id });
  const f = await mkFix(emp, { date: twDayOffset(-2) });
  await enterInbox(page, sup);
  await page.route('**/api/attendance/fixes/*/reject', async (route) => {
    await route.fetch();
    await route.abort('failed');
  });
  await punchCard(page, f.id).getByTestId('punch-reject').click();
  await page.getByRole('button', { name: '時間不對' }).click();
  await page.getByTestId('punch-reject-confirm').click();
  await expect(page.getByText('這筆已處理完成')).toBeVisible();
  await expect(page.getByTestId('punch-reject-sheet')).toHaveCount(0);
  await expect(page.getByText('網路不穩，請稍後再試')).toHaveCount(0);
  expect((await mine(emp)).requests.find((x: any) => x.id === f.id).status).toBe('REJECTED');
});

// ---------------------------------------------------------------------------
// M4
// ---------------------------------------------------------------------------
test('M4 重送時伺服器回 409「這筆已經送出過了」：重抓後已是等確認，當成已送出', async ({
  page,
  guard,
}) => {
  guard.expectError(NET_NOISE);
  await page.routeWebSocket(/.*/, () => {}); // 擋掉推播，讓面板還以為沒送過
  const { emp } = await newEmp();
  const recId = insertPunch(emp, { twDate: twDayOffset(-2), twTime: '09:00', missing: true });
  await uiLogin(page, emp);
  await page.getByTestId('fix-open').click();
  await page.getByTestId('fix-time').fill('18:00');
  await pickReason(page);
  // 第一次其實已經送到（面板不知道）
  const first = await submitFix(emp, {
    kind: 'CLOCK_OUT',
    recordId: recId,
    clockOut: '18:00',
    reason: '忘了打',
  });
  expect(first.status).toBe(200);

  await page.getByTestId('fix-submit').click();
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  await expect(page.getByTestId('att-widget-notice')).toHaveText('已送出，等主管確認');
  await expect(page.getByTestId('fix-banner')).toContainText('等主管確認');
  expect((await mine(emp)).requests).toHaveLength(1);
});

test('M4 老闆自己送出（立即生效）時回應掉了：重抓後漏卡已不在清單，顯示已補登，不是錯誤；卡片狀態也更新', async ({
  page,
  guard,
}) => {
  guard.expectError(NET_NOISE);
  const dept = await createDept();
  const boss = await createUser({ role: 'BOSS', department: dept.id, label: '老闆' });
  const recId = insertPunch(boss, { twDate: twToday(), twTime: '00:01', missing: true });
  await uiLogin(page, boss);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'pending');
  await page.getByTestId('fix-open').click();
  await page.getByTestId('fix-time').fill('00:30');
  await pickReason(page);
  await page.route('**/api/attendance/fixes', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fetch(); // 伺服器已套用
    await route.abort('failed'); // 回應回不來
  });
  await page.getByTestId('fix-submit').click();
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  await expect(page.getByTestId('att-widget-notice')).toHaveText('這一班已補登完成');
  await expect(page.getByTestId('fix-error')).toHaveCount(0);
  // M5：卡片的狀態區跟著更新，不再寫「上一班沒有下班卡」
  await expect(page.getByTestId('att-widget')).not.toHaveAttribute('data-state', 'pending');
  await expect(page.getByTestId('att-widget')).not.toContainText('上一班沒有下班卡');
  expect((await mine(boss)).missing.find((m: any) => m.recordId === recId)).toBeUndefined();
});

// ---------------------------------------------------------------------------
// M5
// ---------------------------------------------------------------------------
test('M5 員工端每 60 秒更新補登資料：頁面可見才抓、隱藏時不抓、離開頁面（卸載）後不再抓', async ({
  page,
}) => {
  const { emp } = await newEmp();
  insertPunch(emp, { twDate: twDayOffset(-2), twTime: '09:00', missing: true });
  await page.addInitScript(() => {
    (window as any).__hid = false;
    Object.defineProperty(document, 'hidden', {
      configurable: true,
      get: () => (window as any).__hid,
    });
  });
  await page.clock.install();
  // 監聽在登入前就掛好；同時算「已送出」與「已結束（回應、失敗）」，快轉前要等進行中的請求歸零
  // （回應還沒回來就快轉，slowGuard 的 25 秒計時器會被假時鐘提早觸發）
  let n = 0;
  let inflight = 0;
  const isMine = (r: { url(): string }) => /\/api\/attendance\/fixes\/mine/.test(r.url());
  page.on('request', (r) => {
    if (isMine(r)) {
      n++;
      inflight++;
    }
  });
  const onEnd = (r: { url(): string }) => {
    if (isMine(r)) inflight--;
  };
  page.on('requestfinished', onEnd);
  page.on('requestfailed', onEnd);
  const settle = () => expect.poll(() => inflight).toBe(0);
  await uiLogin(page, emp);
  await expect(page.getByTestId('fix-banner')).toBeVisible();
  await settle();
  const base = n;

  await page.clock.fastForward(61000);
  await expect.poll(() => n).toBe(base + 1);
  await settle();

  // 隱藏時不抓
  await page.evaluate(() => ((window as any).__hid = true));
  await page.clock.fastForward(61000);
  await page.waitForTimeout(500);
  expect(n).toBe(base + 1);

  // 回到可見後下一次照抓
  await page.evaluate(() => ((window as any).__hid = false));
  await page.clock.fastForward(61000);
  await expect.poll(() => n).toBe(base + 2);
  await settle();

  // 卸載：離開首頁（打卡卡片不在了）後計時器已清掉
  await page.getByTestId('nav-leaves').click();
  await expect(page.locator('h1', { hasText: '假表管理' })).toBeVisible();
  await page.waitForTimeout(500);
  const after = n;
  await page.clock.fastForward(61000);
  await page.waitForTimeout(500);
  expect(n).toBe(after);
});

test('M5 補登確認後：橫幅與打卡卡片的狀態區一起更新，且只多抓一次狀態（沒有重抓迴圈）', async ({
  page,
}) => {
  await page.routeWebSocket(/.*/, () => {}); // 不靠推播：直接送「補登有更新」的訊號
  const { emp } = await newEmp();
  // 打卡卡片的「待補登」要今天的那一筆漏卡（同 attendance-widget A7）
  const f = await mkFix(emp, { date: twToday(), inHm: '00:01', outHm: '00:30' });
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'pending');
  await expect(page.getByTestId('att-widget')).toContainText('上一班沒有下班卡');

  const ap = await call('POST', `/attendance/fixes/${f.id}/approve`, bossToken(), {
    version: f.version,
  });
  expect(ap.status).toBe(200);

  let statusGets = 0;
  page.on('request', (r) => {
    if (/\/api\/attendance\/status/.test(r.url())) statusGets++;
  });
  await page.evaluate(() => window.dispatchEvent(new Event('punch-fix-updated')));
  await expect(page.getByTestId('fix-banner')).toContainText('已確認');
  await expect(page.getByTestId('att-widget')).not.toContainText('上一班沒有下班卡');
  await expect(page.getByTestId('att-widget')).not.toHaveAttribute('data-state', 'pending');
  await page.waitForTimeout(1500);
  expect(statusGets).toBe(1);

  // 之後再來一次更新訊號（清單沒有再少東西）：不會再抓狀態
  await page.evaluate(() => window.dispatchEvent(new Event('punch-fix-updated')));
  await page.waitForTimeout(1000);
  expect(statusGets).toBe(1);
});

test('M5 打卡進行中補登清單變動：不干擾打卡（上班卡照常成功、狀態是剛打的那一班）', async ({
  page,
}) => {
  await page.routeWebSocket(/.*/, () => {});
  const { emp } = await newEmp();
  const f = await mkFix(emp, { date: twDayOffset(-2) });
  await uiLogin(page, emp);
  const ap = await call('POST', `/attendance/fixes/${f.id}/approve`, bossToken(), {
    version: f.version,
  });
  expect(ap.status).toBe(200);
  // 讓上班卡的回應慢一點，補登更新剛好落在打卡進行中
  await page.route('**/api/attendance/clock-in', async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.getByTestId('att-clock-in-btn').click();
  await page.evaluate(() => window.dispatchEvent(new Event('punch-fix-updated')));
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  await page.waitForTimeout(1500);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  await expect(page.getByTestId('att-clock-out-btn')).toBeEnabled();
});

// ---------------------------------------------------------------------------
// M6、M7
// ---------------------------------------------------------------------------
test('M6 修改漏下班卡申請：上班時間與預覽用該筆紀錄「目前」的上班時間', async ({ page }) => {
  await page.routeWebSocket(/.*/, () => {});
  const { emp } = await newEmp();
  const d = twDayOffset(-2);
  const f = await mkFix(emp, { date: d, inHm: '09:00', outHm: '18:00' });
  await uiLogin(page, emp);
  await expect(page.getByTestId('fix-banner')).toContainText('等主管確認');

  // 申請送出之後，老闆把那筆紀錄的上班時間改成 10:00（申請裡仍是 09:00）
  dbRun('UPDATE attendance_records SET clock_in = ? WHERE id = ?', [twIso(d, '10:00'), f.recId]);
  await page.evaluate(() => window.dispatchEvent(new Event('focus'))); // 回到前景 → 重抓

  await expect.poll(async () => (await mine(emp)).missing[0].clockIn).toBe(twIso(d, '10:00'));
  await page.getByTestId('fix-edit').click();
  await expect(page.getByTestId('fix-sheet')).toBeVisible();
  await expect(page.getByTestId('fix-in')).toContainText('10:00');
  await expect(page.getByTestId('fix-in')).not.toContainText('09:00');
  await expect(page.getByTestId('fix-time')).toHaveValue('18:00');
  await expect(page.getByTestId('fix-preview')).toContainText('10:00 → ');
  await expect(page.getByTestId('fix-preview')).toContainText('共 8 小時');
});

test('M7 主管卡片上 PENDING 寫「待確認」，員工端橫幅仍寫「等主管確認」', async ({
  page,
  newCtx,
}) => {
  const { dept, sup } = await worldWithSup();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id });
  const f = await mkFix(emp, { date: twDayOffset(-2) });
  await enterInbox(page, sup);
  const chip = punchCard(page, f.id).getByTestId('punch-status-chip');
  await expect(chip).toHaveText('待確認');
  await expect(chip).toHaveAttribute('data-status', 'PENDING');
  await expect(punchCard(page, f.id)).not.toContainText('等主管確認');

  const { page: empPage } = await newCtx();
  await uiLogin(empPage, emp);
  await expect(
    empPage.locator('[data-testid="fix-banner"]').getByTestId('punch-status-chip')
  ).toHaveText('等主管確認');
});

test('M4 修改整天申請 A 的上班時間撞到另一張 B：顯示伺服器的 409 文字，面板留著，不顯示已送出，A 沒變', async ({
  page,
  guard,
}) => {
  guard.expectError(NET_NOISE);
  const { emp } = await newEmp();
  const d = twDayOffset(-3);
  const mk = async (inHm: string, outHm: string) => {
    const r = await submitFix(emp, {
      kind: 'FULL_DAY',
      date: d,
      clockIn: inHm,
      clockOut: outHm,
      reason: '忘了打',
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    return r.json.request;
  };
  const A = await mk('08:00', '12:00');
  await mk('13:00', '17:00');
  await uiLogin(page, emp);
  await page.getByTestId('fix-banner-more').click();
  await page
    .locator('[data-testid="fix-banner"] [data-kind="pending"]', { hasText: '08:00' })
    .getByTestId('fix-edit')
    .click();
  await expect(page.getByTestId('fix-sheet')).toBeVisible();
  await page.getByTestId('fix-in-time').fill('13:00');
  await page.getByTestId('fix-time').fill('17:30');
  await page.getByTestId('fix-submit').click();

  await expect(page.getByTestId('fix-error')).toHaveText('這筆已經送出過了');
  await expect(page.getByTestId('fix-sheet')).toBeVisible();
  await expect(page.getByTestId('fix-in-time')).toHaveValue('13:00');
  await expect(page.getByTestId('fix-time')).toHaveValue('17:30');
  await expect(page.getByTestId('att-widget-notice')).toHaveCount(0);
  const a = (await mine(emp)).requests.find((r: any) => r.id === A.id);
  expect(a.version).toBe(A.version);
  expect(a.clockIn).toBe(A.clockIn);
  expect(a.clockOut).toBe(A.clockOut);
});

// ---------------------------------------------------------------------------
// 375px
// ---------------------------------------------------------------------------
test('375px：退回列兩顆按鈕都至少 44px，沒有水平捲軸', async ({ newCtx }) => {
  const { emp } = await newEmp();
  const f = await mkFix(emp, { date: twDayOffset(-2), inHm: '09:00', outHm: '18:00' });
  await call('POST', `/attendance/fixes/${f.id}/reject`, bossToken(), {
    version: f.version,
    reason: '時間不對，請當面說明一下，字多一點測試換行',
  });
  const { page } = await newCtx({ viewport: { width: 375, height: 800 } });
  await uiLogin(page, emp);
  const row = page.locator('[data-testid="fix-banner"] [data-kind="rejected"]');
  await expect(row.getByTestId('fix-withdraw')).toBeVisible();
  for (const id of ['fix-resend', 'fix-withdraw']) {
    const box = (await row.getByTestId(id).boundingBox())!;
    expect(box.height, id).toBeGreaterThanOrEqual(43.5);
    expect(box.x + box.width, id).toBeLessThanOrEqual(375);
  }
  await noHorizontalScroll(page);
});
