import fs from 'fs';
import path from 'path';
import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  submitLogin,
  uiLogin,
  openDataCenter,
  openDcTab,
  insertWorkLogRow,
  insertTaskRow,
  insertFinanceRow,
  insertReviewRow,
  noHorizontalScroll,
  twToday,
  twDayOffset,
  twMonth,
} from './helpers';

/**
 * 部門數據中心 UI：手機 375px 四個分頁、點擊目標、長文字展開、匯出內容、補登按鈕只在出勤分頁、
 * 並順手把桌面／手機各分頁的有資料、載入失敗、空狀態截圖存到 SHOTS。
 */

const SHOTS =
  process.env.DC_SHOTS ||
  'C:/Users/canri/AppData/Local/Temp/claude/080dd12c10567be6/7093e938-e9e1-4df0-82e4-03b125f0d05b/scratchpad/datacenter/shots';
fs.mkdirSync(SHOTS, { recursive: true });
const shot = async (page: any, name: string) => {
  // 桌面版內容在 App 的捲動區裡，fullPage 截不到；把視窗拉高才看得到整個表格
  const vp = page.viewportSize();
  if (vp && vp.width >= 768) await page.setViewportSize({ width: 1280, height: 1500 });
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true });
};

const MOBILE = { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true } as const;
const TABS = ['reports', 'tasks', 'finance', 'performance'] as const;
const RANGE_URL: Record<(typeof TABS)[number], string> = {
  reports: '**/api/work-logs/range*',
  tasks: '**/api/tasks/range*',
  finance: '**/api/finance/range*',
  performance: '**/api/performance/reviews/range*',
};
const LONG =
  '這是一段很長很長的說明文字，用來確認手機卡片與桌面表格都能先收成一行、按展開才看到全文，不會把版面撐出水平捲軸。';

async function seed(deptId: string, bossLike: { id: string }, empId: string) {
  const today = twToday();
  insertWorkLogRow({
    user_id: empId,
    department_id: deptId,
    today: LONG,
    tomorrow: LONG,
    notes: LONG,
    imageCount: 2,
  });
  insertTaskRow({
    created_by: bossLike.id,
    assigned_to_user_id: empId,
    title: '整理客戶名單',
    description: LONG,
    status: '進行中',
    urgency: 'urgent',
    progress: 60,
  });
  insertFinanceRow({
    date: today,
    amount: 800,
    type: 'EXPENSE',
    status: 'CONFIRMED',
    department_id: deptId,
    user_id: bossLike.id,
    category: '交通',
    description: LONG,
  });
  insertReviewRow({
    target_user_id: empId,
    period: twMonth(0),
    reviewer_id: bossLike.id,
    updated_at: new Date().toISOString(),
    comment: LONG,
  });
}

test('U1. 手機 375px：四個分頁都沒有水平捲動、點擊目標至少 44px、長文字可展開與收合；截圖', async ({
  newCtx,
}) => {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  await seed(dept.id, mgr, emp.id);

  const { page } = await newCtx(MOBILE);
  await page.goto('/');
  await submitLogin(page, mgr.username, mgr.password, true);
  await openDataCenter(page, true);
  await noHorizontalScroll(page);

  for (const tab of TABS) {
    await openDcTab(page, tab);
    await page.getByTestId('dc-dept-filter').selectOption(dept.id);
    await expect(page.getByTestId(`dc-panel-${tab}`)).toBeVisible();
    await expect(page.getByTestId('dc-cards')).toBeVisible();
    await expect(page.getByTestId('dc-table')).toHaveCount(0);
    await noHorizontalScroll(page);

    for (const id of ['dc-refresh', 'dc-export', `dc-tab-${tab}`]) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box!.height, `${tab} ${id} 高度`).toBeGreaterThanOrEqual(43.5);
    }
    const first = page.locator('[data-testid^="dc-expand-"]').first();
    await expect(first).toBeVisible();
    expect((await first.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    await expect(first).toHaveText('展開全文');
    await first.tap();
    await expect(first).toHaveText('收合');
    await noHorizontalScroll(page);
    await first.tap();
    await expect(first).toHaveText('展開全文');
    await shot(page, `mobile-${tab}`);
  }
});

test('U2. 桌面：四個分頁用表格；截圖', async ({ page }) => {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  await seed(dept.id, mgr, emp.id);
  await uiLogin(page, mgr);
  await openDataCenter(page);
  for (const tab of TABS) {
    await openDcTab(page, tab);
    await page.getByTestId('dc-dept-filter').selectOption(dept.id);
    await expect(page.getByTestId('dc-table')).toBeVisible();
    await expect(page.getByTestId('dc-cards')).toHaveCount(0);
    await shot(page, `desktop-${tab}`);
  }
});

for (const [label, ctxOpts, prefix] of [
  ['桌面', undefined, 'desktop'],
  ['手機', MOBILE, 'mobile'],
] as const) {
  test(`U3. ${label}：四個分頁的載入失敗與空狀態畫面；截圖`, async ({ newCtx, guard }) => {
    guard.expectError(/status of 500|Request failed|Failed to load resource/);
    const dept = await createDept();
    const emptyDept = await createDept();
    const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    await seed(dept.id, mgr, emp.id);
    const { page } = await newCtx(ctxOpts);
    await page.goto('/');
    await submitLogin(page, mgr.username, mgr.password, !!ctxOpts);
    await openDataCenter(page, !!ctxOpts);

    for (const tab of TABS) {
      await openDcTab(page, tab);
      // 空狀態：選一個沒有任何資料的部門
      await page.getByTestId('dc-dept-filter').selectOption(emptyDept.id);
      await expect(page.getByTestId('dc-empty')).toBeVisible();
      await expect(page.getByTestId('dc-empty-widen')).toBeVisible();
      await noHorizontalScroll(page);
      await page.getByTestId('dc-empty').scrollIntoViewIfNeeded();
      await shot(page, `${prefix}-${tab}-empty`);

      // 載入失敗：換成有資料的部門，但這支查詢被擋成 500
      await page.route(RANGE_URL[tab], (route) =>
        route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: '{"error":"資料庫暫時無法使用"}',
        })
      );
      await page.getByTestId('dc-dept-filter').selectOption(dept.id);
      await expect(page.getByTestId('dc-refresh')).toBeEnabled();
      await page.getByTestId('dc-refresh').click(); // 同條件有快取，按重新整理才會真的再查一次
      await expect(page.getByTestId('dc-load-error')).toBeVisible();
      await expect(page.getByTestId('dc-retry')).toBeVisible();
      await noHorizontalScroll(page);
      await page.getByTestId('dc-load-error').scrollIntoViewIfNeeded();
      await shot(page, `${prefix}-${tab}-error`);
      await page.unroute(RANGE_URL[tab]);
      await page.getByTestId('dc-retry').click();
      await expect(page.getByTestId('dc-load-error')).toHaveCount(0);
    }
  });
}

test('U4. 補登整天紀錄的按鈕只在出勤分頁出現', async ({ page }) => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  await uiLogin(page, sup);
  await openDataCenter(page);
  await expect(page.getByTestId('att-manual-open')).toBeVisible();
  for (const tab of TABS) {
    await openDcTab(page, tab);
    await expect(page.getByTestId('att-manual-open')).toHaveCount(0);
  }
  await page.getByTestId('att-tab').click();
  await expect(page.getByTestId('att-manual-open')).toBeVisible();
});

test('U5. 匯出：欄位標題與畫面一致、中文標籤、有合計列、中文檔名；沒有資料時按鈕停用', async ({
  page,
}) => {
  const dept = await createDept();
  const emptyDept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  await seed(dept.id, mgr, emp.id);

  // 不靠 CDN：把真的 xlsx 腳本換成空檔，再放會記錄呼叫的假物件
  await page.route('**/cdn.sheetjs.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' })
  );
  await page.addInitScript(() => {
    const w = window as any;
    w.__xlsx = { aoa: null, sheet: null, file: null };
    w.XLSX = {
      utils: {
        aoa_to_sheet: (aoa: any[][]) => {
          w.__xlsx.aoa = aoa;
          return {};
        },
        json_to_sheet: () => ({}),
        book_new: () => ({}),
        book_append_sheet: (_wb: any, _ws: any, name: string) => {
          w.__xlsx.sheet = name;
        },
      },
      writeFile: (_wb: any, name: string) => {
        w.__xlsx.file = name;
      },
    };
  });
  await uiLogin(page, mgr);
  await openDataCenter(page);

  const exported = async () => page.evaluate(() => (window as any).__xlsx);

  await openDcTab(page, 'finance');
  await page.getByTestId('dc-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId('dc-table')).toBeVisible();
  const heads = await page.locator('[data-testid="dc-table"] thead th').allInnerTexts();
  await expect(page.getByTestId('dc-export')).toBeEnabled();
  await page.getByTestId('dc-export').click();
  await expect.poll(async () => (await exported()).file).toBeTruthy();
  const x = await exported();
  expect(x.aoa[0].map((s: string) => s.trim())).toEqual(heads.map((s) => s.trim()));
  const flat = JSON.stringify(x.aoa);
  expect(flat).toContain('支出');
  expect(flat).toContain('交通');
  expect(flat).not.toMatch(/EXPENSE|CONFIRMED|undefined|NaN/);
  expect(x.aoa.some((r: any[]) => String(r[0]).includes('合計'))).toBe(true);
  expect(x.file).toMatch(/[\u4e00-\u9fff]/);
  expect(x.file).toMatch(/\.xlsx$/);
  expect(x.sheet).toBeTruthy();

  // 績效分頁也能匯出
  await openDcTab(page, 'performance');
  await page.getByTestId('dc-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId('dc-table')).toBeVisible();
  await page.getByTestId('dc-export').click();
  await expect.poll(async () => (await exported()).aoa?.[0]?.includes('月份')).toBe(true);

  // 沒有資料：按鈕停用
  await openDcTab(page, 'tasks');
  await page.getByTestId('dc-dept-filter').selectOption(emptyDept.id);
  await expect(page.getByTestId('dc-empty')).toBeVisible();
  await expect(page.getByTestId('dc-export')).toBeDisabled();
});

test('U6. 匯出的合計列算「匯出的那些列」：點了「有附圖」卡之後匯出只剩那幾列，合計寫明筆數，摘要數字不變', async ({
  page,
}) => {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const emp2 = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工二' });
  insertWorkLogRow({ user_id: emp.id, department_id: dept.id, imageCount: 1, today: LONG });
  insertWorkLogRow({ user_id: emp2.id, department_id: dept.id, imageCount: 3 });
  insertWorkLogRow({ user_id: emp2.id, department_id: dept.id, date: twDayOffset(-1) });

  await page.route('**/cdn.sheetjs.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/javascript', body: '' })
  );
  await page.addInitScript(() => {
    const w = window as any;
    w.__xlsx = { aoa: null, file: null };
    w.XLSX = {
      utils: {
        aoa_to_sheet: (aoa: any[][]) => {
          w.__xlsx.aoa = aoa;
          return {};
        },
        json_to_sheet: () => ({}),
        book_new: () => ({}),
        book_append_sheet: () => undefined,
      },
      writeFile: (_wb: any, name: string) => {
        w.__xlsx.file = name;
      },
    };
  });
  await uiLogin(page, mgr);
  await openDataCenter(page);
  await openDcTab(page, 'reports');
  await page.getByTestId('dc-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId('dc-sum-count-value')).toHaveText('3 篇');
  await expect(page.getByTestId('dc-sum-writers-value')).toHaveText('2 人');
  await expect(page.getByTestId('dc-sum-withImg-value')).toHaveText('2 篇');
  await expect(page.getByTestId('dc-sum-avg-value')).toHaveText('1.5');

  // 不篩選：匯出 3 列，合計寫 3 筆；長文字完整輸出
  await page.getByTestId('dc-export').click();
  let x = await page.evaluate(() => (window as any).__xlsx);
  expect(x.aoa.length).toBe(1 + 3 + 1); // 表頭＋資料＋合計
  expect(x.aoa[x.aoa.length - 1][0]).toBe('合計（3 筆）');
  expect(JSON.stringify(x.aoa)).toContain(LONG);
  expect(x.aoa[0]).toEqual(['日期', '姓名', '部門', '今日工作', '明日計畫', '備註', '附圖']);

  // 點「有附圖」：畫面只剩 2 列、匯出只有那 2 列；摘要數字維持篩選前
  await page.getByTestId('dc-sum-withImg').click();
  await expect(page.locator('[data-testid^="dc-row-"]')).toHaveCount(2);
  await expect(page.getByTestId('dc-export')).toHaveText('匯出篩選後 2 筆');
  await expect(page.getByTestId('dc-sum-count-value')).toHaveText('3 篇');
  await page.getByTestId('dc-export').click();
  x = await page.evaluate(() => (window as any).__xlsx);
  expect(x.aoa.length).toBe(1 + 2 + 1);
  expect(x.aoa[x.aoa.length - 1][0]).toBe('合計（2 筆）');
  expect(x.aoa[x.aoa.length - 1][1]).toBe('共 2 篇、2 人');
});
