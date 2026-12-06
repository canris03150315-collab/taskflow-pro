import path from 'path';
import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  createLeave,
  createSchedule,
  nextMonth,
  nextWindow,
  uid,
  uiLogin,
  openLeaves,
  card,
  call,
  leavesOf,
  REPO,
  TEST_DB,
  TestUser,
} from './helpers';

/**
 * 特徵化測試：記錄 LeaveManagementView 重構前的「現況行為」，作為拆檔的安全網。
 * 斷言以現況為準（不是理想規格）。
 */

async function world() {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  return { dept, sup, emp };
}

/** 直接寫測試副本：API 建不出的過去月份排假。 */
function insertSchedule(row: {
  user_id: string;
  department_id: string;
  year: number;
  month: number;
  days: number[];
  status: string;
}): string {
  const Database = require(path.join(REPO, 'backend', 'node_modules', 'better-sqlite3'));
  const db = new Database(TEST_DB, { timeout: 10_000 });
  const id = `legacy-sch-${uid()}`;
  const now = new Date().toISOString();
  try {
    db.prepare(
      `INSERT INTO schedules (id, user_id, department_id, year, month, selected_days, total_days,
        status, submitted_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      id,
      row.user_id,
      row.department_id,
      row.year,
      row.month,
      JSON.stringify(row.days),
      row.days.length,
      row.status,
      now,
      now,
      now
    );
  } finally {
    db.close();
  }
  return id;
}

async function schedulesOf(u: TestUser): Promise<any[]> {
  const r = await call('GET', '/schedules', u.token);
  const list = Array.isArray(r.json) ? r.json : (r.json?.schedules ?? []);
  return list.filter((s: any) => s.user_id === u.id);
}

async function approvedSchedule(sup: TestUser, emp: TestUser, days: number[]) {
  await createSchedule(emp, days);
  const s = (await schedulesOf(emp))[0];
  const r = await call('POST', `/schedules/${s.id}/approve`, sup.token, {});
  if (r.status >= 300) throw new Error(`批准排假失敗 ${r.status} ${JSON.stringify(r.json)}`);
  return s.id as string;
}

async function openScheduleReview(page: any) {
  await openLeaves(page);
  await page.getByTestId('tab-schedule').click();
  await page.getByTestId('schedule-review-open').click();
}

test.describe('特徵化（重構安全網）', () => {
  test('C1. 規則設定：改每月最多天數／最少在職人數 → 存檔 → 橫幅新數字、重新整理後仍在', async ({
    page,
  }) => {
    const { dept, sup } = await world();
    await uiLogin(page, sup);
    await openLeaves(page);
    await page.getByTestId('tab-schedule').click();
    // 預設規則 8 天／25 號／3 人
    await expect(page.getByText('部門規則：')).toBeVisible();
    await expect(page.getByText(/每月最多\s*8\s*天休息/)).toBeVisible();

    await page.getByRole('button', { name: '規則設定', exact: true }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('部門排班規則設定');
    const nums = dlg.locator('input[type="number"]'); // 最多天數、截止日、最少在職
    await nums.nth(0).fill('5');
    await nums.nth(2).fill('2');
    await dlg.getByRole('button', { name: '保存規則', exact: true }).click();
    await expect(dlg).toHaveCount(0);

    await expect(page.getByText(/每月最多\s*5\s*天休息/)).toBeVisible();
    await expect(page.getByText(/最少\s*2\s*人在職/)).toBeVisible();
    // 後端也真的存了
    const rules = (await call('GET', `/schedules/rules/${dept.id}`, sup.token)).json;
    expect(rules.max_days_per_month).toBe(5);
    expect(rules.min_on_duty_staff).toBe(2);

    await page.reload();
    // 重新整理後是否仍登入、預設分頁都以現況為準：必要時重新登入
    if (
      await page
        .getByPlaceholder('請輸入您的員工帳號')
        .isVisible()
        .catch(() => false)
    ) {
      await uiLogin(page, sup);
    } else {
      await expect(page.getByRole('button', { name: '登出系統' })).toBeVisible();
      await page.waitForTimeout(500);
    }
    await openLeaves(page);
    await page.getByTestId('tab-schedule').click();
    await expect(page.getByText(/每月最多\s*5\s*天休息/)).toBeVisible();
    await expect(page.getByText(/最少\s*2\s*人在職/)).toBeVisible();
  });

  test('C2. 主管「調整」待審排休：改選日期 → 存檔 → 卡片日期／天數更新，API selected_days 已變', async ({
    page,
  }) => {
    const { sup, emp } = await world();
    await createSchedule(emp, [3, 10, 17]);
    const before = (await schedulesOf(emp))[0];
    await uiLogin(page, sup);
    await openScheduleReview(page);
    const c = page.getByTestId('schedule-card').filter({ hasText: emp.name });
    await expect(c).toContainText('待審核');
    await expect(c).toContainText('休息天數: 3 天');
    await expect(c).toContainText('休息日期: 3, 10, 17');

    await c.getByRole('button', { name: /調整/ }).click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('調整排班');
    // 取消 17、新增 5 與 20
    await dlg.getByRole('button', { name: '17', exact: true }).click();
    await dlg.getByRole('button', { name: '5', exact: true }).click();
    await dlg.getByRole('button', { name: '20', exact: true }).click();
    await dlg.getByRole('button', { name: /保存調整 \(4 天\)/ }).click();
    await expect(dlg).toHaveCount(0);

    await expect(c).toContainText('休息天數: 4 天');
    await expect(c).toContainText('休息日期: 3, 5, 10, 20');
    const after = (await schedulesOf(emp))[0];
    expect(after.id).toBe(before.id);
    expect(JSON.parse(after.selected_days).sort((a: number, b: number) => a - b)).toEqual([
      3, 5, 10, 20,
    ]);
    expect(after.total_days).toBe(4);
  });

  test('C3. 刪除未來月份已批准排休：確認視窗 → 卡片變「已取消」；API 狀態 CANCELLED', async ({
    page,
  }) => {
    const { sup, emp } = await world();
    const sid = await approvedSchedule(sup, emp, [4, 11, 18]);
    await uiLogin(page, sup);
    await openScheduleReview(page);
    const c = page.getByTestId('schedule-card').filter({ hasText: emp.name });
    await expect(c).toContainText('已批准');
    await expect(c.getByRole('button', { name: /調整/ })).toBeVisible();
    await c.getByRole('button', { name: /刪除/ }).click();
    const confirm = page.getByTestId('confirm-dialog');
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText(`確定要刪除 ${emp.name} 的`);
    await expect(confirm).toContainText('排班嗎');
    await page.getByTestId('confirm-ok').click();
    // 現況：卡片不會消失，而是變「已取消」且不再有調整／刪除鈕；後端把狀態改成 CANCELLED（不是真刪）
    await expect(c).toContainText('已取消');
    await expect(c).not.toContainText('已批准');
    await expect(c.getByRole('button', { name: /刪除|調整/ })).toHaveCount(0);
    const row = (await schedulesOf(emp)).find((s) => s.id === sid);
    expect(row?.status).toBe('CANCELLED');
  });

  test('C4a. 主管取消員工「已批准、未結束」的請假 → 狀態 CANCELLED', async ({ page }) => {
    const { sup, emp } = await world();
    const id = await createLeave(emp, { start: nextWindow().start });
    expect((await call('POST', `/leaves/${id}/approve`, sup.token, {})).status).toBeLessThan(300);
    await uiLogin(page, sup);
    await openLeaves(page);
    await page.getByTestId('tab-leave').click();
    const c = card(page, id);
    await expect(c).toHaveAttribute('data-status', 'APPROVED');
    await c.getByTestId('leave-cancel').click();
    const confirm = page.getByTestId('confirm-dialog');
    await expect(confirm).toContainText('確定要取消這個假期申請嗎？');
    await page.getByTestId('confirm-ok').click();
    // 現況：取消後該張單不再以 APPROVED 顯示；以 API 為準
    await expect
      .poll(async () => (await leavesOf(emp)).find((l) => l.id === id)?.status)
      .toBe('CANCELLED');
    await expect(card(page, id).getByTestId('leave-cancel')).toHaveCount(0);
  });

  test('C4b. 申請人本人取消自己「已批准、未結束」的請假 → 狀態 CANCELLED', async ({ page }) => {
    const { sup, emp } = await world();
    const id = await createLeave(emp, { start: nextWindow().start });
    expect((await call('POST', `/leaves/${id}/approve`, sup.token, {})).status).toBeLessThan(300);
    await uiLogin(page, emp);
    await openLeaves(page);
    await page.getByTestId('tab-leave').click();
    const c = card(page, id);
    await expect(c).toHaveAttribute('data-status', 'APPROVED');
    await c.getByTestId('leave-cancel').click();
    await expect(page.getByTestId('confirm-dialog')).toContainText('確定要取消這個假期申請嗎？');
    await page.getByTestId('confirm-ok').click();
    await expect
      .poll(async () => (await leavesOf(emp)).find((l) => l.id === id)?.status)
      .toBe('CANCELLED');
    await expect(card(page, id).getByTestId('leave-cancel')).toHaveCount(0);
  });

  test('C5. 月曆上／下個月：標題年月正確（含 12 月→隔年 1 月）；今日卡日期不變', async ({
    page,
  }) => {
    const { sup } = await world();
    await uiLogin(page, sup);
    await openLeaves(page);
    await page.getByTestId('tab-schedule').click();
    await page.getByRole('button', { name: /查看完整月曆/ }).click();
    const title = page
      .locator('h2')
      .filter({ hasText: /\d+ 年 \d+ 月/ })
      .first();
    const todayDay = String(new Date().getDate());
    const todayNum = page.locator('div.text-3xl.font-bold.text-blue-600');
    await expect(todayNum).toHaveText(todayDay);
    const parse = async () => {
      const m = (await title.innerText()).match(/(\d+) 年 (\d+) 月/)!;
      return { year: +m[1], month: +m[2] };
    };
    const next = page.getByRole('button', { name: /下個月/ });
    const prev = page.getByRole('button', { name: /上個月/ });
    let cur = await parse();
    // 一路按到 12 月，再按一次必須變成隔年 1 月
    for (let guard = 0; cur.month !== 12 && guard < 13; guard++) {
      const exp = { year: cur.year, month: cur.month + 1 };
      await next.click();
      await expect(title).toContainText(`${exp.year} 年 ${exp.month} 月`);
      cur = exp;
    }
    expect(cur.month).toBe(12);
    await next.click();
    await expect(title).toContainText(`${cur.year + 1} 年 1 月`);
    await expect(todayNum).toHaveText(todayDay);
    await prev.click();
    await expect(title).toContainText(`${cur.year} 年 12 月`);
    await prev.click();
    await expect(title).toContainText(`${cur.year} 年 11 月`);
    await expect(todayNum).toHaveText(todayDay);
  });

  test('C6. 過去月份已批准排休沒有刪除鈕（有調整鈕）；對照未來月份已批准有刪除鈕', async ({
    page,
  }) => {
    const { dept, sup, emp } = await world();
    const emp2 = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工乙' });
    const t = new Date();
    const past = new Date(t.getFullYear(), t.getMonth() - 1, 1);
    insertSchedule({
      user_id: emp.id,
      department_id: dept.id,
      year: past.getFullYear(),
      month: past.getMonth() + 1,
      days: [2, 9],
      status: 'APPROVED',
    });
    await approvedSchedule(sup, emp2, [6, 13]);
    const nm = nextMonth();
    await uiLogin(page, sup);
    await openScheduleReview(page);
    const pastCard = page.getByTestId('schedule-card').filter({ hasText: emp.name });
    const futureCard = page.getByTestId('schedule-card').filter({ hasText: emp2.name });
    await expect(pastCard).toContainText(`${past.getFullYear()} 年 ${past.getMonth() + 1} 月`);
    await expect(pastCard).toContainText('已批准');
    await expect(pastCard.getByRole('button', { name: /調整/ })).toBeVisible();
    await expect(pastCard.getByRole('button', { name: /刪除/ })).toHaveCount(0);
    await expect(futureCard).toContainText(`${nm.year} 年 ${nm.month} 月`);
    await expect(futureCard.getByRole('button', { name: /刪除/ })).toBeVisible();
  });
});
