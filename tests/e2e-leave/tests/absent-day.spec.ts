import path from 'path';
import { test, expect } from './fixtures';
import {
  REPO,
  TEST_DB,
  call,
  uiLogin,
  insertPunch,
  seedAbsentWorld,
  openDataCenter,
  createDept,
  createUser,
  twDayOffset,
  noHorizontalScroll,
  TestUser,
} from './helpers';

/**
 * 員工端：整天沒打卡的橫幅、補登與「不是漏打」回覆。
 * 每條都先 seedAbsentWorld()：員工在視窗內（昨天往前 14 天）每天都沒打卡，主管每天都有。
 * 請用當天新建的乾淨測試庫（休息日保險看全公司到班比例）；台灣時間 23:30–00:15 不跑。
 */

const mine = async (u: TestUser) => (await call('GET', '/attendance/fixes/mine', u.token)).json;
const md = (d: string) => d.slice(5).replace('-', '/');

function dbAll(sql: string, ...args: unknown[]): any[] {
  const Database = require(path.join(REPO, 'backend', 'node_modules', 'better-sqlite3'));
  const db = new Database(TEST_DB, { readonly: true, timeout: 10_000 });
  try {
    return db.prepare(sql).all(...args);
  } finally {
    db.close();
  }
}
const repliesOf = (u: TestUser) =>
  dbAll('SELECT * FROM attendance_absence_replies WHERE user_id = ?', u.id);
const fixRowsOf = (u: TestUser) =>
  dbAll('SELECT * FROM attendance_fix_requests WHERE user_id = ?', u.id);

/** 員工在 -14..-2 天都有一班，只剩昨天整天沒打卡 */
function fillAllButYesterday(emp: TestUser) {
  for (let n = 2; n <= 14; n++) {
    insertPunch(emp, { twDate: twDayOffset(-n), twTime: '09:00', out: 540 });
  }
}

const firstRow = (page: any) =>
  page.locator('[data-testid="fix-banner"] [data-kind="absent"]').first();

test('補登較早的一天：橫幅第一筆是最舊的那天，日期已選好、時間空白；送出後變「等主管確認」', async ({
  page,
}) => {
  const { emp } = await seedAbsentWorld();
  const oldest = twDayOffset(-14);
  await uiLogin(page, emp);

  const row = firstRow(page);
  await expect(row).toContainText(`${md(oldest)}（`);
  await expect(row).toContainText('沒有打卡紀錄');
  await expect(row).toContainText('忘了打卡請補登；那天請假或沒有班，請按「不是漏打」告訴主管');
  await row.getByTestId('absent-fix').click();

  await expect(page.getByTestId('fix-sheet')).toBeVisible();
  await expect(page.getByTestId('fix-day-other')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('fix-day-date')).toHaveValue(oldest);
  await expect(page.getByTestId('fix-in-time')).toHaveValue('');
  await expect(page.getByTestId('fix-time')).toHaveValue('');
  await expect(page.getByTestId('fix-submit')).toBeDisabled();

  await page.getByTestId('fix-in-time').fill('09:00');
  await page.getByTestId('fix-time').fill('18:00');
  await page.getByTestId('fix-reason-forgot').click();
  await page.getByTestId('fix-submit').click();

  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  // 那天不再出現在「整天沒打卡」，下一筆變成第一項；等確認的排在整天沒打卡之後，展開才看得到
  await expect(firstRow(page)).toContainText(`${md(twDayOffset(-13))}（`);
  await page.getByTestId('fix-banner-more').click();
  await expect(page.locator('[data-testid="fix-banner"] [data-kind="pending"]')).toContainText(
    '等主管確認'
  );
  const m = await mine(emp);
  expect(m.requests).toHaveLength(1);
  expect(m.requests[0].date).toBe(oldest);
  expect(m.requests[0].status).toBe('PENDING');
  expect(m.absent).not.toContain(oldest);
});

test('補登昨天：按補登後「昨天」是選取狀態', async ({ page }) => {
  const { emp } = await seedAbsentWorld();
  fillAllButYesterday(emp);
  await uiLogin(page, emp);

  const row = firstRow(page);
  await expect(row).toContainText(`${md(twDayOffset(-1))}（`);
  await row.getByTestId('absent-fix').click();
  await expect(page.getByTestId('fix-day-yesterday')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('fix-day-other')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('fix-in-time')).toHaveValue('');
  await expect(page.getByTestId('fix-time')).toHaveValue('');
});

test('回覆：未選與「其他」沒寫字時送出鈕停用；寫字送出後該日消失，重新整理仍不出現，資料庫有原因', async ({
  page,
}) => {
  const { emp } = await seedAbsentWorld();
  const oldest = twDayOffset(-14);
  await uiLogin(page, emp);

  await firstRow(page).getByTestId('absent-not-missed').click();
  const sheet = page.getByTestId('absent-reply-sheet');
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText(`${md(oldest)}（`);
  await expect(sheet).toContainText('不是漏打');
  await expect(sheet).toContainText('主管會看到你的回覆，送出後不再提醒這一天。這不會建立假單。');
  await expect(page.getByTestId('absent-reply-LEAVE')).toHaveText('那天請假');
  await expect(page.getByTestId('absent-reply-OFF')).toHaveText('那天沒有班');
  await expect(page.getByTestId('absent-reply-OTHER')).toHaveText('其他');
  await expect(page.getByTestId('absent-reply-submit')).toBeDisabled();

  await page.getByTestId('absent-reply-OTHER').click();
  await expect(page.getByTestId('absent-reply-submit')).toBeDisabled();
  await page.getByTestId('absent-reply-note').fill('   ');
  await expect(page.getByTestId('absent-reply-submit')).toBeDisabled();
  await page.getByTestId('absent-reply-note').fill('去外縣市支援');
  await expect(page.getByTestId('absent-reply-submit')).toBeEnabled();
  await page.getByTestId('absent-reply-submit').click();

  await expect(sheet).toHaveCount(0);
  await expect(page.getByText('已告訴主管')).toBeVisible();
  await expect(firstRow(page)).not.toContainText(`${md(oldest)}（`);
  await page.reload();
  await expect(page.getByTestId('fix-banner')).toBeVisible();
  await expect(firstRow(page)).not.toContainText(`${md(oldest)}（`);
  expect((await mine(emp)).absent).not.toContain(oldest);

  const rows = repliesOf(emp);
  expect(rows).toHaveLength(1);
  expect(rows[0].date).toBe(oldest);
  expect(rows[0].reply).toBe('OTHER');
  expect(rows[0].note).toBe('去外縣市支援');
  // 不建立申請、不建立打卡紀錄
  expect(fixRowsOf(emp)).toHaveLength(0);
});

test('舊畫面回覆：面板開著時那天已有紀錄，送出後面板顯示「這一天已經不需要回覆，請重新整理」', async ({
  page,
  guard,
}) => {
  guard.expectError(/status of 409|absent-reply/);
  const { emp } = await seedAbsentWorld();
  const oldest = twDayOffset(-14);
  await uiLogin(page, emp);

  await firstRow(page).getByTestId('absent-not-missed').click();
  await expect(page.getByTestId('absent-reply-sheet')).toBeVisible();
  insertPunch(emp, { twDate: oldest, twTime: '09:00', out: 540 });
  await page.getByTestId('absent-reply-LEAVE').click();
  await page.getByTestId('absent-reply-submit').click();

  await expect(page.getByTestId('absent-reply-error')).toHaveText(
    '這一天已經不需要回覆，請重新整理'
  );
  // 面板留著（內容保留），沒有寫入回覆
  await expect(page.getByTestId('absent-reply-sheet')).toBeVisible();
  await expect(page.getByTestId('absent-reply-LEAVE')).toHaveAttribute('aria-checked', 'true');
  expect(repliesOf(emp)).toHaveLength(0);
});

test('舊畫面補登：橫幅還在時那天已有紀錄，填重疊時間送出，面板顯示重疊說明，資料庫沒有新申請', async ({
  page,
  guard,
}) => {
  guard.expectError(/status of (400|409)|fixes/);
  const { emp } = await seedAbsentWorld();
  const oldest = twDayOffset(-14);
  await uiLogin(page, emp);

  await expect(firstRow(page)).toContainText(`${md(oldest)}（`);
  insertPunch(emp, { twDate: oldest, twTime: '09:00', out: 540 });
  await firstRow(page).getByTestId('absent-fix').click();
  await page.getByTestId('fix-in-time').fill('10:00');
  await page.getByTestId('fix-time').fill('12:00');
  await page.getByTestId('fix-reason-forgot').click();
  await page.getByTestId('fix-submit').click();

  await expect(page.getByTestId('fix-error')).toContainText('重疊');
  await expect(page.getByTestId('fix-sheet')).toBeVisible();
  expect(fixRowsOf(emp)).toHaveLength(0);
});

test('多筆與手機：375px 只展開一筆並有「還有 N 筆」，沒有橫向捲軸，按鈕至少 44px，上班打卡可點且不彈補登面板', async ({
  newCtx,
}) => {
  const { emp } = await seedAbsentWorld();
  const { page } = await newCtx({ viewport: { width: 375, height: 812 } });
  await uiLogin(page, emp);

  const rows = page.locator('[data-testid="fix-banner"] [data-kind="absent"]');
  await expect(rows).toHaveCount(1);
  await expect(page.getByTestId('fix-banner-more')).toHaveText('還有 13 筆');
  for (const id of ['absent-fix', 'absent-not-missed']) {
    const box = (await rows.first().getByTestId(id).boundingBox())!;
    expect(box.height, id).toBeGreaterThanOrEqual(43.5);
    expect(box.x + box.width, id).toBeLessThanOrEqual(375);
  }
  await noHorizontalScroll(page);

  await page.getByTestId('fix-banner-more').click();
  await expect(rows).toHaveCount(14);
  await expect(page.getByTestId('fix-banner-more')).toHaveText('收起');
  await noHorizontalScroll(page);
  await page.getByTestId('fix-banner-more').click();
  await expect(rows).toHaveCount(1);

  await page.getByTestId('att-clock-in-btn').click();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  await expect(page.getByTestId('fix-sheet')).toHaveCount(0);
  await expect(page.getByTestId('absent-reply-sheet')).toHaveCount(0);
});

/** 主管端：今日出勤總覽的「整天沒打卡」清單（用自己部門的主管帳號斷言，不用老闆） */
test('主管端：看到等員工回覆的筆數；員工回覆後重新整理，標題與列文字改變；別部門主管看不到', async ({
  page,
  newCtx,
}) => {
  const { sup, emp } = await seedAbsentWorld();
  await uiLogin(page, sup);
  await openDataCenter(page);

  const banner = page.getByTestId('att-absent-banner');
  await expect(banner).toBeVisible();
  await expect(page.getByTestId('att-absent-title')).toHaveText(
    '14 筆整天沒打卡，等員工處理（近 14 天）'
  );
  // 預設收合：沒有列
  await expect(page.getByTestId('att-absent-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(banner.locator('li')).toHaveCount(0);

  // 展開：先列 5 筆，日期新的在前
  await page.getByTestId('att-absent-toggle').click();
  await expect(banner.locator('li')).toHaveCount(5);
  const newest = twDayOffset(-1);
  await expect(banner.locator('li').first()).toHaveAttribute(
    'data-testid',
    `att-absent-${emp.id}-${newest}`
  );
  await expect(page.getByTestId(`att-absent-${emp.id}-${newest}`)).toContainText(
    /員工.*等員工回覆（已 1 天）/
  );
  await page.getByTestId('att-absent-more').click();
  await expect(banner.locator('li')).toHaveCount(14);
  await expect(page.getByTestId('att-absent-more')).toHaveText('收合');

  // 員工回覆：一筆「請假」、一筆「其他」
  const d3 = twDayOffset(-3);
  const d4 = twDayOffset(-4);
  const r1 = await call('POST', '/attendance/fixes/absent-reply', emp.token, {
    date: d3,
    reply: 'LEAVE',
  });
  expect(r1.status).toBe(200);
  const r2 = await call('POST', '/attendance/fixes/absent-reply', emp.token, {
    date: d4,
    reply: 'OTHER',
    note: '去外縣市支援',
  });
  expect(r2.status).toBe(200);

  await page.reload();
  await openDataCenter(page);
  await expect(page.getByTestId('att-absent-title')).toHaveText(
    '12 筆整天沒打卡，等員工處理；2 筆員工回報非漏打（近 14 天）'
  );
  await page.getByTestId('att-absent-toggle').click();
  await page.getByTestId('att-absent-more').click();
  await expect(page.getByTestId(`att-absent-${emp.id}-${d3}`)).toContainText('員工回報：那天請假');
  await expect(page.getByTestId(`att-absent-${emp.id}-${d4}`)).toContainText(
    '員工回報：其他（去外縣市支援）'
  );

  // 別的部門主管：看不到這個員工的清單
  const dept2 = await createDept();
  const sup2 = await createUser({ role: 'SUPERVISOR', department: dept2.id, label: '他部主管' });
  const { page: page2 } = await newCtx();
  await uiLogin(page2, sup2);
  await openDataCenter(page2);
  await expect(page2.getByTestId('att-board')).toBeVisible();
  await expect(page2.getByTestId('att-absent-banner')).toHaveCount(0);
});

test('主管端 375px：沒有橫向捲軸、展開鈕至少 44px、長原因換行不截斷', async ({ newCtx }) => {
  const { sup, emp } = await seedAbsentWorld();
  const longNote =
    '這是一段很長的原因說明，包含去外縣市支援客戶的活動並且當天沒有排班所以沒有打卡紀錄請主管知悉';
  const dOther = twDayOffset(-1);
  const rr = await call('POST', '/attendance/fixes/absent-reply', emp.token, {
    date: dOther,
    reply: 'OTHER',
    note: longNote,
  });
  expect(rr.status).toBe(200);

  const { page } = await newCtx({ viewport: { width: 375, height: 812 } });
  await uiLogin(page, sup);
  await openDataCenter(page, true);
  const toggle = page.getByTestId('att-absent-toggle');
  await expect(toggle).toBeVisible();
  const box = (await toggle.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(43.5);
  expect(box.width).toBeGreaterThanOrEqual(43.5);
  await noHorizontalScroll(page);

  await toggle.click();
  const row = page.getByTestId(`att-absent-${emp.id}-${dOther}`);
  await expect(row).toContainText(`員工回報：其他（${longNote}）`);
  const rb = (await row.boundingBox())!;
  expect(rb.x + rb.width).toBeLessThanOrEqual(375);
  await noHorizontalScroll(page);
  // 全文都在畫面內：文字節點沒被截斷（scrollWidth 不大於 clientWidth）
  const clipped = await row.evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(clipped).toBe(false);
  await page.getByTestId('att-absent-more').click();
  await noHorizontalScroll(page);
  const more = (await page.getByTestId('att-absent-more').boundingBox())!;
  expect(more.height).toBeGreaterThanOrEqual(43.5);
});

test('伺服器回 503 並帶自己的訊息：面板顯示伺服器那句，不是「網路不穩」，且仍重抓補登資料', async ({
  page,
  guard,
}) => {
  guard.expectError(/status of 503|absent-reply|fixes/);
  const { emp } = await seedAbsentWorld();
  await uiLogin(page, emp);

  await page.route('**/api/attendance/fixes/absent-reply', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ error: '暫時無法回覆，請稍後再試' }),
    })
  );
  await firstRow(page).getByTestId('absent-not-missed').click();
  await expect(page.getByTestId('absent-reply-sheet')).toBeVisible();
  await page.getByTestId('absent-reply-LEAVE').click();
  const refetch = page.waitForRequest((r) => r.url().includes('/attendance/fixes/mine'));
  await page.getByTestId('absent-reply-submit').click();

  await expect(page.getByTestId('absent-reply-error')).toHaveText('暫時無法回覆，請稍後再試');
  await refetch;
  await expect(page.getByTestId('absent-reply-sheet')).toBeVisible();
  expect(repliesOf(emp)).toHaveLength(0);
});

test('回覆時沒收到回應（連線中斷）：面板仍顯示「網路不穩」', async ({ page, guard }) => {
  guard.expectError(/ERR_FAILED|Failed to fetch|absent-reply|fixes/);
  const { emp } = await seedAbsentWorld();
  await uiLogin(page, emp);

  await page.route('**/api/attendance/fixes/absent-reply', (route) => route.abort('failed'));
  await firstRow(page).getByTestId('absent-not-missed').click();
  await page.getByTestId('absent-reply-LEAVE').click();
  await page.getByTestId('absent-reply-submit').click();
  await expect(page.getByTestId('absent-reply-error')).toContainText('網路不穩');
});
