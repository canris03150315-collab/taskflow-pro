import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  uiLogin,
  openDataCenter,
  insertAttendance,
  clockInApi,
  attendanceOf,
  deleteUserRowOnly,
  twDayOffset,
  twIso,
  openFixBanner,
} from './helpers';

/** 終審修正輪：I1 匯出混合日、I2 已刪除使用者、N2 連點確認框、N3 補登視窗換日期、N4 主管看不到非員工的補登鈕。 */

const pendingRow = (user_id: string, date: string, hm = '09:00') =>
  insertAttendance({
    user_id,
    date,
    clock_in: twIso(date, hm),
    clock_out: twIso(date, hm),
    clockout_missing: 1,
  });

test('F1. 使用者被刪除、紀錄還在：紀錄明細照常打開，顯示「已刪除的使用者」，可匯出', async ({
  page,
}) => {
  const dept = await createDept();
  const boss = await createUser({ role: 'BOSS', department: dept.id, label: '老闆' });
  const ghost = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '幽靈' });
  const d = twDayOffset(-1);
  insertAttendance({
    user_id: ghost.id,
    date: d,
    clock_in: twIso(d, '09:00'),
    clock_out: twIso(d, '18:00'),
    duration_minutes: 540,
  });
  deleteUserRowOnly(ghost.id);

  await uiLogin(page, boss);
  await openDataCenter(page);
  await page.getByTestId('att-subtab-detail').click();
  await expect(page.getByTestId('att-detail')).toBeVisible();
  // 全公司明細一次只顯示 100 列，測試資料庫累積後這位可能排在第一頁之外，所以先用員工篩選鎖定他
  await page.getByTestId('att-detail-user').selectOption(ghost.id);
  const row = page.getByTestId(`att-day-row-${ghost.id}-${d}`);
  await expect(row).toBeVisible();
  await expect(row).toContainText('已刪除的使用者');
  // 測試資料庫會累積多位已刪除使用者（每位各一個選項），所以只確認至少有一個
  await expect(
    page.getByTestId('att-detail').locator('select option', { hasText: '已刪除的使用者' }).first()
  ).toBeAttached();

  await page.evaluate(() => {
    (window as any).__exported = null;
    (window as any).XLSX = {
      utils: {
        json_to_sheet: (x: unknown) => (((window as any).__exported = x), {}),
        book_new: () => ({}),
        book_append_sheet: () => undefined,
      },
      writeFile: () => undefined,
    };
  });
  await page.getByTestId('att-export').click();
  const exported: any[] = await page.evaluate(() => (window as any).__exported);
  const mine = exported.find((r) => r['日期'] === d && r['姓名'] === '已刪除的使用者');
  expect(mine).toBeTruthy();
});

test('F2. 匯出：同一天一班已下班、一班待補登 → 工時照後端、下班與待補登欄兩件事都寫出', async ({
  page,
}) => {
  const dept = await createDept();
  const boss = await createUser({ role: 'BOSS', department: dept.id, label: '老闆' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const d = twDayOffset(-2);
  insertAttendance({
    user_id: emp.id,
    date: d,
    clock_in: twIso(d, '08:00'),
    clock_out: twIso(d, '16:00'),
    duration_minutes: 480,
  });
  pendingRow(emp.id, d, '19:00');

  await uiLogin(page, boss);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);
  await page.getByTestId('att-subtab-detail').click();
  await expect(page.getByTestId(`att-day-row-${emp.id}-${d}`)).toBeVisible();
  await page.evaluate(() => {
    (window as any).XLSX = {
      utils: {
        json_to_sheet: (x: unknown) => (((window as any).__exported = x), {}),
        book_new: () => ({}),
        book_append_sheet: () => undefined,
      },
      writeFile: () => undefined,
    };
  });
  await page.getByTestId('att-export').click();
  const exported: any[] = await page.evaluate(() => (window as any).__exported);
  const r = exported.find((x) => x['日期'] === d);
  expect(r['工時分鐘']).toBe(480);
  expect(r['下班時間']).toBe('16:00（另有 1 筆待補登）');
  expect(r['待補登']).toContain('是');
});

test('F3. 「上一班忘了打下班？」連點只出現一個確認框；確認後只標記那一筆、不會把新班也標掉', async ({
  page,
}) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  expect((await clockInApi(emp)).status).toBe(200);
  await uiLogin(page, emp);
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');
  const firstId = attendanceOf(emp)[0].id;

  // 同一個瞬間點兩下（不經過 Playwright 的可點擊檢查）
  await page.evaluate(() => {
    const el = document.querySelector('[data-testid="att-forgot-prev-link"]') as HTMLElement;
    el.click();
    el.click();
  });
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(1);
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByText(/已開始新的一班.*請補上一班的下班時間/)).toBeVisible();
  // 補登面板會跳出：先按晚點再補，這裡只驗「只標記那一筆」
  await page.getByTestId('fix-later').click();
  await page.waitForTimeout(600);
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0);

  const rows = attendanceOf(emp);
  expect(rows).toHaveLength(2);
  expect(rows.filter((r) => r.clockout_missing === 1).map((r) => r.id)).toEqual([firstId]);
  expect(rows.filter((r) => r.clock_out === null)).toHaveLength(1);
});

test('F4. 整天補登視窗：換日期或換員工，上下班欄重設為空白', async ({ page }) => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const other = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '另一位' });
  const d1 = twDayOffset(-2);
  const d2 = twDayOffset(-3);
  pendingRow(emp.id, d1, '09:30');

  await uiLogin(page, sup);
  await openDataCenter(page);
  await page.getByTestId('att-manual-open').click();
  await page.getByTestId('att-manual-user').selectOption(emp.id);
  await page.getByTestId('att-manual-date').fill(d1);
  await expect(page.getByTestId('att-manual-in')).toHaveValue('09:30');
  await page.getByTestId('att-manual-out').fill('17:30');

  // 換日期（那天沒有紀錄）：兩欄都清空、上班欄可填
  await page.getByTestId('att-manual-date').fill(d2);
  await expect(page.getByTestId('att-manual-in')).toHaveValue('');
  await expect(page.getByTestId('att-manual-in')).toBeEnabled();
  await expect(page.getByTestId('att-manual-out')).toHaveValue('');

  // 填了上班與下班，再換員工：同樣清空
  await page.getByTestId('att-manual-in').fill('10:00');
  await page.getByTestId('att-manual-out').fill('19:00');
  await page.getByTestId('att-manual-user').selectOption(other.id);
  await expect(page.getByTestId('att-manual-in')).toHaveValue('');
  await expect(page.getByTestId('att-manual-out')).toHaveValue('');
});

test('F5. 主管看不到同部門其他主管（非一般員工）紀錄的補登／刪除鈕，一般員工的還在', async ({
  page,
}) => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const sup2 = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '同事主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const d = twDayOffset(-2);
  const pSup2 = pendingRow(sup2.id, d);
  const pEmp = pendingRow(emp.id, d);

  await uiLogin(page, sup);
  await openDataCenter(page);
  await openFixBanner(page);
  await expect(page.getByTestId(`att-resolve-btn-${pEmp}`)).toBeVisible();
  await expect(page.getByTestId(`att-resolve-btn-${pSup2}`)).toHaveCount(0);

  await page.getByTestId('att-subtab-detail').click();
  await expect(page.getByTestId(`att-day-row-${emp.id}-${d}`)).toBeVisible();
  await expect(page.getByTestId(`att-day-row-${sup2.id}-${d}`)).toBeVisible();
  await page.getByTestId(`att-day-toggle-${sup2.id}-${d}`).click();
  await page.getByTestId(`att-day-toggle-${emp.id}-${d}`).click();
  await expect(page.getByTestId(`att-resolve-btn-${pEmp}`).first()).toBeVisible();
  await expect(page.getByTestId(`att-resolve-btn-${pSup2}`)).toHaveCount(0);
});
