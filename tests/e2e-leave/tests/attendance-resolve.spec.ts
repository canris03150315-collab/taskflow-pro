import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  uiLogin,
  call,
  openDataCenter,
  insertAttendance,
  attendanceOf,
  twDayOffset,
  twIso,
  openFixBanner,
} from './helpers';

/** 待補登橫幅 → 補登下班面板（計畫 4.4、4.9），以及主管權限邊界。 */

const seedPending = (userId: string, date: string, hm = '09:00') =>
  insertAttendance({
    user_id: userId,
    date,
    clock_in: twIso(date, hm),
    clock_out: twIso(date, hm), // 待補登的佔位值：複製上班時間
    clockout_missing: 1,
  });

test('R1. 待補登橫幅 → 補登下班：下班欄空白、缺欄位與下班早於上班在面板內報錯、成功後橫幅消失且明細顯示補登', async ({
  page,
  guard,
}) => {
  guard.expectError(/status of 400/); // 下班早於上班：預期的 400
  guard.expectError(/Request failed: POST \/attendance\/.*\/resolve/);
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const date = twDayOffset(-2);
  const recId = seedPending(emp.id, date, '09:00');

  await uiLogin(page, sup);
  await openDataCenter(page);

  const banner = page.getByTestId('att-fix-banner');
  await expect(banner).toBeVisible();
  await expect(page.getByTestId('att-fix-banner-title')).toContainText('有 1 筆忘記簽退待補登');
  await openFixBanner(page);
  await expect(page.getByTestId(`att-fix-${recId}`)).toContainText(emp.name);
  await expect(page.getByTestId('att-count-missing-value')).toHaveText('1');

  await page.getByTestId(`att-resolve-btn-${recId}`).click();
  const sheet = page.getByTestId('att-resolve-sheet');
  await expect(sheet).toBeVisible();
  // 員工、日期、上班時間唯讀；下班欄初始空白、不預填
  await expect(page.getByTestId('att-resolve-user')).toHaveText(emp.name);
  await expect(page.getByTestId('att-resolve-in')).toHaveText('09:00');
  await expect(page.getByTestId('att-resolve-out-time')).toHaveValue('');
  await expect(page.getByTestId('att-resolve-preview')).toHaveAttribute('data-kind', 'empty');

  // 什麼都不填：兩個欄位各自報錯，沒有送出
  await page.getByTestId('att-resolve-submit').click();
  await expect(page.getByTestId('att-resolve-out-error')).toHaveText('請填寫下班時間');
  await expect(page.getByTestId('att-resolve-reason-error')).toHaveText('請填寫補登原因');
  expect(attendanceOf(emp)[0].clockout_missing).toBe(1);

  // 缺原因
  await page.getByTestId('att-resolve-out-time').fill('18:00');
  await expect(page.getByTestId('att-resolve-preview')).toHaveText('本班 9 小時');
  await page.getByTestId('att-resolve-submit').click();
  await expect(page.getByTestId('att-resolve-reason-error')).toBeVisible();
  await expect(page.getByTestId('att-resolve-out-error')).toHaveCount(0);

  // 下班早於上班：面板內報錯（後端驗證），面板不關
  await page.getByTestId('att-resolve-out-time').fill('08:00');
  await expect(page.getByTestId('att-resolve-preview')).toHaveAttribute('data-kind', 'invalid');
  await page.getByTestId('att-resolve-reason').fill('忘記簽退，已與本人確認');
  await page.getByTestId('att-resolve-submit').click();
  await expect(page.getByTestId('att-resolve-error')).toContainText('下班要晚於上班');
  await expect(sheet).toBeVisible();
  expect(attendanceOf(emp)[0].clockout_missing).toBe(1);

  // 正確的時間：成功、面板關閉、橫幅消失
  await page.getByTestId('att-resolve-out-time').fill('18:00');
  await page.getByTestId('att-resolve-submit').click();
  await expect(sheet).toHaveCount(0);
  await expect(banner).toHaveCount(0);
  await expect(page.getByTestId('att-count-missing-value')).toHaveText('0');

  const rec = attendanceOf(emp)[0];
  expect(rec).toMatchObject({
    clock_in: twIso(date, '09:00'),
    clock_out: twIso(date, '18:00'),
    duration_minutes: 540,
    clockout_missing: 0,
    is_manual: 1,
    manual_reason: '忘記簽退，已與本人確認',
  });

  // 明細：那一天已下班、有「補登」籤、工時 9h 0m
  await page.getByTestId('att-subtab-detail').click();
  const key = `${emp.id}-${date}`;
  await expect(page.getByTestId(`att-day-row-${key}`)).toHaveAttribute('data-pending', '0');
  await expect(page.getByTestId(`att-day-state-${key}`)).toHaveText('已下班');
  await expect(page.getByTestId(`att-day-manual-${key}`)).toContainText('補登');
  await expect(page.getByTestId(`att-day-minutes-${key}`)).toHaveText('9h 0m');
});

test('R2. 跨日的班：勾「下班在隔天」才算得出時數', async ({ page }) => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '夜班員工' });
  const date = twDayOffset(-3);
  const recId = seedPending(emp.id, date, '20:00');

  await uiLogin(page, sup);
  await openDataCenter(page);
  await openFixBanner(page);
  await page.getByTestId(`att-resolve-btn-${recId}`).click();
  await page.getByTestId('att-resolve-out-time').fill('02:00');
  await expect(page.getByTestId('att-resolve-preview')).toContainText('下班要晚於上班');
  await page.getByTestId('att-resolve-next-day').check();
  await expect(page.getByTestId('att-resolve-preview')).toHaveText('本班 6 小時');
  await page.getByTestId('att-resolve-reason').fill('夜班忘記簽退');
  await page.getByTestId('att-resolve-submit').click();
  await expect(page.getByTestId('att-resolve-sheet')).toHaveCount(0);
  expect(attendanceOf(emp)[0]).toMatchObject({ duration_minutes: 360, clockout_missing: 0 });
});

test('R3. 主管不能補登別部門、不能處理自己或其他主管的紀錄', async ({ page, guard }) => {
  guard.expectError(/status of 403/); // 同事主管的補登與刪除：預期的 403
  const dept = await createDept();
  const other = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const peer = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '同事主管' });
  const outsider = await createUser({
    role: 'EMPLOYEE',
    department: other.id,
    label: '別部門員工',
  });
  const date = twDayOffset(-2);
  const ownId = seedPending(sup.id, date);
  const peerId = seedPending(peer.id, date);
  const outId = seedPending(outsider.id, date);

  // 後端本身就擋（不靠畫面）
  const body = { clockOut: '18:00', reason: 'x' };
  expect((await call('POST', `/attendance/${outId}/resolve`, sup.token, body)).status).toBe(403);
  expect((await call('POST', `/attendance/${ownId}/resolve`, sup.token, body)).status).toBe(403);
  expect((await call('POST', `/attendance/${peerId}/resolve`, sup.token, body)).status).toBe(403);

  await uiLogin(page, sup);
  await openDataCenter(page);

  // 橫幅只有本部門；別部門的看不到
  await openFixBanner(page);
  await expect(page.getByTestId(`att-fix-${outId}`)).toHaveCount(0);
  // 自己的：看得到那筆待補登，但沒有補登入口
  await expect(page.getByTestId(`att-fix-${ownId}`)).toBeVisible();
  await expect(page.getByTestId(`att-resolve-btn-${ownId}`)).toHaveCount(0);

  // 同事主管：看得到那筆待補登，但畫面（後端回的 canManage=false）不給補登入口
  await expect(page.getByTestId(`att-fix-${peerId}`)).toBeVisible();
  await expect(page.getByTestId(`att-resolve-btn-${peerId}`)).toHaveCount(0);
  expect(attendanceOf(peer)[0].clockout_missing).toBe(1);

  // 明細：自己那天沒有補登、刪除；同事那天按刪除被擋，錯誤顯示在明細上方
  await page.getByTestId('att-subtab-detail').click();
  await page.getByTestId(`att-day-toggle-${sup.id}-${date}`).click();
  await expect(page.getByTestId(`att-day-shift-${ownId}`)).toBeVisible();
  await expect(page.getByTestId(`att-delete-btn-${ownId}`)).toHaveCount(0);
  await expect(page.getByTestId(`att-day-shift-resolve-${ownId}`)).toHaveCount(0);
  await expect(
    page.getByTestId(`att-day-row-${sup.id}-${date}`).getByRole('button', { name: '補登下班' })
  ).toHaveCount(0);

  // 同事那天：有紀錄，但沒有刪除／補登鈕；直接打 API 後端仍擋（不靠畫面）
  await page.getByTestId(`att-day-toggle-${peer.id}-${date}`).click();
  await expect(page.getByTestId(`att-day-shift-${peerId}`)).toBeVisible();
  await expect(page.getByTestId(`att-delete-btn-${peerId}`)).toHaveCount(0);
  await expect(page.getByTestId(`att-day-shift-resolve-${peerId}`)).toHaveCount(0);
  expect((await call('DELETE', `/attendance/${peerId}`, sup.token)).status).toBe(403);
  expect(attendanceOf(peer)).toHaveLength(1);
});

test('R4. 整天補登視窗：上下班欄預設空白、必填；該員工當天有待補登時只補下班', async ({ page }) => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const none = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '整天沒打卡' });
  const date = twDayOffset(-2);
  seedPending(emp.id, date, '09:30');

  await uiLogin(page, sup);
  await openDataCenter(page);
  await page.getByTestId('att-manual-open').click();
  const modal = page.getByTestId('att-manual-modal');
  await expect(modal).toBeVisible();
  await expect(page.getByTestId('att-manual-in')).toHaveValue('');
  await expect(page.getByTestId('att-manual-out')).toHaveValue('');
  await expect(page.getByTestId('att-manual-in')).toHaveAttribute('required', '');
  await expect(page.getByTestId('att-manual-out')).toHaveAttribute('required', '');

  // 空表單直接送出：面板內報錯（瀏覽器原生必填檢查會先擋，所以用 JS 觸發 submit）
  await modal.locator('form').evaluate((f: HTMLFormElement) => (f.noValidate = true));
  await page.getByTestId('att-manual-submit').click();
  await expect(page.getByTestId('att-manual-error')).toContainText('請填寫所有必要欄位');

  // 選有待補登的人與那一天：上班時間帶入並停用，下班仍空白
  await page.getByTestId('att-manual-user').selectOption(emp.id);
  await page.getByTestId('att-manual-date').fill(date);
  await expect(page.getByTestId('att-manual-in')).toHaveValue('09:30');
  await expect(page.getByTestId('att-manual-in')).toBeDisabled();
  await expect(page.getByTestId('att-manual-out')).toHaveValue('');

  await page.getByTestId('att-manual-out').fill('17:30');
  await page.getByTestId('att-manual-reason').fill('補登待補登那筆');
  await page.getByTestId('att-manual-submit').click();
  await expect(modal).toHaveCount(0);
  expect(attendanceOf(emp)).toHaveLength(1);
  expect(attendanceOf(emp)[0]).toMatchObject({ clockout_missing: 0, duration_minutes: 480 });

  // 整天沒打卡的人：新增一筆，兩欄都要自己填
  await page.getByTestId('att-manual-open').click();
  await page.getByTestId('att-manual-user').selectOption(none.id);
  await page.getByTestId('att-manual-date').fill(date);
  await expect(page.getByTestId('att-manual-in')).toHaveValue('');
  await expect(page.getByTestId('att-manual-in')).toBeEnabled();
  await page.getByTestId('att-manual-in').fill('10:00');
  await page.getByTestId('att-manual-out').fill('19:00');
  await page.getByTestId('att-manual-reason').fill('整天沒打卡');
  await page.getByTestId('att-manual-submit').click();
  await expect(page.getByTestId('att-manual-modal')).toHaveCount(0);
  await expect.poll(() => attendanceOf(none).length).toBe(1);
  expect(attendanceOf(none)[0]).toMatchObject({ is_manual: 1, duration_minutes: 540 });
});
