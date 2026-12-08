import { test, expect } from './fixtures';
import {
  createDept,
  createChildDept,
  createUser,
  uiLogin,
  submitLogin,
  openDataCenter,
  openDcTab,
  insertWorkLogRow,
  insertWorkLogRows,
  insertTaskRow,
  insertTaskRows,
  insertFinanceRow,
  deleteRowsByIds,
  twToday,
  twDayOffset,
} from './helpers';

/**
 * 部門數據中心（報表、任務、公費）：按需載入、全公司含部門公費、50 筆上限拿掉、台灣營業日、
 * 載入失敗與起迄顛倒、公費歸屬、摘要卡篩選。
 * 資料庫會累積：凡是要數筆數、對數字的，一律先把部門鎖在這次自己建的部門。
 */

const rows = (page: any) => page.locator('[data-testid^="dc-row-"]');

test('D1. 老闆預設全公司看得到部門公費；選部門後摘要數字與表格相符（CONFIRMED 與 COMPLETED 都是已入帳）', async ({
  page,
}) => {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const today = twToday();
  const ins = (o: Partial<Parameters<typeof insertFinanceRow>[0]>) =>
    insertFinanceRow({
      date: today,
      amount: 100,
      type: 'INCOME',
      department_id: dept.id,
      user_id: mgr.id,
      ...o,
    });
  const a = ins({ amount: 1000, status: 'CONFIRMED' });
  const b = ins({ amount: 500, status: 'COMPLETED' });
  const c = ins({ amount: 300, type: 'EXPENSE', status: 'CONFIRMED' });
  const d = ins({ amount: 700, status: 'PENDING' });

  await uiLogin(page, mgr);
  await openDataCenter(page);
  await openDcTab(page, 'finance');
  // 預設全公司：部門公費也在（原本全公司看不到部門公費）
  await page.getByTestId('dc-preset-today').click();
  await expect(page.getByTestId(`dc-row-${a}`)).toBeVisible();
  await expect(page.getByTestId('dc-dept-filter')).toHaveValue('ALL');

  await page.getByTestId('dc-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId('dc-sum-settled-value')).toHaveText('$1,200'); // 1000+500-300
  await expect(page.getByTestId('dc-sum-pending-value')).toHaveText('1 筆');
  await expect(page.getByTestId('dc-sum-settled')).toContainText('收入$1,500');
  await expect(page.getByTestId('dc-sum-settled')).toContainText('支出$300');
  await expect(page.getByTestId('dc-sum-pending')).toContainText('收入$700');
  await expect(rows(page)).toHaveCount(4);
  // 狀態用文字（不只靠顏色）：已入帳 3 列、待確認 1 列
  await expect(page.getByTestId(`dc-row-${b}`)).toContainText('已入帳');
  await expect(page.getByTestId(`dc-row-${d}`)).toContainText('待確認');
  await expect(page.getByTestId(`dc-row-${c}`)).toContainText('支出');
  // 點「已入帳」篩選表格，再點取消
  await page.getByTestId('dc-sum-settled').click();
  await expect(rows(page)).toHaveCount(3);
  await expect(page.getByTestId('dc-sum-settled')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('dc-sum-pending').click();
  await expect(rows(page)).toHaveCount(1);
  await page.getByTestId('dc-sum-pending').click();
  await expect(rows(page)).toHaveCount(4);
  // 匯出鈕顯示筆數
  await expect(page.getByTestId('dc-export')).toHaveText('匯出 4 筆');
  // 金額有千分位、不出現英文代碼
  await expect(page.getByTestId(`dc-row-${a}`)).toContainText('1,000');
  const text = (await page.getByTestId('dc-panel-finance').innerText()) || '';
  expect(text).not.toMatch(/CONFIRMED|PENDING|COMPLETED|INCOME|EXPENSE|undefined|NaN|null/);
});

test('D2. 重新整理頁面後直接進工作報表分頁就有資料（不靠 App 初次載入的報表）', async ({
  page,
}) => {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const id = insertWorkLogRow({
    user_id: emp.id,
    department_id: dept.id,
    today: '完成開戶流程',
    tomorrow: '跟進客戶',
    notes: '今天很順',
    imageCount: 2,
  });
  await uiLogin(page, mgr);
  await page.reload();
  await expect(page.getByRole('button', { name: '登出系統' })).toBeVisible();
  await openDataCenter(page);
  await openDcTab(page, 'reports');
  await page.getByTestId('dc-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId(`dc-row-${id}`)).toBeVisible();
  const row = page.getByTestId(`dc-row-${id}`);
  await expect(row).toContainText(emp.name);
  await expect(row).toContainText('完成開戶流程');
  await expect(row).toContainText('跟進客戶');
  await expect(row).toContainText('今天很順');
  await expect(row).toContainText('2 張');
  await expect(page.getByTestId('dc-sum-count-value')).toHaveText('1 篇');
  await expect(page.getByTestId('dc-sum-writers-value')).toHaveText('1 人');
  await expect(page.getByTestId('dc-sum-withImg-value')).toHaveText('1 篇');
  await expect(page.getByTestId('dc-sum-avg-value')).toHaveText('1.0');
  // 日期欄是營業日，不是原始 ISO 時間
  await expect(page.getByTestId(`dc-row-${id}`)).toContainText(twToday());
  expect(await page.getByTestId(`dc-row-${id}`).innerText()).not.toMatch(/T\d{2}:\d{2}/);
});

test('D3. 區間內超過 50 筆的工作日誌與任務全部看得到（顯示更多）；任務時間格式認不得的筆數另外提示', async ({
  page,
}) => {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const base = Date.now();
  insertWorkLogRows(emp.id, dept.id, 130, (i) => new Date(base - i * 1000).toISOString());
  insertTaskRow({
    created_by: mgr.id,
    assigned_to_user_id: emp.id,
    created_at: '2026/12/08 10:00',
  }); // julianday 認不得
  insertTaskRows(mgr.id, 60, (i) => ({
    title: `批量任務${i}`,
    assigned_to_user_id: emp.id,
    created_at: new Date(base - i * 1000).toISOString(),
  }));

  await uiLogin(page, mgr);
  await openDataCenter(page);
  await openDcTab(page, 'reports');
  await page.getByTestId('dc-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId('dc-sum-count-value')).toHaveText('130 篇');
  await expect(page.getByTestId('dc-sum-avg-value')).toHaveText('130.0');
  await expect(rows(page)).toHaveCount(100);
  await expect(page.getByTestId('dc-more')).toHaveText('顯示更多（還有 30 列）');
  await page.getByTestId('dc-more').click();
  await expect(rows(page)).toHaveCount(130);
  await expect(page.getByTestId('dc-more')).toHaveCount(0);
  await expect(page.getByTestId('dc-unparsed-note')).toHaveCount(0); // 工作日誌的日期是純日期，沒有「無法辨識」
  await expect(page.getByTestId('dc-truncated-note')).toHaveCount(0);
  // 匯出的是目前篩選後的全部列，不受「顯示更多」限制
  await expect(page.getByTestId('dc-export')).toHaveText('匯出 130 筆');

  await openDcTab(page, 'tasks');
  await expect(page.getByTestId('dc-sum-total-value')).toHaveText('60 件');
  await expect(rows(page)).toHaveCount(60);
  await expect(page.getByTestId('dc-unparsed-note')).toHaveText(
    '另有 1 筆時間格式無法辨識，未列入（不限所選日期，全公司可見範圍內的筆數）。'
  );
});

test('D4. 海外瀏覽器（洛杉磯時區）在台灣凌晨 02:00：預設區間的迄日是台灣的今天、起日是 30 天前', async ({
  newCtx,
}) => {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const { page } = await newCtx({ timezoneId: 'America/Los_Angeles' });
  // 固定時鐘只影響瀏覽器，不影響伺服器；所以這條只斷言日期欄的值，不斷言伺服器回的資料列
  await page.clock.setFixedTime(new Date(`${twToday()}T02:00:00+08:00`));
  await page.goto('/');
  await submitLogin(page, mgr.username, mgr.password);
  await openDataCenter(page);
  await openDcTab(page, 'reports');
  await expect(page.getByTestId('dc-date-to')).toHaveValue(twToday());
  await expect(page.getByTestId('dc-date-from')).toHaveValue(twDayOffset(-30));
  // 快選一樣以台灣營業日為準
  await page.getByTestId('dc-preset-last30').click();
  await expect(page.getByTestId('dc-date-from')).toHaveValue(twDayOffset(-29));
  await expect(page.getByTestId('dc-date-to')).toHaveValue(twToday());
  await expect(page.getByTestId('dc-preset-last30')).toHaveAttribute('aria-pressed', 'true');
});

test('D5. 公費歸屬：經理替 D 部門員工記的個人款，D 部門主管看得到；經理選自己的部門時看不到、選 D 部門才看到', async ({
  page,
  newCtx,
}) => {
  const deptM = await createDept();
  const deptD = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: deptM.id, label: '經理' });
  const supD = await createUser({ role: 'SUPERVISOR', department: deptD.id, label: '主管D' });
  const empD = await createUser({ role: 'EMPLOYEE', department: deptD.id, label: '員工D' });
  // 現行寫入：user_id＝記帳的人（經理）、owner_id＝擁有者（D 部員工）、department_id＝擁有者部門
  const id = insertFinanceRow({
    date: twToday(),
    amount: 888,
    type: 'EXPENSE',
    status: 'CONFIRMED',
    scope: 'PERSONAL',
    department_id: deptD.id,
    user_id: mgr.id,
    owner_id: empD.id,
  });

  await uiLogin(page, supD);
  await openDataCenter(page);
  await openDcTab(page, 'finance');
  await expect(page.getByTestId(`dc-row-${id}`)).toBeVisible();
  await expect(page.getByTestId(`dc-row-${id}`)).toContainText(`個人：${empD.name}`);

  const { page: p2 } = await newCtx();
  await p2.goto('/');
  await submitLogin(p2, mgr.username, mgr.password);
  await openDataCenter(p2);
  await openDcTab(p2, 'finance');
  await p2.getByTestId('dc-dept-filter').selectOption(deptM.id);
  await expect(p2.getByTestId('dc-empty')).toBeVisible(); // 自己部門沒有任何公費，這筆不算在記帳的人頭上
  await expect(p2.getByTestId(`dc-row-${id}`)).toHaveCount(0);
  await p2.getByTestId('dc-dept-filter').selectOption(deptD.id);
  await expect(p2.getByTestId(`dc-row-${id}`)).toBeVisible();
  await expect(p2.getByTestId('dc-sum-settled-value')).toHaveText('-$888');
});

test('D6. 載入失敗顯示原因與重試、重試後恢復；起迄顛倒顯示提示且不查詢；空狀態有放寬條件的鈕', async ({
  page,
  guard,
}) => {
  guard.expectError(/status of 500|Request failed|Failed to load resource/);
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  // 這筆報表是剛建的：預設區間看得到；後面把區間改到過去時是空狀態，按放寬鈕又看得到
  const id = insertWorkLogRow({ user_id: emp.id, department_id: dept.id });
  await uiLogin(page, mgr);
  await openDataCenter(page);

  let fail = true;
  let hits = 0;
  await page.route('**/api/work-logs/range*', async (route) => {
    hits += 1;
    if (fail)
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: '{"error":"資料庫暫時無法使用"}',
      });
    else await route.continue();
  });
  await openDcTab(page, 'reports');
  await expect(page.getByTestId('dc-load-error')).toContainText('資料庫暫時無法使用');
  await page.getByTestId('dc-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId('dc-load-error')).toBeVisible();
  fail = false;
  await page.getByTestId('dc-retry').click();
  await expect(page.getByTestId(`dc-row-${id}`)).toBeVisible();
  await expect(page.getByTestId('dc-load-error')).toHaveCount(0);

  // 起迄顛倒：提示、不查詢
  const before = hits;
  await page.getByTestId('dc-date-from').fill(twDayOffset(1));
  await expect(page.getByTestId('dc-range-error')).toContainText('起始日期不能晚於結束日期');
  await page.waitForTimeout(300);
  expect(hits).toBe(before);
  await expect(page.getByTestId('dc-export')).toBeDisabled();
  await page.getByTestId('dc-preset-month').click();
  await expect(page.getByTestId('dc-range-error')).toHaveCount(0);

  // 空狀態：講目前條件、有放寬鈕
  await page.getByTestId('dc-date-from').fill(twDayOffset(-3));
  await page.getByTestId('dc-date-to').fill(twDayOffset(-2));
  await expect(page.getByTestId('dc-empty')).toContainText('這段期間沒有工作報表');
  await expect(page.getByTestId('dc-empty-condition')).toContainText(twDayOffset(-3));
  await page.getByTestId('dc-empty-widen').click();
  await expect(page.getByTestId('dc-date-from')).toHaveValue(twDayOffset(-29));
  await expect(page.getByTestId(`dc-row-${id}`)).toBeVisible();
});

test('D7. 任務概況：狀態與優先級顯示中文、逾期與完成率、點摘要卡篩選、已封存也算、只指派給部門的任務出現', async ({
  page,
}) => {
  const dept = await createDept();
  const other = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const yest = twDayOffset(-1);
  const mk = (o: Partial<Parameters<typeof insertTaskRow>[0]>) =>
    insertTaskRow({ created_by: mgr.id, assigned_to_user_id: emp.id, ...o });
  const t1 = mk({ title: '進行中緊急', status: '進行中', urgency: 'urgent', progress: 40 });
  const t2 = mk({ title: '已完成中文', status: '已完成', urgency: '高', progress: 100 });
  const t3 = mk({
    title: '逾期任務',
    status: '進行中',
    urgency: 'medium',
    deadline: `${yest}T10:00`,
  });
  const t4 = mk({ title: '已取消', status: '已取消' });
  const t5 = mk({ title: '封存任務', status: '已完成', is_archived: 1, progress: 100 });
  const t6 = insertTaskRow({
    created_by: mgr.id,
    title: '只指派給部門',
    assigned_to_department: dept.id,
    status: '待接取',
  });
  insertTaskRow({
    created_by: mgr.id,
    title: '別的部門',
    target_department: other.id,
    assigned_to_department: other.id,
  });

  await uiLogin(page, mgr);
  await openDataCenter(page);
  await openDcTab(page, 'tasks');
  await page.getByTestId('dc-dept-filter').selectOption(dept.id);
  await expect(page.getByTestId('dc-sum-total-value')).toHaveText('6 件');
  await expect(page.getByTestId('dc-sum-total')).toContainText('已取消 1');
  await expect(page.getByTestId('dc-sum-done-value')).toHaveText('2 件');
  await expect(page.getByTestId('dc-sum-active-value')).toHaveText('3 件'); // 進行中英文、逾期任務、只指派給部門（待接取）
  await expect(page.getByTestId('dc-sum-overdue-value')).toHaveText('1 件');
  await expect(page.getByTestId('dc-sum-rate-value')).toHaveText('40%'); // 2 ÷ (6-1)取整 40
  await expect(page.getByTestId(`dc-row-${t1}`)).toContainText('進行中');
  await expect(page.getByTestId(`dc-row-${t1}`)).toContainText('緊急');
  await expect(page.getByTestId(`dc-row-${t1}`)).toContainText('40%');
  await expect(page.getByTestId(`dc-row-${t2}`)).toContainText('高');
  await expect(page.getByTestId(`dc-row-${t3}`)).toContainText('已逾期');
  await expect(page.getByTestId(`dc-row-${t5}`)).toContainText('已封存');
  await expect(page.getByTestId(`dc-row-${t6}`)).toBeVisible();
  const panel = await page.getByTestId('dc-panel-tasks').innerText();
  expect(panel).not.toMatch(/In Progress|urgent|medium|undefined|NaN|null/);

  await page.getByTestId('dc-sum-overdue').click();
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByTestId(`dc-row-${t3}`)).toBeVisible();
  await page.getByTestId('dc-sum-overdue').click();
  await expect(rows(page)).toHaveCount(6);
  await page.getByTestId('dc-sum-done').click();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByTestId(`dc-row-${t4}`)).toHaveCount(0);
  // 完成率不可點
  await expect(page.getByTestId('dc-sum-rate')).not.toHaveAttribute('aria-pressed');
});

test('D8. 子部門：經理選上層部門含子部門；資料超過 2000 筆時提示「僅含前 2,000 筆」', async ({
  page,
}) => {
  const parent = await createDept();
  const child = await createChildDept(parent.id);
  const mgr = await createUser({ role: 'MANAGER', department: parent.id, label: '經理' });
  const empChild = await createUser({
    role: 'EMPLOYEE',
    department: child.id,
    label: '子部門員工',
  });
  const empParent = await createUser({
    role: 'EMPLOYEE',
    department: parent.id,
    label: '上層員工',
  });
  const r1 = insertWorkLogRow({ user_id: empChild.id, department_id: child.id });
  const r2 = insertWorkLogRow({ user_id: empParent.id, department_id: parent.id });
  const bulk = insertWorkLogRows(empChild.id, child.id, 2001, (i) =>
    new Date(Date.now() - 60_000 - i * 1000).toISOString()
  );
  try {
    await uiLogin(page, mgr);
    await openDataCenter(page);
    await openDcTab(page, 'reports');
    await page.getByTestId('dc-dept-filter').selectOption(parent.id);
    await expect(page.getByTestId('dc-truncated-note')).toContainText(
      '僅含前 2,000 筆（共 2,003 筆）'
    );
    await expect(page.getByTestId('dc-export')).toHaveText('匯出 2000 筆');
    await page.getByTestId('dc-dept-filter').selectOption(child.id);
    await expect(page.getByTestId('dc-sum-count-value')).toContainText('2,000 篇'); // 子部門員工共 2002 篇，只取前 2000
    await expect(page.getByTestId('dc-truncated-note')).toContainText('共 2,002 筆');
    await expect(page.getByTestId(`dc-row-${r1}`)).toBeVisible();
    await expect(page.getByTestId(`dc-row-${r2}`)).toHaveCount(0);
  } finally {
    deleteRowsByIds('work_logs', [...bulk, r1, r2]);
  }
});
