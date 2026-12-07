import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  uiLogin,
  openDataCenter,
  insertAttendance,
  setShiftRuleApi,
  twDayOffset,
  twIso,
} from './helpers';

/** 紀錄明細（計畫 4.5）：一人一天一列、同日兩班可展開、只看有問題的、匯出。 */

test('D1. 一人一天一列、同日兩班展開、統計卡、只看有問題的、匯出含待補登與遲到欄', async ({
  page,
}) => {
  const dept = await createDept();
  await setShiftRuleApi(dept.id, '09:00', 0);
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });

  const d1 = twDayOffset(-1); // 同日兩班，準時
  const d2 = twDayOffset(-2); // 09:30 上班，遲到 30 分
  const d3 = twDayOffset(-3); // 待補登
  const s1 = insertAttendance({
    user_id: emp.id,
    date: d1,
    clock_in: twIso(d1, '08:00'),
    clock_out: twIso(d1, '12:00'),
    duration_minutes: 240,
  });
  const s2 = insertAttendance({
    user_id: emp.id,
    date: d1,
    clock_in: twIso(d1, '13:00'),
    clock_out: twIso(d1, '18:00'),
    duration_minutes: 300,
  });
  insertAttendance({
    user_id: emp.id,
    date: d2,
    clock_in: twIso(d2, '09:30'),
    clock_out: twIso(d2, '18:00'),
    duration_minutes: 510,
  });
  const pend = insertAttendance({
    user_id: emp.id,
    date: d3,
    clock_in: twIso(d3, '09:00'),
    clock_out: twIso(d3, '09:00'),
    clockout_missing: 1,
  });

  await uiLogin(page, sup);
  await openDataCenter(page);
  await page.getByTestId('att-subtab-detail').click();
  await expect(page.getByTestId('att-detail')).toBeVisible();

  // 一人一天一列：同日兩班只有一列
  const row1 = page.getByTestId(`att-day-row-${emp.id}-${d1}`);
  await expect(row1).toHaveCount(1);
  await expect(page.locator(`[data-testid^="att-day-row-${emp.id}-"]`)).toHaveCount(3);
  await expect(page.getByTestId(`att-day-in-${emp.id}-${d1}`)).toHaveText('08:00');
  await expect(page.getByTestId(`att-day-out-${emp.id}-${d1}`)).toHaveText('18:00');
  await expect(page.getByTestId(`att-day-minutes-${emp.id}-${d1}`)).toHaveText('9h 0m');
  await expect(page.getByTestId(`att-day-state-${emp.id}-${d1}`)).toHaveText('已下班');
  await expect(page.getByTestId(`att-day-late-${emp.id}-${d1}`)).toHaveCount(0);

  // 展開看兩班
  await page.getByTestId(`att-day-toggle-${emp.id}-${d1}`).click();
  const shifts = page.getByTestId(`att-day-shifts-${emp.id}-${d1}`).locator('> li');
  await expect(shifts).toHaveCount(2);
  await expect(page.getByTestId(`att-day-shift-${s1}`)).toContainText('08:00');
  await expect(page.getByTestId(`att-day-shift-${s2}`)).toContainText('18:00');
  await page.getByTestId(`att-day-toggle-${emp.id}-${d1}`).click();
  await expect(shifts).toHaveCount(0);

  // 遲到、待補登
  await expect(page.getByTestId(`att-day-late-${emp.id}-${d2}`)).toHaveText('遲到 30 分');
  await expect(page.getByTestId(`att-day-state-${emp.id}-${d3}`)).toHaveText('待補登');
  await expect(page.getByTestId(`att-day-out-${emp.id}-${d3}`)).toHaveText('待補登');
  await expect(page.getByTestId(`att-resolve-btn-${pend}`)).toBeVisible();

  // 統計卡：出勤 2 天（待補登那天不算）、待補登 1 筆、遲到 1 次、總工時 9h＋8h30＝17h 30m
  await expect(page.getByTestId('att-sum-days-value')).toHaveText('2 天');
  await expect(page.getByTestId('att-sum-total-value')).toHaveText('17h 30m');
  await expect(page.getByTestId('att-sum-pending-value')).toHaveText('1 筆');
  await expect(page.getByTestId('att-sum-late-value')).toHaveText('1 次');
  await expect(page.getByTestId('att-sum-manual-value')).toHaveText('0 筆');

  // 只看有問題的：準時那天消失
  await page.getByTestId('att-filter-problem').check();
  await expect(row1).toHaveCount(0);
  await expect(page.getByTestId(`att-day-row-${emp.id}-${d2}`)).toBeVisible();
  await expect(page.getByTestId(`att-day-row-${emp.id}-${d3}`)).toBeVisible();

  // 匯出：攔下 XLSX 呼叫，檢查內容（目前篩選下的 2 列）
  await page.evaluate(() => {
    (window as any).__exported = null;
    (window as any).XLSX = {
      utils: {
        json_to_sheet: (d: unknown) => {
          (window as any).__exported = d;
          return {};
        },
        book_new: () => ({}),
        book_append_sheet: () => undefined,
      },
      writeFile: () => undefined,
    };
  });
  await page.getByTestId('att-export').click();
  const exported: any[] = await page.evaluate(() => (window as any).__exported);
  expect(exported).toHaveLength(2);
  const late = exported.find((r) => r['日期'] === d2);
  const pending = exported.find((r) => r['日期'] === d3);
  expect(late).toMatchObject({
    姓名: emp.name,
    上班時間: '09:30',
    下班時間: '18:00',
    遲到: '是',
    遲到分鐘: 30,
    待補登: '否',
    狀態: '已下班',
  });
  expect(pending).toMatchObject({
    下班時間: '待補登',
    工時分鐘: 0,
    待補登: '是',
    遲到: '否',
    狀態: '待補登',
  });

  // 取消篩選後匯出全部 3 列
  await page.getByTestId('att-filter-problem').uncheck();
  await page.getByTestId('att-export').click();
  expect(await page.evaluate(() => (window as any).__exported.length)).toBe(3);
});

test('D2. 空狀態與日期範圍錯誤：沒有紀錄、篩選後沒有、超過 93 天都有說明', async ({ page }) => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const d = twDayOffset(-1);
  insertAttendance({
    user_id: emp.id,
    date: d,
    clock_in: twIso(d, '09:00'),
    clock_out: twIso(d, '18:00'),
    duration_minutes: 540,
  });

  await uiLogin(page, sup);
  await openDataCenter(page);
  await page.getByTestId('att-subtab-detail').click();
  await expect(page.getByTestId(`att-day-row-${emp.id}-${d}`)).toBeVisible();

  // 篩選後沒有
  await page.getByTestId('att-filter-problem').check();
  await expect(page.getByTestId('att-detail-filter-empty')).toBeVisible();
  await page.getByTestId('att-filter-problem').uncheck();

  // 日期範圍超過 93 天：不發請求、顯示原因
  await page.getByTestId('att-date-from').fill(twDayOffset(-200));
  await expect(page.getByTestId('att-detail-range-error')).toContainText('最長 93 天');

  // 只選一個沒有紀錄的區間
  await page.getByTestId('att-date-from').fill(twDayOffset(-80));
  await page.getByTestId('att-date-to').fill(twDayOffset(-70));
  await expect(page.getByTestId('att-detail-empty')).toBeVisible();
});

test('D3. 老闆編輯待補登紀錄：下班欄空白；填佔位值不會被存成下班', async ({ page }) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const d = twDayOffset(-2);
  const pend = insertAttendance({
    user_id: emp.id,
    date: d,
    clock_in: twIso(d, '09:00'),
    clock_out: twIso(d, '09:00'),
    clockout_missing: 1,
  });
  // 老闆：用 seed 的老闆帳號不方便，建一個 BOSS 使用者
  const boss = await createUser({ role: 'BOSS', department: dept.id, label: '老闆' });

  await uiLogin(page, boss);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);
  await page.getByTestId('att-subtab-detail').click();
  await page.getByTestId(`att-day-toggle-${emp.id}-${d}`).click();
  await page.getByTestId(`att-edit-btn-${pend}`).click();

  await expect(page.getByTestId('att-edit-sheet')).toBeVisible();
  await expect(page.getByTestId('att-edit-pending-hint')).toBeVisible();
  await expect(page.getByTestId('att-edit-in')).toHaveValue('09:00');
  await expect(page.getByTestId('att-edit-out')).toHaveValue('');
  await expect(page.getByTestId('att-edit-date')).toContainText(d.slice(5, 7));

  // 沒改任何東西
  await page.getByTestId('att-edit-submit').click();
  await expect(page.getByTestId('att-edit-error')).toContainText('沒有任何變更');

  // 下班填成跟上班同一分鐘（佔位值）→ 後端忽略，面板提示改用補登下班
  await page.getByTestId('att-edit-out').fill('09:00');
  await page.getByTestId('att-edit-submit').click();
  await expect(page.getByTestId('att-edit-ignored')).toContainText('下班時間沒有被儲存');
  await expect(page.getByTestId('att-edit-sheet')).toBeVisible();
  await page.getByTestId('att-edit-cancel').click();
  await expect(page.getByTestId(`att-day-state-${emp.id}-${d}`)).toHaveText('待補登');

  // 填真正的下班時間 → 存成功、旗標清掉
  await page.getByTestId(`att-edit-btn-${pend}`).click();
  await page.getByTestId('att-edit-out').fill('17:00');
  await page.getByTestId('att-edit-submit').click();
  await expect(page.getByTestId('att-edit-sheet')).toHaveCount(0);
  await expect(page.getByTestId(`att-day-state-${emp.id}-${d}`)).toHaveText('已下班');
  await expect(page.getByTestId(`att-day-minutes-${emp.id}-${d}`)).toHaveText('8h 0m');
});
