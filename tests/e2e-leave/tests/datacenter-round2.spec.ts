import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  uiLogin,
  openDataCenter,
  openDcTab,
  insertWorkLogRow,
  insertTaskRow,
  insertReviewRow,
  twToday,
  twDayOffset,
  twMonth,
} from './helpers';

/**
 * 修正輪二的 e2e：
 * R1 快取命中的競態（F1）、R2 右緣捲動提示與固定欄（F3）、R3 放寬鈕不縮小（F4）、
 * R4 分頁鍵盤切換與 ARIA（F6）、R5 任務變動不重抓績效與工作日誌（F8）、R6 友善錯誤訊息（F5）。
 */

async function world() {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  return { dept, mgr, emp };
}

test('R1. 快取命中也算最新操作：慢回應晚到不能蓋掉現在的畫面', async ({ page }) => {
  const { dept, mgr, emp } = await world();
  // 今天一筆、10 天前一筆（預設區間 31 天兩筆都在，「今天」只有一筆）
  insertWorkLogRow({ user_id: emp.id, department_id: dept.id, date: twToday() });
  insertWorkLogRow({ user_id: emp.id, department_id: dept.id, date: twDayOffset(-10) });

  const today = twToday();
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  let heldSeen: () => void = () => {};
  const held = new Promise<void>((r) => (heldSeen = r));
  await page.route('**/api/work-logs/range*', async (route) => {
    const from = new URL(route.request().url()).searchParams.get('from');
    if (from === today) {
      heldSeen();
      await gate;
    }
    await route.continue();
  });

  await uiLogin(page, mgr);
  await openDataCenter(page);
  await openDcTab(page, 'reports');
  await page.getByTestId('dc-dept-filter').selectOption(dept.id);
  await expect(page.locator('[data-testid^="dc-row-"]')).toHaveCount(2);

  await page.getByTestId('dc-preset-today').click(); // 這一筆被扣住
  await held;
  await page.getByTestId('dc-preset-last30').click(); // 回到已快取的條件（兩筆）
  await expect(page.locator('[data-testid^="dc-row-"]')).toHaveCount(2);

  release(); // 慢回應此時才到：必須被丟棄
  await page.waitForTimeout(600);
  await expect(page.locator('[data-testid^="dc-row-"]')).toHaveCount(2);
  await expect(page.getByTestId('dc-preset-last30')).toHaveAttribute('aria-pressed', 'true');
});

test('R2. 桌面表格比視窗寬：右緣有陰影與「可左右捲動」，第一個識別欄固定、捲到底提示消失', async ({
  page,
}) => {
  const { dept, mgr, emp } = await world();
  insertReviewRow({
    target_user_id: emp.id,
    period: twMonth(0),
    reviewer_id: mgr.id,
    updated_at: new Date().toISOString(),
    comment: '評語'.repeat(20),
  });
  await page.setViewportSize({ width: 1024, height: 800 });
  await uiLogin(page, mgr);
  await openDataCenter(page);
  await openDcTab(page, 'performance');
  await page.getByTestId('dc-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId('dc-table')).toBeVisible();

  const hint = page.getByTestId('dc-scroll-hint');
  await expect(hint).toBeVisible();
  await expect(hint).toContainText('可左右捲動');
  await expect(page.getByTestId('dc-scroll-shadow')).toBeVisible();

  const nameCell = page.locator('[data-testid="dc-table"] tbody tr').first().locator('td').nth(1);
  await page.getByTestId('dc-scroll').evaluate((el) => (el.scrollLeft = el.scrollWidth));
  await expect(hint).toHaveCount(0);
  // 姓名欄是固定欄（貼在捲動區左緣），月份欄被捲走
  const x1 = (await nameCell.boundingBox())!.x;
  const left = (await page.getByTestId('dc-scroll').boundingBox())!.x;
  expect(Math.abs(x1 - left), '姓名欄固定在左邊').toBeLessThan(2);
});

test('R3. 放寬條件只會放寬：31 天的空結果給「近 90 天」，已 90 天以上就不再給放寬鈕', async ({
  page,
}) => {
  const { dept, mgr } = await world();
  await uiLogin(page, mgr);
  await openDataCenter(page);
  await openDcTab(page, 'tasks');
  await page.getByTestId('dc-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId('dc-empty')).toBeVisible();
  await expect(page.getByTestId('dc-empty-widen')).toHaveText('改看近 90 天');
  await page.getByTestId('dc-empty-widen').click();
  await expect(page.getByTestId('dc-date-from')).toHaveValue(twDayOffset(-89));
  await expect(page.getByTestId('dc-empty')).toBeVisible();
  await expect(page.getByTestId('dc-empty-widen')).toHaveCount(0);
  await expect(page.getByTestId('dc-refresh')).toBeVisible();
});

test('R4. 分頁列：tablist／tab／tabpanel、方向鍵切換、只有目前分頁在 tab 順序裡', async ({
  page,
}) => {
  const { mgr } = await world();
  await uiLogin(page, mgr);
  await openDataCenter(page);

  const tablist = page.getByRole('tablist', { name: '數據分類' });
  await expect(tablist).toBeVisible();
  const att = page.getByTestId('att-tab');
  await expect(att).toHaveAttribute('aria-selected', 'true');
  await expect(att).toHaveAttribute('tabindex', '0');
  await expect(page.getByTestId('dc-tab-reports')).toHaveAttribute('tabindex', '-1');
  await expect(page.locator('#dc-tabpanel')).toHaveAttribute(
    'aria-labelledby',
    'dc-tab-btn-ATTENDANCE'
  );
  expect(await att.getAttribute('aria-controls')).toBe('dc-tabpanel');

  await att.focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('dc-tab-reports')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('dc-tab-reports')).toBeFocused();
  await expect(page.locator('#dc-tabpanel')).toHaveAttribute(
    'aria-labelledby',
    'dc-tab-btn-REPORTS'
  );
  await page.keyboard.press('End');
  await expect(page.getByTestId('dc-tab-performance')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowRight'); // 最後一個再往右：繞回第一個
  await expect(att).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft'); // 第一個往左：繞到最後
  await expect(page.getByTestId('dc-tab-performance')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await expect(att).toBeFocused();
});

test('R5. 任務資料變動只重抓任務分頁：切到績效與工作日誌不會多打 API', async ({ page }) => {
  const { dept, mgr, emp } = await world();
  insertWorkLogRow({ user_id: emp.id, department_id: dept.id });
  insertTaskRow({ created_by: mgr.id, assigned_to_user_id: emp.id, title: '任務甲' });
  insertReviewRow({
    target_user_id: emp.id,
    period: twMonth(0),
    reviewer_id: mgr.id,
    updated_at: new Date().toISOString(),
  });
  const hits = { work: 0, perf: 0, task: 0 };
  page.on('request', (r) => {
    const u = r.url();
    if (u.includes('/api/work-logs/range')) hits.work++;
    else if (u.includes('/api/performance/reviews/range')) hits.perf++;
    else if (u.includes('/api/tasks/range')) hits.task++;
  });
  await uiLogin(page, mgr);
  await openDataCenter(page);
  for (const t of ['reports', 'tasks', 'performance'] as const) {
    await openDcTab(page, t);
    await page.getByTestId('dc-dept-filter').selectOption(dept.id);
    await expect(page.getByTestId('dc-table')).toBeVisible();
  }
  const base = { ...hits };
  // 回頭切換同樣條件：全部走快取，不再打 API
  for (const t of ['reports', 'tasks', 'performance'] as const) {
    await openDcTab(page, t);
    await expect(page.getByTestId('dc-table')).toBeVisible();
  }
  expect(hits).toEqual(base);
});

test('R6. 載入失敗：只顯示中文後端訊息，英文／網路錯誤一律換成通用句', async ({ page, guard }) => {
  guard.expectError(/status of 500|Request failed|Failed to load resource/);
  const { dept, mgr } = await world();
  await uiLogin(page, mgr);
  await openDataCenter(page);
  await openDcTab(page, 'finance');
  await page.getByTestId('dc-dept-filter').selectOption(dept.id);
  await page.route('**/api/finance/range*', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'SQLITE_ERROR: no such column x' }),
    })
  );
  await page.getByTestId('dc-refresh').click();
  const err = page.getByTestId('dc-load-error');
  await expect(err).toBeVisible();
  await expect(err).toContainText('載入失敗，請檢查網路後再試');
  await expect(err).not.toContainText('SQLITE');
});
