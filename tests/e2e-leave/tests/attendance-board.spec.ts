import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  uiLogin,
  clockInApi,
  setShiftRuleApi,
  openDataCenter,
  call,
} from './helpers';

/**
 * 今日總覽（計畫 4.3、4.9）。
 * 遲到／沒到的判定隨「現在幾點」變，所以規則用 00:00（今天任何時候打卡都算遲到、沒打卡都算沒到）
 * 與 23:59（現在一定還沒到上班時間）兩個極端值，測試不受執行時間影響。
 */

test('B1. 主管進後台預設看到今日總覽；計數卡與名單一致；沒到排最前、點計數卡可篩選', async ({
  page,
}) => {
  const dept = await createDept();
  await setShiftRuleApi(dept.id, '00:00', 0);
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const a = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工甲' });
  const b = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工乙' });
  expect((await clockInApi(sup)).status).toBe(200);
  expect((await clockInApi(a)).status).toBe(200);

  await uiLogin(page, sup);
  await openDataCenter(page);

  // 預設就是今日總覽
  await expect(page.getByTestId('att-subtab-today')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('att-board')).toBeVisible();
  await expect(page.getByTestId('att-today-title')).toContainText(
    /今天 \d{2}\/\d{2}（[日一二三四五六]）/
  );

  // 計數卡：沒到 1（乙）、遲到 2（主管＋甲）、上班中 2、已下班 0、待補登 0、休假 0
  const v = (k: string) => page.getByTestId(`att-count-${k}-value`);
  await expect(v('overdue')).toHaveText('1');
  await expect(v('late')).toHaveText('2');
  await expect(v('working')).toHaveText('2');
  await expect(v('done')).toHaveText('0');
  await expect(v('missing')).toHaveText('0');
  await expect(v('leave')).toHaveText('0');

  // 名單：三個人都在；乙是「沒到」且排第一；甲有遲到籤與第一次打卡時間
  await expect(page.locator('[data-testid^="att-row-"]')).toHaveCount(3);
  await expect(page.getByTestId(`att-state-${b.id}`)).toHaveText('沒到');
  await expect(page.getByTestId(`att-row-${b.id}`)).toHaveAttribute('data-group', 'overdue');
  await expect(page.locator('[data-testid="att-roster"] > li').first()).toHaveAttribute(
    'data-testid',
    `att-row-${b.id}`
  );
  await expect(page.getByTestId(`att-state-${a.id}`)).toHaveText('上班中');
  await expect(page.getByTestId(`att-late-${a.id}`)).toHaveText(/遲到 (\d+ 小時( \d+ 分)?|\d+ 分)/);
  await expect(page.getByTestId(`att-first-in-${a.id}`)).toHaveText(/\d{2}:\d{2}/);
  await expect(page.getByTestId(`att-first-in-${b.id}`)).toHaveCount(0); // 沒到的列不再顯示「第一次打卡 —」

  // 點「遲到」卡只剩遲到的人；再點一次取消
  await page.getByTestId('att-count-late').click();
  await expect(page.getByTestId('att-count-late')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId(`att-row-${b.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`att-row-${a.id}`)).toBeVisible();
  await expect(page.getByTestId(`att-row-${sup.id}`)).toBeVisible();
  await page.getByTestId('att-count-late').click();
  await expect(page.getByTestId(`att-row-${b.id}`)).toBeVisible();

  // 主管看不到「上班時間設定」
  await expect(page.getByTestId('att-shift-btn')).toHaveCount(0);
});

test('B2. 部門沒設上班時間只顯示「尚未打卡」；還沒到上班時間不算沒到', async ({ page }) => {
  const noRule = await createDept();
  const late = await createDept();
  await setShiftRuleApi(late.id, '23:59', 0);
  const mgr = await createUser({ role: 'MANAGER', department: noRule.id, label: '經理' });
  const c = await createUser({ role: 'EMPLOYEE', department: noRule.id, label: '員工丙' });
  const d = await createUser({ role: 'EMPLOYEE', department: late.id, label: '員工丁' });

  await uiLogin(page, mgr);
  await openDataCenter(page);

  await page.getByTestId('att-dept-filter').selectOption(noRule.id);
  await expect(page.getByTestId(`att-state-${c.id}`)).toHaveText('尚未打卡');
  await expect(page.getByTestId(`att-row-${c.id}`)).toHaveAttribute('data-group', 'notyet');
  await expect(page.getByTestId(`att-late-${c.id}`)).toHaveCount(0);
  // UX A1：整個範圍都沒設定上班時間，「沒到」不顯示 0 而是「—」（0 會讓人以為全員準時）
  await expect(page.getByTestId('att-count-overdue-value')).toHaveText('—');

  await page.getByTestId('att-dept-filter').selectOption(late.id);
  await expect(page.getByTestId(`att-state-${d.id}`)).toHaveText('還沒到上班時間');
  await expect(page.getByTestId(`att-row-${d.id}`)).toHaveAttribute('data-group', 'notyet');
  await expect(page.getByTestId('att-count-overdue-value')).toHaveText('0');
});

test('B3. 上班時間設定：經理可存；存了之後判遲到、沒到；取消設定後不再判', async ({ page }) => {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const a = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工甲' });
  const b = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工乙' });
  expect((await clockInApi(a)).status).toBe(200);

  await uiLogin(page, mgr);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);

  // 沒設定：不判遲到、不稱沒到
  await expect(page.getByTestId(`att-state-${a.id}`)).toHaveText('上班中');
  await expect(page.getByTestId(`att-late-${a.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`att-state-${b.id}`)).toHaveText('尚未打卡');

  // 打開設定：有夜班提醒；寬限超出範圍在該部門那列報錯
  await page.getByTestId('att-shift-btn').click();
  const sheet = page.getByTestId('att-shift-sheet');
  await expect(sheet).toBeVisible();
  await expect(page.getByTestId('att-shift-hint')).toContainText(
    '跨午夜的夜班部門請勾「不用設時間」'
  );
  await page.getByTestId(`att-shift-start-${dept.id}`).fill('09:00');
  await page.getByTestId(`att-shift-grace-${dept.id}`).fill('999');
  await page.getByTestId('att-shift-save').click();
  await expect(page.getByTestId(`att-shift-error-${dept.id}`)).toContainText('0 到 120');
  await expect(sheet).toBeVisible();

  // 改成 00:00／0 分寬限後儲存
  await page.getByTestId(`att-shift-start-${dept.id}`).fill('00:00');
  await page.getByTestId(`att-shift-grace-${dept.id}`).fill('0');
  await page.getByTestId('att-shift-save').click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId(`att-late-${a.id}`)).toHaveText(/遲到 (\d+ 小時( \d+ 分)?|\d+ 分)/);
  await expect(page.getByTestId(`att-state-${b.id}`)).toHaveText('沒到');
  // 乙與經理本人（也在名單裡、也沒打卡）
  await expect(page.getByTestId('att-count-overdue-value')).toHaveText('2');

  // 資料庫端確認存下來
  const rules = await call('GET', '/attendance/shift-rules', mgr.token);
  expect(rules.json.rules.find((r: any) => r.departmentId === dept.id)).toMatchObject({
    startTime: '00:00',
    graceMinutes: 0,
  });

  // 取消設定（上班時間留白）→ 不再判遲到，乙回到「尚未打卡」
  await page.getByTestId('att-shift-btn').click();
  await expect(page.getByTestId(`att-shift-start-${dept.id}`)).toHaveValue('00:00');
  await page.getByTestId(`att-shift-start-${dept.id}`).fill('');
  await expect(page.getByTestId(`att-shift-grace-${dept.id}`)).toBeDisabled();
  await page.getByTestId('att-shift-save').click();
  await expect(page.getByTestId('att-shift-sheet')).toHaveCount(0);
  await expect(page.getByTestId(`att-late-${a.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`att-state-${b.id}`)).toHaveText('尚未打卡');
});

test('B4. 一般員工看不到今日總覽（也打不到 /today）', async ({ page }) => {
  const dept = await createDept();
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const r = await call('GET', '/attendance/today', emp.token);
  expect(r.status).toBe(403);

  await uiLogin(page, emp);
  const entry = page.getByRole('button', { name: '部門數據中心' });
  if (await entry.count()) {
    await entry.click();
    await expect(page.getByTestId('att-tab')).toBeVisible();
    await expect(page.getByTestId('att-subtab-today')).toHaveCount(0);
    await expect(page.getByTestId('att-subtab-detail')).toHaveCount(0);
    await expect(page.getByTestId('att-board')).toHaveCount(0);
    await expect(page.getByTestId('att-detail')).toBeVisible();
  }
  // 沒有入口的話，就是看不到今日總覽
  await expect(page.getByTestId('att-board')).toHaveCount(0);
});
