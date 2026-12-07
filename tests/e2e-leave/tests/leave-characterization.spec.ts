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
  gotoTab,
  openInbox,
  myLeaveRow,
  ymKey,
  call,
  leavesOf,
  REPO,
  TEST_DB,
  TestUser,
} from './helpers';

/**
 * 特徵化測試：記錄假表頁的既有功能行為（A1 改成三分頁後逐條改寫路徑，行為不變）。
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

async function openScheduleReview(page: any, view: 'pending' | 'done' = 'pending') {
  await openLeaves(page);
  await openInbox(page, 'schedule');
  if (view === 'done') await page.getByTestId('inbox-status-done').click();
}

const md = (ymd: string) => `${+ymd.slice(5, 7)}/${+ymd.slice(8, 10)}`;

test.describe('特徵化（既有功能的安全網）', () => {
  test('C1. 規則設定：改每月最多天數／最少在職人數 → 存檔 → 規則小字新數字、重新整理後仍在', async ({
    page,
  }) => {
    const { dept, sup } = await world();
    await uiLogin(page, sup);
    await openLeaves(page);
    await gotoTab(page, 'team');
    // 預設規則 8 天／25 號／3 人
    const line = page.getByTestId('team-rules-line');
    await expect(line).toContainText('每月最多 8 天排休');
    await expect(line).toContainText('建議每月 25 號前提交');

    await page.getByTestId('rules-open').click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('部門排休規則設定');
    const nums = dlg.locator('input[type="number"]'); // 最多天數、截止日、最少在職
    await nums.nth(0).fill('5');
    await nums.nth(2).fill('2');
    await dlg.getByRole('button', { name: '保存規則', exact: true }).click();
    await expect(dlg).toHaveCount(0);

    await expect(line).toContainText('每月最多 5 天排休');
    await expect(line).toContainText('最少 2 人在職');
    // 後端也真的存了
    const rules = (await call('GET', `/schedules/rules/${dept.id}`, sup.token)).json;
    expect(rules.max_days_per_month).toBe(5);
    expect(rules.min_on_duty_staff).toBe(2);

    await page.reload();
    // 重新整理後是否仍登入以現況為準：必要時重新登入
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
    await gotoTab(page, 'team');
    await expect(page.getByTestId('team-rules-line')).toContainText('每月最多 5 天排休');
    await expect(page.getByTestId('team-rules-line')).toContainText('最少 2 人在職');
  });

  test('C2. 主管「調整日期」待審排休：改選日期 → 存檔 → 卡片日期／天數更新，API selected_days 已變', async ({
    page,
  }) => {
    const { sup, emp } = await world();
    await createSchedule(emp, [3, 10, 17]);
    const before = (await schedulesOf(emp))[0];
    await uiLogin(page, sup);
    await openScheduleReview(page);
    const nm = nextMonth();
    const c = page.getByTestId('schedule-card').filter({ hasText: emp.name });
    await expect(c).toHaveAttribute('data-status', 'PENDING');
    await expect(c).toHaveAttribute('data-year-month', ymKey(nm.year, nm.month));
    await expect(c).toContainText('3、10、17 日（共 3 天）');

    await c.getByTestId('card-menu').click();
    await c.getByTestId('menu-adjust').click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toContainText('調整排休');
    // 取消 17、新增 5 與 20
    await dlg.getByRole('button', { name: '17', exact: true }).click();
    await dlg.getByRole('button', { name: '5', exact: true }).click();
    await dlg.getByRole('button', { name: '20', exact: true }).click();
    await dlg.getByRole('button', { name: /保存調整 \(4 天\)/ }).click();
    await expect(dlg).toHaveCount(0);

    await expect(c).toContainText('3、5、10、20 日（共 4 天）');
    const after = (await schedulesOf(emp))[0];
    expect(after.id).toBe(before.id);
    expect(JSON.parse(after.selected_days).sort((a: number, b: number) => a - b)).toEqual([
      3, 5, 10, 20,
    ]);
    expect(after.total_days).toBe(4);
  });

  test('C3. 取消未來月份已批准排休：確認視窗 → 卡片變「已取消」；API 狀態 CANCELLED', async ({
    page,
  }) => {
    const { sup, emp } = await world();
    const sid = await approvedSchedule(sup, emp, [4, 11, 18]);
    await uiLogin(page, sup);
    await openScheduleReview(page, 'done');
    const c = page.getByTestId('schedule-card').filter({ hasText: emp.name });
    await expect(c).toHaveAttribute('data-status', 'APPROVED');
    await expect(c).toContainText('已批准');
    await c.getByTestId('card-menu').click();
    await expect(c.getByTestId('menu-adjust')).toBeVisible();
    await c.getByTestId('menu-delete-schedule').click();
    const confirm = page.getByTestId('confirm-dialog');
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText(`確定要取消 ${emp.name} 的`);
    await expect(confirm).toContainText('排休嗎');
    await page.getByTestId('confirm-ok').click();
    // 卡片不會消失，而是變「已取消」且沒有選單；後端把狀態改成 CANCELLED（不是真刪）
    await expect(c).toHaveAttribute('data-status', 'CANCELLED');
    await expect(c).toContainText('已取消');
    await expect(c).not.toContainText('已批准');
    await expect(c.getByTestId('card-menu')).toHaveCount(0);
    const row = (await schedulesOf(emp)).find((s) => s.id === sid);
    expect(row?.status).toBe('CANCELLED');
  });

  test('C4a. 主管取消員工「已批准、未結束」的請假 → 狀態 CANCELLED', async ({ page }) => {
    const { sup, emp } = await world();
    const w = nextWindow();
    const id = await createLeave(emp, { start: w.start });
    expect((await call('POST', `/leaves/${id}/approve`, sup.token, {})).status).toBeLessThan(300);
    await uiLogin(page, sup);
    await openLeaves(page);
    await openInbox(page, 'leave');
    await page.getByTestId('inbox-status-done').click();
    const c = card(page, id);
    await expect(c).toHaveAttribute('data-status', 'APPROVED');
    await c.getByTestId('card-menu').click();
    await c.getByTestId('leave-cancel-approved').click();
    const confirm = page.getByTestId('confirm-dialog');
    await expect(confirm).toContainText(`確定要取消 ${md(w.start)} 的假嗎？`);
    await page.getByTestId('confirm-ok').click();
    await expect
      .poll(async () => (await leavesOf(emp)).find((l) => l.id === id)?.status)
      .toBe('CANCELLED');
    await expect(card(page, id)).toHaveAttribute('data-status', 'CANCELLED');
    await expect(card(page, id).getByTestId('leave-cancel-approved')).toHaveCount(0);
  });

  test('C4b. 申請人本人取消自己「已批准、未結束」的請假 → 狀態 CANCELLED', async ({ page }) => {
    const { sup, emp } = await world();
    const w = nextWindow();
    const id = await createLeave(emp, { start: w.start });
    expect((await call('POST', `/leaves/${id}/approve`, sup.token, {})).status).toBeLessThan(300);
    await uiLogin(page, emp);
    await openLeaves(page);
    await gotoTab(page, 'mine');
    const r = myLeaveRow(page, id);
    await expect(r).toHaveAttribute('data-status', 'APPROVED');
    await r.getByTestId('leave-cancel-approved').click();
    await expect(page.getByTestId('confirm-dialog')).toContainText(
      `確定要取消 ${md(w.start)} 的假嗎？`
    );
    await page.getByTestId('confirm-ok').click();
    await expect
      .poll(async () => (await leavesOf(emp)).find((l) => l.id === id)?.status)
      .toBe('CANCELLED');
    await expect(myLeaveRow(page, id).getByTestId('leave-cancel-approved')).toHaveCount(0);
  });

  test('C5. 班表上／下個月：標題年月正確（含 12 月→隔年 1 月）；今日摘要不變', async ({ page }) => {
    const { sup } = await world();
    await uiLogin(page, sup);
    await openLeaves(page);
    await gotoTab(page, 'team');
    const title = page.getByTestId('team-month-title');
    const summary = page.getByTestId('team-today-summary');
    await expect(summary).toContainText('今天：在職');
    const summaryText = (await summary.innerText()).trim();
    const parse = async () => {
      const m = (await title.innerText()).match(/(\d+) 年 (\d+) 月/)!;
      return { year: +m[1], month: +m[2] };
    };
    const next = page.getByTestId('team-next');
    const prev = page.getByTestId('team-prev');
    await expect(next).toHaveAttribute('aria-label', '下個月');
    await expect(prev).toHaveAttribute('aria-label', '上個月');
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
    expect((await summary.innerText()).trim()).toBe(summaryText);
    await prev.click();
    await expect(title).toContainText(`${cur.year} 年 12 月`);
    await prev.click();
    await expect(title).toContainText(`${cur.year} 年 11 月`);
    expect((await summary.innerText()).trim()).toBe(summaryText);
  });

  test('C6. 過去月份已批准排休沒有刪除項（有調整項）；對照未來月份已批准有刪除項', async ({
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
    await openScheduleReview(page, 'done');
    const pastCard = page.getByTestId('schedule-card').filter({ hasText: emp.name });
    const futureCard = page.getByTestId('schedule-card').filter({ hasText: emp2.name });
    await expect(pastCard).toHaveAttribute(
      'data-year-month',
      ymKey(past.getFullYear(), past.getMonth() + 1)
    );
    await expect(pastCard).toContainText('已批准');
    await pastCard.getByTestId('card-menu').click();
    await expect(pastCard.getByTestId('menu-adjust')).toBeVisible();
    await expect(pastCard.getByTestId('menu-delete-schedule')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(futureCard).toHaveAttribute('data-year-month', ymKey(nm.year, nm.month));
    await futureCard.getByTestId('card-menu').click();
    await expect(futureCard.getByTestId('menu-delete-schedule')).toBeVisible();
  });
});
