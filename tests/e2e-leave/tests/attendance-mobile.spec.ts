import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  submitLogin,
  openDataCenter,
  insertAttendance,
  setShiftRuleApi,
  attendanceOf,
  clockInApi,
  noHorizontalScroll,
  twDayOffset,
  twIso,
  openFixBanner,
} from './helpers';

/** 手機寬度 390px：今日總覽、補登面板、明細、員工打卡都能操作，頁面沒有水平捲動。 */
const MOBILE = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
} as const;

test('M1. 手機：主管看今日總覽、點補登下班面板填完送出，全程無水平捲動、按鈕夠大', async ({
  newCtx,
}) => {
  const dept = await createDept();
  await setShiftRuleApi(dept.id, '00:00', 0);
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const emp2 = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工二' });
  expect((await clockInApi(emp2)).status).toBe(200);
  const date = twDayOffset(-2);
  const recId = insertAttendance({
    user_id: emp.id,
    date,
    clock_in: twIso(date, '09:00'),
    clock_out: twIso(date, '09:00'),
    clockout_missing: 1,
  });

  const { page } = await newCtx(MOBILE);
  await page.goto('/');
  await submitLogin(page, sup.username, sup.password, true);
  await openDataCenter(page, true);

  await expect(page.getByTestId('att-board')).toBeVisible();
  await expect(page.getByTestId('att-count-overdue')).toBeInViewport();
  await noHorizontalScroll(page);

  // 名單與橫幅按鈕在畫面內、高度至少 44（橫幅預設收成一行，先展開）
  await openFixBanner(page);
  const fixBtn = page.getByTestId(`att-resolve-btn-${recId}`);
  await expect(fixBtn).toBeVisible();
  const box = await fixBtn.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(43.5);
  await expect(page.getByTestId(`att-state-${emp2.id}`)).toHaveText('上班中');
  await expect(page.getByTestId(`att-late-${emp2.id}`)).toBeVisible();

  // 補登下班
  await fixBtn.tap();
  const sheet = page.getByTestId('att-resolve-sheet');
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId('att-resolve-out-time')).toBeInViewport();
  await expect(page.getByTestId('att-resolve-submit')).toBeInViewport();
  await noHorizontalScroll(page);
  await page.getByTestId('att-resolve-out-time').fill('18:00');
  await page.getByTestId('att-resolve-reason').fill('手機補登');
  await page.getByTestId('att-resolve-submit').tap();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('att-fix-banner')).toHaveCount(0);
  expect(attendanceOf(emp)[0]).toMatchObject({ clockout_missing: 0, duration_minutes: 540 });
  await noHorizontalScroll(page);

  // 紀錄明細
  await page.getByTestId('att-subtab-detail').tap();
  const key = `${emp.id}-${date}`;
  await expect(page.getByTestId(`att-day-row-${key}`)).toBeVisible();
  await page.getByTestId(`att-day-toggle-${key}`).scrollIntoViewIfNeeded();
  await expect(page.getByTestId(`att-day-toggle-${key}`)).toBeInViewport();
  await noHorizontalScroll(page);
  await page.getByTestId(`att-day-toggle-${key}`).tap();
  await expect(page.getByTestId(`att-day-shifts-${key}`)).toBeVisible();
  await noHorizontalScroll(page);
});

test('M2. 手機：上班時間設定面板可操作、無水平捲動', async ({ newCtx }) => {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const { page } = await newCtx(MOBILE);
  await page.goto('/');
  await submitLogin(page, mgr.username, mgr.password, true);
  await openDataCenter(page, true);
  await page.getByTestId('att-shift-btn').tap();
  await expect(page.getByTestId('att-shift-sheet')).toBeVisible();
  await expect(page.getByTestId(`att-shift-start-${dept.id}`)).toBeVisible();
  await expect(page.getByTestId('att-shift-save')).toBeInViewport();
  await noHorizontalScroll(page);
  await page.getByTestId(`att-shift-start-${dept.id}`).fill('09:00');
  await page.getByTestId(`att-shift-grace-${dept.id}`).fill('5');
  await page.getByTestId('att-shift-save').tap();
  await expect(page.getByTestId('att-shift-sheet')).toHaveCount(0);
});

test('M3. 手機：員工打卡小工具按鈕夠大、上一班忘了打下班連結可點、無水平捲動', async ({
  newCtx,
}) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const { page } = await newCtx(MOBILE);
  await page.goto('/');
  await submitLogin(page, emp.username, emp.password, true);

  const inBtn = page.getByTestId('att-clock-in-btn');
  await expect(inBtn).toBeInViewport();
  expect((await inBtn.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  await noHorizontalScroll(page);
  await inBtn.tap();
  await expect(page.getByTestId('att-widget')).toHaveAttribute('data-state', 'working');

  const link = page.getByTestId('att-forgot-prev-link');
  expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  await link.tap();
  await expect(page.getByTestId('confirm-dialog')).toBeVisible();
  await page.getByRole('button', { name: '取消' }).tap();
  await noHorizontalScroll(page);
  expect(attendanceOf(emp)).toHaveLength(1);
});
