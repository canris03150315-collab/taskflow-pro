import path from 'path';
import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  createLeave,
  createSchedule,
  nextWindow,
  insertSchedule,
  insertLegacyLeave,
  uiLogin,
  submitLogin,
  openLeaves,
  openDataCenter,
  openFixBanner,
  gotoTab,
  call,
  insertPunch,
  twDayOffset,
  noHorizontalScroll,
  card,
  REPO,
  TEST_DB,
  TestUser,
} from './helpers';

/** 主管端：在「待我審核」確認或退回員工的補登申請（設計第 7、8 節）。 */

const mine = async (u: TestUser) => (await call('GET', '/attendance/fixes/mine', u.token)).json;
const md = (d: string) => d.slice(5).replace('-', '/');

async function world() {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  return { dept, sup };
}
async function newEmp(deptId: string, label = '員工') {
  return createUser({ role: 'EMPLOYEE', department: deptId, label });
}

/** 員工先有一筆待補登紀錄，再送出補登申請。回傳 { recId, id, version }。 */
async function mkFix(
  emp: TestUser,
  o: { date: string; inHm?: string; outHm?: string; reason?: string; outDate?: string }
) {
  const recId = insertPunch(emp, { twDate: o.date, twTime: o.inHm ?? '09:00', missing: true });
  const r = await call('POST', '/attendance/fixes', emp.token, {
    kind: 'CLOCK_OUT',
    recordId: recId,
    clockOut: o.outHm ?? '18:00',
    ...(o.outDate ? { clockOutDate: o.outDate } : {}),
    reason: o.reason ?? '忘了打',
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return { recId, id: r.json.request.id as string, version: r.json.request.version as number };
}

/** 直接改測試資料庫（只動測試副本）。 */
function dbRun(sql: string, params: unknown[]) {
  const Database = require(path.join(REPO, 'backend', 'node_modules', 'better-sqlite3'));
  const db = new Database(TEST_DB, { timeout: 10_000 });
  try {
    db.prepare(sql).run(...params);
  } finally {
    db.close();
  }
}
/** 讓一張申請「等了 n 天」（等待天數以 updated_at 計）。 */
function backdateFix(id: string, days: number) {
  const iso = new Date(Date.now() - days * 86400000 - 3600000).toISOString();
  dbRun('UPDATE attendance_fix_requests SET created_at = ?, updated_at = ? WHERE id = ?', [
    iso,
    iso,
    id,
  ]);
}

const punchCard = (page: any, id: string) =>
  page.locator(`[data-testid="punch-card"][data-punch-id="${id}"]`);

/** 登入主管、進假表頁；補登卡片預設在「待我審核」。 */
async function enterInbox(page: any, sup: TestUser) {
  await uiLogin(page, sup);
  await openLeaves(page);
  await expect(page.getByTestId('tab-review')).toHaveAttribute('aria-selected', 'true');
}

test('主管從側欄數字進到補登卡片，一鍵確認，數字減一，員工橫幅顯示已確認', async ({
  page,
  newCtx,
}) => {
  const { dept, sup } = await world();
  const emp1 = await newEmp(dept.id, '員工甲');
  const emp2 = await newEmp(dept.id, '員工乙');
  const d1 = twDayOffset(-2);
  const f1 = await mkFix(emp1, { date: d1, reason: '忘了打' });
  const f2 = await mkFix(emp2, { date: twDayOffset(-3), reason: '手機沒電' });

  await uiLogin(page, sup);
  // 側欄數字是補登筆數
  await expect(page.getByTestId('nav-leaves-badge')).toHaveText('2');
  await page.getByTestId('nav-leaves').click();
  await expect(page.getByTestId('tab-review')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('tab-review')).toContainText('待我審核 (2)');
  await expect(page.getByTestId('punch-card')).toHaveCount(2);

  const c1 = punchCard(page, f1.id);
  await expect(c1).toContainText(emp1.name);
  await expect(c1).toContainText('忘了打');
  await expect(c1).toContainText(md(d1));
  await expect(c1).toContainText('09:00');
  await expect(c1).toContainText('18:00');
  await expect(c1).toContainText('9 小時');
  await expect(punchCard(page, f2.id)).toContainText('手機沒電');

  await c1.getByTestId('punch-approve').click();
  await expect(c1).toHaveAttribute('data-status', 'APPROVED');
  await expect(c1.getByTestId('punch-status-chip')).toContainText('已確認');
  await expect(c1.getByTestId('punch-approve')).toHaveCount(0);
  // 數字減一
  await expect(page.getByTestId('nav-leaves-badge')).toHaveText('1');
  await expect(page.getByTestId('tab-review')).toContainText('待我審核 (1)');

  // 員工那邊：橫幅顯示已確認（含日期）
  const { page: empPage } = await newCtx();
  await empPage.goto('/');
  await submitLogin(empPage, emp1.username, emp1.password);
  await expect(empPage.getByTestId('fix-banner')).toContainText(
    new RegExp(`${md(d1)}（.）已確認，工時 9 小時`)
  );
  const m = await mine(emp1);
  expect(m.requests.find((r: any) => r.id === f1.id).status).toBe('APPROVED');
});

test('退回要選理由；選其他要打字', async ({ page }) => {
  const { dept, sup } = await world();
  const emp = await newEmp(dept.id);
  const f = await mkFix(emp, { date: twDayOffset(-2) });
  await enterInbox(page, sup);
  const c = punchCard(page, f.id);
  await c.getByTestId('punch-reject').click();

  const sheet = page.getByTestId('punch-reject-sheet');
  await expect(sheet).toBeVisible();
  const confirm = page.getByTestId('punch-reject-confirm');
  await expect(confirm).toBeDisabled(); // 沒選理由
  for (const t of ['時間不對', '那天是休假', '請當面說明', '其他']) {
    await expect(sheet.getByRole('button', { name: t, exact: true })).toBeVisible();
  }
  await sheet.getByRole('button', { name: '其他', exact: true }).click();
  await expect(confirm).toBeDisabled(); // 選其他但沒打字
  await page.getByTestId('punch-reject-text').fill('   ');
  await expect(confirm).toBeDisabled(); // 只有空白
  await page.getByTestId('punch-reject-text').fill('請改成實際下班時間');
  await expect(confirm).toBeEnabled();
  // 改選固定理由後不需要打字
  await sheet.getByRole('button', { name: '時間不對', exact: true }).click();
  await expect(page.getByTestId('punch-reject-text')).toHaveCount(0);
  await expect(confirm).toBeEnabled();
  await sheet.getByRole('button', { name: '其他', exact: true }).click();
  await page.getByTestId('punch-reject-text').fill('請改成實際下班時間');
  await confirm.click();

  await expect(sheet).toHaveCount(0);
  await expect(c).toHaveAttribute('data-status', 'REJECTED');
  await expect(c).toContainText('請改成實際下班時間');
  const r = (await mine(emp)).requests.find((x: any) => x.id === f.id);
  expect(r.status).toBe('REJECTED');
  expect(r.decisionNote).toBe('請改成實際下班時間');
});

test('黃標：超過 14 小時、當天排休；一般情況沒有', async ({ page }) => {
  const { dept, sup } = await world();
  const normal = await newEmp(dept.id, '一般');
  const long = await newEmp(dept.id, '超長');
  const off = await newEmp(dept.id, '排休');
  const leave = await newEmp(dept.id, '請假');
  const half = await newEmp(dept.id, '半天');
  const dLong = twDayOffset(-2);
  const dOff = twDayOffset(-3);
  const dLeave = twDayOffset(-4);
  const dHalf = twDayOffset(-5);
  const fNormal = await mkFix(normal, { date: twDayOffset(-1), inHm: '09:00', outHm: '18:00' });
  const fLong = await mkFix(long, { date: dLong, inHm: '08:00', outHm: '23:00' }); // 15 小時
  const fOff = await mkFix(off, { date: dOff });
  const fLeave = await mkFix(leave, { date: dLeave });
  const fHalf = await mkFix(half, { date: dHalf });
  insertSchedule({
    user_id: off.id,
    department_id: dept.id,
    year: Number(dOff.slice(0, 4)),
    month: Number(dOff.slice(5, 7)),
    days: [Number(dOff.slice(8, 10))],
    status: 'APPROVED',
  });
  insertLegacyLeave({
    user_id: leave.id,
    department_id: dept.id,
    leave_type: 'ANNUAL',
    start_date: dLeave,
    status: 'APPROVED',
  });
  dbRun(
    `INSERT INTO leave_requests (id, user_id, department_id, leave_type, start_date, end_date,
       start_period, end_period, days, reason, status, has_conflict, conflict_override, created_at, updated_at)
     VALUES (?,?,?,?,?,?, 'AM','AM', 0.5, 'half', 'APPROVED', 0, 0, ?, ?)`,
    [
      `half-${Date.now()}`,
      half.id,
      dept.id,
      'ANNUAL',
      dHalf,
      dHalf,
      new Date().toISOString(),
      new Date().toISOString(),
    ]
  );

  await enterInbox(page, sup);
  const flags = (id: string) => punchCard(page, id).getByTestId('punch-flag');
  await expect(punchCard(page, fNormal.id)).toBeVisible();
  await expect(flags(fNormal.id)).toHaveCount(0);
  await expect(flags(fLong.id)).toHaveCount(1);
  await expect(flags(fLong.id)).toHaveText('工時超過 14 小時');
  await expect(flags(fOff.id)).toHaveText('當天排休');
  await expect(flags(fLeave.id)).toHaveText('當天已請假');
  // 半天假不是黃標，只是一行普通文字
  await expect(flags(fHalf.id)).toHaveCount(0);
  await expect(punchCard(page, fHalf.id).getByTestId('punch-day-info')).toContainText('半天');
});

test('等超過 3 天的「已等 N 天」是紅字粗體，沒超過的不是', async ({ page }) => {
  const { dept, sup } = await world();
  const a = await newEmp(dept.id, '舊單');
  const b = await newEmp(dept.id, '新單');
  const fOld = await mkFix(a, { date: twDayOffset(-6) });
  const fNew = await mkFix(b, { date: twDayOffset(-1) });
  backdateFix(fOld.id, 4);
  await enterInbox(page, sup);
  const old = punchCard(page, fOld.id).getByTestId('punch-waiting');
  await expect(old).toHaveText('已等 4 天');
  await expect(old).toHaveClass(/text-red-/);
  await expect(old).toHaveClass(/font-bold/);
  const fresh = punchCard(page, fNew.id).getByTestId('punch-waiting');
  await expect(fresh).toHaveText('今天送出');
  await expect(fresh).not.toHaveClass(/text-red-/);
  // 最久的排前面
  const ids = await page
    .getByTestId('punch-card')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-punch-id')));
  expect(ids.indexOf(fOld.id)).toBeLessThan(ids.indexOf(fNew.id));
});

test('當天另有一班：多一行普通文字，不標黃', async ({ page }) => {
  const { dept, sup } = await world();
  const emp = await newEmp(dept.id);
  const d = twDayOffset(-2);
  insertPunch(emp, { twDate: d, twTime: '12:00', out: 60 });
  const f = await mkFix(emp, { date: d, inHm: '08:00', outHm: '11:00' });
  await enterInbox(page, sup);
  const c = punchCard(page, f.id);
  await expect(c.getByTestId('punch-same-day')).toHaveText('當天另有一班 12:00 上班');
  await expect(c.getByTestId('punch-flag')).toHaveCount(0);
});

test('員工剛改過，主管按確認：提示已變更並更新成新內容', async ({ page, guard }) => {
  guard.expectError(/status of (400|409)|Request failed: POST .*\/approve/);
  // 擋掉推播：這條要驗的是「主管畫面還是舊的」時按確認的情況
  await page.routeWebSocket(/.*/, () => {});
  const { dept, sup } = await world();
  const emp = await newEmp(dept.id);
  const f = await mkFix(emp, { date: twDayOffset(-2), outHm: '18:00' });
  await enterInbox(page, sup);
  const c = punchCard(page, f.id);
  await expect(c).toContainText('18:00');

  const ed = await call('PUT', `/attendance/fixes/${f.id}`, emp.token, {
    version: f.version,
    clockOut: '19:30',
    reason: '改過了',
  });
  expect(ed.status, JSON.stringify(ed.json)).toBe(200);

  await c.getByTestId('punch-approve').click();
  await expect(page.getByText('這筆已變更，請重新整理')).toBeVisible();
  // 更新成新內容，仍是待確認
  await expect(c).toContainText('19:30');
  await expect(c).toContainText('改過了');
  await expect(c).toHaveAttribute('data-status', 'PENDING');
  await expect(c.getByTestId('punch-approve')).toBeEnabled();
  // 再按一次就成功
  await c.getByTestId('punch-approve').click();
  await expect(c).toHaveAttribute('data-status', 'APPROVED');
  expect((await mine(emp)).requests.find((r: any) => r.id === f.id).status).toBe('APPROVED');
});

test('部分重疊：確認被擋，卡片內顯示重疊說明並保留，可以退回', async ({ page, guard }) => {
  guard.expectError(/status of (400|409)|Request failed: POST .*\/approve/);
  const { dept, sup } = await world();
  const emp = await newEmp(dept.id);
  const d = twDayOffset(-2);
  const r = await call('POST', '/attendance/fixes', emp.token, {
    kind: 'FULL_DAY',
    date: d,
    clockIn: '09:00',
    clockOut: '12:00',
    reason: '整天忘了打',
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const id = r.json.request.id as string;
  // 申請送出後，另一班（11:00 起）被補進來：只重疊一部分
  insertPunch(emp, { twDate: d, twTime: '11:00', out: 120 });

  await enterInbox(page, sup);
  const c = punchCard(page, id);
  await c.getByTestId('punch-approve').click();
  await expect(c.getByTestId('punch-note')).toContainText('11:00 或更早');
  await expect(c).toHaveAttribute('data-status', 'PENDING');
  await expect(c.getByTestId('punch-approve')).toBeEnabled(); // 沒被卡住
  await c.getByTestId('punch-reject').click();
  await page.getByRole('button', { name: '時間不對', exact: true }).click();
  await page.getByTestId('punch-reject-confirm').click();
  await expect(c).toHaveAttribute('data-status', 'REJECTED');
});

test('總覽那一行點了到待我審核；待補登清單顯示已申請', async ({ page }) => {
  const { dept, sup } = await world();
  const a = await newEmp(dept.id, '已送');
  const b = await newEmp(dept.id, '未送');
  const c = await newEmp(dept.id, '逾期');
  const fA = await mkFix(a, { date: twDayOffset(-1) });
  const recB = insertPunch(b, { twDate: twDayOffset(-3), twTime: '09:00', missing: true });
  const fC = await mkFix(c, { date: twDayOffset(-5) });
  backdateFix(fC.id, 4);

  await uiLogin(page, sup);
  await openDataCenter(page);
  const line = page.getByTestId('att-fix-review-line');
  await expect(line).toHaveText('2 筆補登等你確認，其中 1 筆已超過 3 天');
  await openFixBanner(page);
  await expect(page.getByTestId(`att-fix-status-${fA.recId}`)).toHaveText('已申請');
  await expect(page.getByTestId(`att-fix-status-${recB}`)).toHaveText('等員工申請（已 3 天）');
  await expect(page.getByTestId(`att-fix-status-${fC.recId}`)).toHaveText('已申請');

  await line.click();
  await expect(page.locator('h1', { hasText: '假表管理' })).toBeVisible();
  await expect(page.getByTestId('tab-review')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('punch-card')).toHaveCount(2);
  await expect(punchCard(page, fA.id)).toBeVisible();
});

test('從總覽進到待我審核之後，離開再從側欄回假表頁，不會被硬切分頁', async ({ page }) => {
  const { dept, sup } = await world();
  const a = await newEmp(dept.id);
  await mkFix(a, { date: twDayOffset(-1) });
  await uiLogin(page, sup);
  await openDataCenter(page);
  await page.getByTestId('att-fix-review-line').click();
  await expect(page.getByTestId('tab-review')).toHaveAttribute('aria-selected', 'true');
  await gotoTab(page, 'mine');
  await page.getByRole('button', { name: '部門數據中心' }).click();
  await expect(page.getByTestId('att-tab')).toBeVisible();
  // 側欄回到假表頁：用預設分頁（有待審 → 待我審核），再手動切到「我的假」要能停住
  await page.getByTestId('nav-leaves').click();
  await gotoTab(page, 'mine');
  await page.waitForTimeout(800);
  await expect(page.getByTestId('tab-mine')).toHaveAttribute('aria-selected', 'true');
});

test('有審核假期權限的一般員工看不到補登', async ({ page }) => {
  const dept = await createDept();
  const reviewer = await createUser({
    role: 'EMPLOYEE',
    department: dept.id,
    label: '代審',
    permissions: ['APPROVE_LEAVES'],
  });
  const colleague = await newEmp(dept.id, '同事');
  const f = await mkFix(colleague, { date: twDayOffset(-2) });
  // 伺服器本身也不給他看
  const direct = await call('GET', '/attendance/fixes/review', reviewer.token);
  expect(direct.status).toBe(403);
  const approve = await call('POST', `/attendance/fixes/${f.id}/approve`, reviewer.token, {
    version: f.version,
  });
  expect(approve.status).toBe(403);

  const reviewCalls: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/attendance/fixes/review')) reviewCalls.push(r.url());
  });
  await uiLogin(page, reviewer);
  await openLeaves(page);
  await gotoTab(page, 'review');
  await expect(page.getByTestId('nav-leaves-badge')).toHaveCount(0);
  await expect(page.getByTestId('tab-review')).not.toContainText('(');
  await expect(page.getByTestId('inbox-filter-punch')).toHaveCount(0);
  await expect(page.getByTestId('punch-card')).toHaveCount(0);
  expect(reviewCalls).toEqual([]);
});

test('既有請假、排休的審核與批次批准不受影響', async ({ page }) => {
  const { dept, sup } = await world();
  const emp = await newEmp(dept.id, '請假人');
  const emp2 = await newEmp(dept.id, '補登人');
  const w = nextWindow();
  const leaveId = await createLeave(emp, { start: w.start });
  await createSchedule(emp, [3, 10]);
  const f = await mkFix(emp2, { date: twDayOffset(-2) });

  await enterInbox(page, sup);
  await expect(page.getByTestId('tab-review')).toContainText('待我審核 (3)');
  await expect(card(page, leaveId)).toBeVisible();
  await expect(page.getByTestId('schedule-card')).toHaveCount(1);
  await expect(punchCard(page, f.id)).toBeVisible();

  // 篩選：補登只出現在「全部」與「補登」
  await page.getByTestId('inbox-filter-leave').click();
  await expect(page.getByTestId('punch-card')).toHaveCount(0);
  await expect(page.getByTestId('schedule-card')).toHaveCount(0);
  await expect(card(page, leaveId)).toBeVisible();
  await page.getByTestId('inbox-filter-schedule').click();
  await expect(page.getByTestId('punch-card')).toHaveCount(0);
  await expect(page.getByTestId('leave-card')).toHaveCount(0);
  await page.getByTestId('inbox-filter-punch').click();
  await expect(page.getByTestId('leave-card')).toHaveCount(0);
  await expect(page.getByTestId('schedule-card')).toHaveCount(0);
  await expect(page.getByTestId('punch-card')).toHaveCount(1);
  // 補登沒有批次批准
  await page.getByTestId('inbox-filter-all').click();
  const batch = page.getByTestId('batch-approve');
  if (await batch.count()) {
    const n = Number(((await batch.innerText()).match(/(\d+) 張/) || [])[1]);
    expect(n).toBeLessThanOrEqual(2);
  }

  // 請假、排休照常批准；補登不受影響
  await card(page, leaveId).getByTestId('leave-approve').click();
  await expect(card(page, leaveId)).toHaveAttribute('data-status', 'APPROVED');
  await page.getByTestId('schedule-approve').click();
  await expect(page.getByTestId('schedule-card')).toHaveAttribute('data-status', 'APPROVED');
  await expect(punchCard(page, f.id)).toHaveAttribute('data-status', 'PENDING');
  expect((await mine(emp2)).requests.find((r: any) => r.id === f.id).status).toBe('PENDING');
  await expect(page.getByTestId('tab-review')).toContainText('待我審核 (1)');
});

test('確認後卡片留在原位顯示已確認，切換篩選後才離開', async ({ page }) => {
  const { dept, sup } = await world();
  const emp = await newEmp(dept.id);
  const f = await mkFix(emp, { date: twDayOffset(-2) });
  await enterInbox(page, sup);
  const c = punchCard(page, f.id);
  await c.getByTestId('punch-approve').click();
  await expect(c).toHaveAttribute('data-status', 'APPROVED');
  await expect(c.getByTestId('punch-status-chip')).toContainText('已確認');
  // 重新整理資料（60 秒更新的效果）也不會讓它消失
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(800);
  await expect(c).toBeVisible();

  // 切換篩選後才離開待審
  await page.getByTestId('inbox-filter-leave').click();
  await page.getByTestId('inbox-filter-all').click();
  await expect(page.getByTestId('punch-card')).toHaveCount(0);
  await expect(page.getByTestId('inbox-empty')).toBeVisible();
  // 已處理分頁才抓得到，並顯示已確認
  await page.getByTestId('inbox-status-done').click();
  await expect(c).toBeVisible();
  await expect(c).toHaveAttribute('data-status', 'APPROVED');
  await expect(c.getByTestId('punch-approve')).toHaveCount(0);
});

test('老闆改過上班時間：主管確認看到提示，退回後員工重送可確認', async ({ page, guard }) => {
  guard.expectError(/status of (400|409)|Request failed: POST .*\/approve/);
  const { dept, sup } = await world();
  const emp = await newEmp(dept.id);
  const f = await mkFix(emp, { date: twDayOffset(-2), inHm: '09:00', outHm: '18:00' });
  // 老闆把那筆待補登紀錄的上班時間改成 09:10
  const newIn = new Date(`${twDayOffset(-2)}T09:10:00+08:00`).toISOString();
  dbRun('UPDATE attendance_records SET clock_in = ?, clock_out = ? WHERE id = ?', [
    newIn,
    newIn,
    f.recId,
  ]);

  await enterInbox(page, sup);
  const c = punchCard(page, f.id);
  await c.getByTestId('punch-approve').click();
  await expect(c.getByTestId('punch-note')).toContainText('上班時間已被修改，請退回讓員工重送');
  await expect(c).toHaveAttribute('data-status', 'PENDING'); // 卡片保留
  await c.getByTestId('punch-reject').click();
  await page.getByRole('button', { name: '時間不對', exact: true }).click();
  await page.getByTestId('punch-reject-confirm').click();
  await expect(c).toHaveAttribute('data-status', 'REJECTED');

  // 員工重送（沿用同一張）
  const m = await mine(emp);
  const rejected = m.requests.find((r: any) => r.id === f.id);
  expect(rejected.status).toBe('REJECTED');
  const re = await call('PUT', `/attendance/fixes/${f.id}`, emp.token, {
    version: rejected.version,
    clockOut: '18:00',
    reason: '忘了打，上班時間已更正',
  });
  expect(re.status, JSON.stringify(re.json)).toBe(200);

  // 主管畫面收到更新後，同一張卡回到待確認，且可以確認
  await expect(c).toHaveAttribute('data-status', 'PENDING', { timeout: 15_000 });
  await expect(c).toContainText('09:10');
  await c.getByTestId('punch-approve').click();
  await expect(c).toHaveAttribute('data-status', 'APPROVED');
  expect((await mine(emp)).requests.find((r: any) => r.id === f.id).status).toBe('APPROVED');
});

test('老闆自己補登後，總覽顯示本月老闆自行補登 1 筆', async ({ page }) => {
  const dept = await createDept();
  const boss = await createUser({ role: 'BOSS', department: dept.id, label: '老闆' });
  const todayOf = async () => (await call('GET', '/attendance/today', boss.token)).json;
  const before = (await todayOf()).bossSelfCount ?? 0;
  const recId = insertPunch(boss, { twDate: twDayOffset(-1), twTime: '09:00', missing: true });
  const r = await call('POST', '/attendance/fixes', boss.token, {
    kind: 'CLOCK_OUT',
    recordId: recId,
    clockOut: '18:00',
    reason: '忘了打',
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  expect(r.json.request.status).toBe('APPROVED');

  await uiLogin(page, boss);
  await openDataCenter(page);
  await expect(page.getByTestId('att-boss-self')).toHaveText(`本月老闆自行補登 ${before + 1} 筆`);
});

test('375px 卡片可操作，按鈕高度都至少 44px，沒有水平捲軸', async ({ newCtx }) => {
  const { dept, sup } = await world();
  const emp = await newEmp(dept.id, '員工名字有點長的人');
  const d = twDayOffset(-2);
  insertPunch(emp, { twDate: d, twTime: '19:30', out: 30 });
  const f = await mkFix(emp, {
    date: d,
    inHm: '08:00',
    outHm: '19:00',
    reason: '手機沒電，回到家才發現沒有打下班卡，所以現在補登實際的下班時間',
  });
  insertLegacyLeave({
    user_id: emp.id,
    department_id: dept.id,
    leave_type: 'ANNUAL',
    start_date: d,
    status: 'APPROVED',
  });
  backdateFix(f.id, 4);
  const { page } = await newCtx({
    viewport: { width: 375, height: 667 },
    isMobile: true,
    hasTouch: true,
  });
  await page.goto('/');
  await submitLogin(page, sup.username, sup.password, true);
  await openLeaves(page, true);
  await expect(page.getByTestId('tab-review')).toHaveAttribute('aria-selected', 'true');
  const c = punchCard(page, f.id);
  await expect(c).toBeVisible();
  await noHorizontalScroll(page);
  const tall = async (loc: any) => {
    const n = await loc.count();
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      const box = await loc.nth(i).boundingBox();
      if (box) expect(box.height, `第 ${i} 個`).toBeGreaterThanOrEqual(43.5);
    }
  };
  await tall(c.locator('button'));
  await tall(page.getByTestId('inbox-filter-punch'));
  await c.getByTestId('punch-reject').click();
  const sheet = page.getByTestId('punch-reject-sheet');
  await expect(sheet).toBeVisible();
  await tall(sheet.locator('button'));
  await noHorizontalScroll(page);
  await page.getByRole('button', { name: '其他', exact: true }).click();
  await tall(sheet.locator('button'));
  await expect(page.getByTestId('punch-reject-confirm')).toBeInViewport();
  await page.getByRole('button', { name: '取消', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await c.getByTestId('punch-approve').click();
  await expect(c).toHaveAttribute('data-status', 'APPROVED');
  await noHorizontalScroll(page);
});
