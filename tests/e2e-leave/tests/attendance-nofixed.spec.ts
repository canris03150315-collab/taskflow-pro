import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import {
  createDept,
  createUser,
  uiLogin,
  submitLogin,
  clockInApi,
  setShiftRuleApi,
  setNoFixedApi,
  shiftRulesApi,
  openDataCenter,
  noHorizontalScroll,
  type TestUser,
} from './helpers';

/**
 * 「不用設時間」：黃色提示上直接標記、復原列、灰色小字、設定面板勾選、主管與首頁小卡。
 * 資料庫會累積別的部門：一律先用 att-dept-filter 鎖定自己建的部門，只斷言該部門的列與灰字，
 * 不看全公司有沒有提示。
 */

const MOBILE = { viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true } as const;
const DESKTOP = { viewport: { width: 1280, height: 800 } } as const;
// 後端拒絕（409、500）時瀏覽器與前端都會在 console 留一行，屬預期
const EXPECTED_ERR = /status of (409|500)|Request failed/;
const FAST = () => {
  (window as any).__attRefreshMs = 1000;
  (window as any).__attQuietMs = 1000;
};

/** 建一個部門：一位經理（BOSS 級能設定者）加兩位員工。人數固定 3（含經理）。 */
async function world(label = '') {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: `經理${label}` });
  const e1 = await createUser({ role: 'EMPLOYEE', department: dept.id, label: `員工甲${label}` });
  const e2 = await createUser({ role: 'EMPLOYEE', department: dept.id, label: `員工乙${label}` });
  return { dept, mgr, e1, e2 };
}

async function openBoard(page: Page, who: TestUser, deptId: string, mobile = false) {
  await page.goto('/');
  await submitLogin(page, who.username, who.password, mobile);
  await openDataCenter(page, mobile);
  await page.getByTestId('att-dept-filter').selectOption(deptId);
}

const row = (page: Page, id: string) => page.getByTestId(`att-rules-hint-row-${id}`);
const setBtn = (page: Page, id: string) => page.getByTestId(`att-rules-hint-set-${id}`);
const noFixedBtn = (page: Page, id: string) => page.getByTestId(`att-rules-hint-nofixed-${id}`);
const undoBtn = (page: Page, id: string) => page.getByTestId(`att-rules-hint-undo-${id}`);

for (const [name, size] of [
  ['手機 360', MOBILE],
  ['桌面 1280', DESKTOP],
] as const) {
  test(`N1. ${name}：不用設時間 → 復原 → 不用設時間 → 重新整理後該部門的列為 0、灰字含該部門`, async ({
    newCtx,
  }) => {
    const mobile = size === MOBILE;
    const { dept, mgr } = await world();
    const { page } = await newCtx(size);
    await openBoard(page, mgr, dept.id, mobile);

    // 待處理提示：該部門的列、人數、兩顆按鈕
    await expect(page.getByTestId('att-rules-hint')).toContainText('還有 1 個部門沒設定上班時間');
    await expect(page.getByTestId('att-rules-hint')).toContainText('這些部門不會判遲到、沒到');
    await expect(row(page, dept.id)).toContainText(dept.name);
    await expect(row(page, dept.id)).toContainText('（3 人）');
    await expect(setBtn(page, dept.id)).toHaveText('設時間');
    await expect(noFixedBtn(page, dept.id)).toHaveText('不用設時間');
    if (mobile) {
      await noHorizontalScroll(page);
      const a = (await setBtn(page, dept.id).boundingBox())!;
      const b = (await noFixedBtn(page, dept.id).boundingBox())!;
      expect(a.height).toBeGreaterThanOrEqual(44);
      expect(b.height).toBeGreaterThanOrEqual(44);
      expect(Math.abs(a.width - b.width)).toBeLessThanOrEqual(2);
    }

    // 標記：黃底收掉，只剩復原列
    await noFixedBtn(page, dept.id).click();
    await expect(row(page, dept.id)).toContainText('已標為不用設時間');
    await expect(undoBtn(page, dept.id)).toBeVisible();
    await expect(page.getByTestId('att-rules-hint')).toHaveCount(0);
    expect((await shiftRulesApi()).noFixedDepartments).toContain(dept.id);
    if (mobile) await noHorizontalScroll(page);

    // 復原：回到兩顆按鈕的列（不必等重新載入）
    await undoBtn(page, dept.id).click();
    await expect(noFixedBtn(page, dept.id)).toBeVisible();
    await expect(setBtn(page, dept.id)).toBeVisible();
    await expect(page.getByTestId('att-rules-hint')).toContainText('還有 1 個部門沒設定上班時間');
    expect((await shiftRulesApi()).noFixedDepartments).not.toContain(dept.id);

    // 再標記一次，重新整理後：沒有該部門的列，只剩灰字
    await noFixedBtn(page, dept.id).click();
    await expect(undoBtn(page, dept.id)).toBeVisible();
    await page.reload();
    await openDataCenter(page, mobile);
    await page.getByTestId('att-dept-filter').selectOption(dept.id);
    await expect(page.getByTestId('att-board')).toBeVisible();
    await expect(row(page, dept.id)).toHaveCount(0);
    await expect(page.getByTestId('att-rules-hint')).toHaveCount(0);
    await expect(page.getByTestId('att-nofixed-note')).toContainText(
      `已標為不用設時間：${dept.name}（3 人），不判遲到與沒到`
    );
    if (mobile) await noHorizontalScroll(page);
  });
}

for (const [name, size] of [
  ['手機 360', MOBILE],
  ['桌面 1280', DESKTOP],
] as const) {
  test(`N16. ${name}：提示與復原列和上方「上班時間」按鈕之間有間距；沒有內容時不多出空白`, async ({
    newCtx,
  }) => {
    const { dept, mgr } = await world();
    const timed = await createDept();
    await createUser({ role: 'EMPLOYEE', department: timed.id, label: '有時間' });
    await setShiftRuleApi(timed.id, '23:59', 0);
    const { page } = await newCtx(size);
    await openBoard(page, mgr, dept.id, size === MOBILE);
    const btnBottom = async () => {
      const b = (await page.getByTestId('att-shift-btn').boundingBox())!;
      return b.y + b.height;
    };
    const topOf = async (id: string) => (await page.getByTestId(id).boundingBox())!.y;

    // 待處理提示（黃底）
    await expect(page.getByTestId('att-rules-hint')).toBeVisible();
    expect(await topOf('att-rules-hint')).toBeGreaterThanOrEqual((await btnBottom()) + 8);

    // 標記後的復原列（綠底，列的外框是最近的 ul）
    await noFixedBtn(page, dept.id).click();
    await expect(undoBtn(page, dept.id)).toBeVisible();
    const greenTop = await row(page, dept.id).evaluate(
      (el) => el.closest('ul')!.getBoundingClientRect().y
    );
    expect(greenTop).toBeGreaterThanOrEqual((await btnBottom()) + 8);

    // 沒有任何內容（部門有時間、沒有提示也沒有復原列）：計數卡和按鈕之間只剩一般間距，沒有多出空白
    await page.getByTestId('att-dept-filter').selectOption(timed.id);
    await expect(page.getByTestId('att-count-overdue-value')).toHaveText('0');
    await expect(page.getByTestId('att-rules-hint')).toHaveCount(0);
    const gap = (await topOf('att-count-overdue')) - (await btnBottom());
    expect(gap, '空內容時按鈕與計數卡的間距').toBeLessThanOrEqual(16);
  });
}

test('N17. 提示標記後，在面板替該部門填 09:00 並儲存：復原列消失、沒有待處理列', async ({
  page,
}) => {
  const { dept, mgr } = await world();
  await openBoard(page, mgr, dept.id);
  await noFixedBtn(page, dept.id).click();
  await expect(undoBtn(page, dept.id)).toBeVisible();

  await page.getByTestId('att-shift-btn').click();
  await expect(page.getByTestId(`att-shift-nofixed-${dept.id}`)).toBeChecked();
  await page.getByTestId(`att-shift-nofixed-${dept.id}`).uncheck();
  await page.getByTestId(`att-shift-start-${dept.id}`).fill('09:00');
  await page.getByTestId('att-shift-save').click();
  await expect(page.getByTestId('att-shift-sheet')).toHaveCount(0);

  await expect(undoBtn(page, dept.id)).toHaveCount(0);
  await expect(row(page, dept.id)).toHaveCount(0);
  await expect(page.getByTestId('att-rules-hint')).toHaveCount(0);
  const after = await shiftRulesApi();
  expect(after.rules.find((r) => r.departmentId === dept.id)?.startTime).toBe('09:00');
});

test('N18. 提示標記後，在面板取消勾選並儲存：復原列消失、回到兩顆按鈕的待處理列', async ({
  page,
}) => {
  const { dept, mgr } = await world();
  await openBoard(page, mgr, dept.id);
  await noFixedBtn(page, dept.id).click();
  await expect(undoBtn(page, dept.id)).toBeVisible();

  await page.getByTestId('att-shift-btn').click();
  await page.getByTestId(`att-shift-nofixed-${dept.id}`).uncheck();
  await page.getByTestId('att-shift-save').click();
  await expect(page.getByTestId('att-shift-sheet')).toHaveCount(0);

  await expect(undoBtn(page, dept.id)).toHaveCount(0);
  await expect(row(page, dept.id)).toContainText(dept.name);
  await expect(setBtn(page, dept.id)).toBeEnabled();
  await expect(noFixedBtn(page, dept.id)).toBeEnabled();
  expect((await shiftRulesApi()).noFixedDepartments).not.toContain(dept.id);
});

test('N2. 自動更新後復原列還在', async ({ page }) => {
  await page.addInitScript(FAST);
  const { dept, mgr, e1 } = await world();
  await openBoard(page, mgr, dept.id);
  await noFixedBtn(page, dept.id).click();
  await expect(undoBtn(page, dept.id)).toBeVisible();

  // 別人打卡 → 自動更新抓到新資料（證明更新真的發生），復原列仍在
  expect((await clockInApi(e1)).status).toBe(200);
  await expect(page.getByTestId(`att-state-${e1.id}`)).toHaveText('上班中', { timeout: 15000 });
  await expect(undoBtn(page, dept.id)).toBeVisible();
  await expect(row(page, dept.id)).toContainText('已標為不用設時間');
});

test('N3. API 先設 14:00，再按舊畫面的「不用設時間」：最上方出現已設定為 14:00，資料仍是 14:00', async ({
  page,
  guard,
}) => {
  guard.expectError(EXPECTED_ERR);
  const { dept, mgr } = await world();
  await openBoard(page, mgr, dept.id);
  await expect(noFixedBtn(page, dept.id)).toBeVisible();
  await setShiftRuleApi(dept.id, '14:00', 0); // 別人剛設的

  await noFixedBtn(page, dept.id).click();
  await expect(page.getByTestId('att-rules-hint-msg')).toContainText('已設定為 14:00');
  const after = await shiftRulesApi();
  expect(after.rules.find((r) => r.departmentId === dept.id)?.startTime).toBe('14:00');
  expect(after.noFixedDepartments).not.toContain(dept.id);
  // 重新載入後這個部門不再待處理，也不留復原列
  await expect(undoBtn(page, dept.id)).toHaveCount(0);
});

test('N4. 標記後別人設了 14:00，再按舊畫面的「復原」：同樣出現 409 訊息，資料仍是 14:00', async ({
  page,
  guard,
}) => {
  guard.expectError(EXPECTED_ERR);
  const { dept, mgr } = await world();
  await openBoard(page, mgr, dept.id);
  await noFixedBtn(page, dept.id).click();
  await expect(undoBtn(page, dept.id)).toBeVisible();
  await setShiftRuleApi(dept.id, '14:00', 0); // 蓋掉標記

  await undoBtn(page, dept.id).click();
  await expect(page.getByTestId('att-rules-hint-msg')).toContainText('已設定為 14:00');
  const after = await shiftRulesApi();
  expect(after.rules.find((r) => r.departmentId === dept.id)?.startTime).toBe('14:00');
  await expect(undoBtn(page, dept.id)).toHaveCount(0);
});

test('N5. 面板開啟後 API 設 14:00，再勾選存檔：出現錯誤，資料仍是 14:00', async ({
  page,
  guard,
}) => {
  guard.expectError(EXPECTED_ERR);
  const { dept, mgr } = await world();
  await openBoard(page, mgr, dept.id);
  await page.getByTestId('att-shift-btn').click();
  await expect(page.getByTestId('att-shift-sheet')).toBeVisible();
  await page.getByTestId(`att-shift-nofixed-${dept.id}`).check();
  await setShiftRuleApi(dept.id, '14:00', 0);

  await page.getByTestId('att-shift-save').click();
  await expect(page.getByTestId(`att-shift-error-${dept.id}`)).toContainText('已設定為 14:00');
  await expect(page.getByTestId('att-shift-sheet')).toBeVisible();
  const after = await shiftRulesApi();
  expect(after.rules.find((r) => r.departmentId === dept.id)?.startTime).toBe('14:00');
  expect(after.noFixedDepartments).not.toContain(dept.id);
});

test('N6. 設時間：面板打開且焦點在該部門時間欄', async ({ page }) => {
  const { dept, mgr } = await world();
  await openBoard(page, mgr, dept.id);
  await setBtn(page, dept.id).click();
  await expect(page.getByTestId('att-shift-sheet')).toBeVisible();
  await expect(page.getByTestId(`att-shift-start-${dept.id}`)).toBeFocused();
  await expect(page.getByTestId(`att-shift-start-${dept.id}`)).toBeInViewport();
});

test('N7. 面板勾已有時間的部門：出現會清除的提醒，存檔後是標記', async ({ page }) => {
  const { dept, mgr } = await world();
  await setShiftRuleApi(dept.id, '14:00', 5);
  await openBoard(page, mgr, dept.id);
  await page.getByTestId('att-shift-btn').click();
  const box = page.getByTestId(`att-shift-nofixed-${dept.id}`);
  await expect(box).not.toBeChecked();
  await box.check();
  await expect(page.getByTestId(`att-shift-nofixed-warn-${dept.id}`)).toHaveText(
    '儲存後會清除目前的 14:00'
  );
  // 勾了：兩欄停用且顯示空白
  await expect(page.getByTestId(`att-shift-start-${dept.id}`)).toBeDisabled();
  await expect(page.getByTestId(`att-shift-start-${dept.id}`)).toHaveValue('');
  await expect(page.getByTestId(`att-shift-grace-${dept.id}`)).toBeDisabled();
  await page.getByTestId('att-shift-save').click();
  await expect(page.getByTestId('att-shift-sheet')).toHaveCount(0);
  const after = await shiftRulesApi();
  expect(after.noFixedDepartments).toContain(dept.id);
  expect(after.rules.find((r) => r.departmentId === dept.id)).toBeUndefined();
});

test('N8. 面板：標記的部門取消勾選、不填時間就存檔 → 回到沒設；勾了又取消 → 沒有任何變更', async ({
  page,
}) => {
  const { dept, mgr } = await world();
  expect((await setNoFixedApi(dept.id, { noFixedHours: true })).status).toBe(200);
  await openBoard(page, mgr, dept.id);
  await page.getByTestId('att-shift-btn').click();
  const box = page.getByTestId(`att-shift-nofixed-${dept.id}`);
  await expect(box).toBeChecked();
  await expect(page.getByTestId(`att-shift-row-${dept.id}`)).not.toContainText('未設定');
  await box.uncheck();
  await expect(page.getByTestId(`att-shift-row-${dept.id}`)).toContainText('未設定');
  await page.getByTestId('att-shift-save').click();
  await expect(page.getByTestId('att-shift-sheet')).toHaveCount(0);
  const after = await shiftRulesApi();
  expect(after.noFixedDepartments).not.toContain(dept.id);
  expect(after.rules.find((r) => r.departmentId === dept.id)).toBeUndefined();

  // 勾了又取消：回到相同，不算變更
  await page.getByTestId('att-shift-btn').click();
  await page.getByTestId(`att-shift-nofixed-${dept.id}`).check();
  await page.getByTestId(`att-shift-nofixed-${dept.id}`).uncheck();
  await page.getByTestId('att-shift-save').click();
  await expect(page.getByTestId('att-shift-error')).toHaveText('沒有任何變更');
});

test('N9. PUT 被攔截成 500：該列有錯誤字、兩顆按鈕可再按', async ({ page, guard }) => {
  guard.expectError(EXPECTED_ERR);
  const { dept, mgr } = await world();
  await openBoard(page, mgr, dept.id);
  await page.route('**/api/attendance/shift-rules/**', (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, error: '儲存上班時間設定失敗' }),
        })
      : route.continue()
  );
  await noFixedBtn(page, dept.id).click();
  await expect(row(page, dept.id)).toContainText('儲存上班時間設定失敗');
  await expect(setBtn(page, dept.id)).toBeEnabled();
  await expect(noFixedBtn(page, dept.id)).toBeEnabled();
  expect((await shiftRulesApi()).noFixedDepartments).not.toContain(dept.id);
});

test('N10. 復原時攔截 /today 回 500：該部門那一列仍在、兩顆按鈕可按', async ({ page, guard }) => {
  guard.expectError(EXPECTED_ERR);
  const { dept, mgr } = await world();
  await openBoard(page, mgr, dept.id);
  await noFixedBtn(page, dept.id).click();
  await expect(undoBtn(page, dept.id)).toBeVisible();
  await page.route('**/api/attendance/today**', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: '取得今日出勤失敗' }),
    })
  );
  await undoBtn(page, dept.id).click();
  await expect(setBtn(page, dept.id)).toBeEnabled();
  await expect(noFixedBtn(page, dept.id)).toBeEnabled();
  await expect(row(page, dept.id)).toContainText(dept.name);
  expect((await shiftRulesApi()).noFixedDepartments).not.toContain(dept.id);
});

test('N11. 復原列出現時，常駐的 role=status 容器含「已標為不用設時間」', async ({ page }) => {
  const { dept, mgr } = await world();
  await openBoard(page, mgr, dept.id);
  const live = page.getByTestId('att-rules-hint-live');
  await expect(live).toHaveAttribute('role', 'status');
  await expect(live).toBeAttached();
  await noFixedBtn(page, dept.id).click();
  await expect(undoBtn(page, dept.id)).toBeVisible();
  await expect(live).toContainText('已標為不用設時間');
  // 全部處理完：黃底收掉，容器還在（不因 pending 變空而卸載）
  await expect(live).toBeAttached();
  await undoBtn(page, dept.id).click();
  await expect(live).toContainText('復原');
});

test('N12. 面板兩個部門一成一敗：成功的已存、失敗的那列有錯誤，且焦點不跳回 focusDeptId', async ({
  page,
  guard,
}) => {
  guard.expectError(EXPECTED_ERR);
  const a = await world('甲');
  const b = await createDept();
  await openBoard(page, a.mgr, a.dept.id);
  await setBtn(page, a.dept.id).click(); // focusDeptId＝a 的時間欄
  await expect(page.getByTestId(`att-shift-start-${a.dept.id}`)).toBeFocused();
  await page.getByTestId(`att-shift-nofixed-${a.dept.id}`).check();
  await page.getByTestId(`att-shift-nofixed-${b.id}`).check();
  await page.route(`**/api/attendance/shift-rules/${b.id}`, (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ success: false, error: '儲存上班時間設定失敗' }),
        })
      : route.continue()
  );
  await page.getByTestId('att-shift-save').click();
  await expect(page.getByTestId(`att-shift-error-${b.id}`)).toContainText('儲存上班時間設定失敗');
  await expect(page.getByTestId('att-shift-sheet')).toBeVisible();
  const after = await shiftRulesApi();
  expect(after.noFixedDepartments).toContain(a.dept.id);
  expect(after.noFixedDepartments).not.toContain(b.id);
  // 重載後 a 已標記（勾選框是勾的），焦點沒有被搶回 a 的勾選框或時間欄
  await expect(page.getByTestId(`att-shift-nofixed-${a.dept.id}`)).toBeChecked();
  await expect(page.getByTestId(`att-shift-nofixed-${a.dept.id}`)).not.toBeFocused();
  await expect(page.getByTestId(`att-shift-start-${a.dept.id}`)).not.toBeFocused();
});

test('N13. 切換部門篩選後復原列清空', async ({ page }) => {
  const a = await world('甲');
  const b = await world('乙');
  await openBoard(page, a.mgr, a.dept.id);
  await noFixedBtn(page, a.dept.id).click();
  await expect(undoBtn(page, a.dept.id)).toBeVisible();
  await page.getByTestId('att-dept-filter').selectOption(b.dept.id);
  await expect(row(page, b.dept.id)).toBeVisible();
  await expect(undoBtn(page, a.dept.id)).toHaveCount(0);
  await page.getByTestId('att-dept-filter').selectOption(a.dept.id);
  await expect(page.getByTestId('att-nofixed-note')).toContainText(a.dept.name);
  await expect(undoBtn(page, a.dept.id)).toHaveCount(0);
});

test('N14. 主管：看不到提示；灰字只有自己部門；標記後首頁小卡與計數卡寫不判遲到與沒到', async ({
  page,
}) => {
  const mine = await createDept();
  const other = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: mine.id, label: '主管' });
  await createUser({ role: 'EMPLOYEE', department: mine.id, label: '員工甲' });
  await createUser({ role: 'EMPLOYEE', department: other.id, label: '別部門員工' });

  // 還沒標記：首頁小卡請經理設定；總覽沒有黃色提示
  await uiLogin(page, sup);
  await expect(page.getByTestId('att-dash-unset')).toHaveText('尚未設定上班時間，請經理設定');
  await page.getByTestId('att-dash-card').click();
  await expect(page.getByTestId('att-tab')).toBeVisible();
  await expect(page.getByTestId('att-board')).toBeVisible();
  await expect(page.getByTestId('att-rules-hint')).toHaveCount(0);
  await expect(page.getByTestId('att-rules-hint-live')).toHaveCount(0);
  await expect(page.getByTestId('att-count-overdue-note')).toHaveText('未設定上班時間，請經理設定');
  await expect(page.getByTestId('att-nofixed-note')).toHaveCount(0);

  // 老闆標記自己部門與別的部門；主管重新載入
  expect((await setNoFixedApi(mine.id, { noFixedHours: true })).status).toBe(200);
  expect((await setNoFixedApi(other.id, { noFixedHours: true })).status).toBe(200);
  await page.reload();
  await expect(page.getByTestId('att-dash-unset')).toHaveText('不判遲到與沒到');
  await expect(page.getByTestId('att-dash-overdue')).toHaveText('—');
  await page.getByTestId('att-dash-card').click();
  await expect(page.getByTestId('att-board')).toBeVisible();
  await expect(page.getByTestId('att-rules-hint')).toHaveCount(0);
  await expect(page.getByTestId('att-count-overdue-note')).toHaveText('不判遲到與沒到');
  await expect(page.getByTestId('att-count-late-note')).toHaveText('不判遲到與沒到');
  const note = page.getByTestId('att-nofixed-note');
  await expect(note).toContainText(`已標為不用設時間：${mine.name}（2 人），不判遲到與沒到`);
  await expect(note).not.toContainText(other.name);
});

test('N15. 標記部門與有時間的部門分開看：有時間的部門計數卡是數字，標記的部門寫不判遲到與沒到', async ({
  page,
}) => {
  const timed = await createDept();
  const flagged = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: timed.id, label: '經理' });
  await createUser({ role: 'EMPLOYEE', department: flagged.id, label: '員工' });
  await setShiftRuleApi(timed.id, '23:59', 0);
  expect((await setNoFixedApi(flagged.id, { noFixedHours: true })).status).toBe(200);
  await uiLogin(page, mgr);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(timed.id);
  await expect(page.getByTestId('att-count-overdue-value')).toHaveText('0');
  await expect(page.getByTestId('att-all-clear')).toHaveText('目前沒有人沒到或遲到');
  await expect(page.getByTestId('att-nofixed-note')).toHaveCount(0); // 篩到有時間的部門，灰字只看這個範圍
  await page.getByTestId('att-dept-filter').selectOption(flagged.id);
  await expect(page.getByTestId('att-nofixed-note')).toContainText(flagged.name);
  await expect(page.getByTestId('att-count-overdue-note')).toHaveText('不判遲到與沒到');
});
