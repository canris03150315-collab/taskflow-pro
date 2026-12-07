import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  createLeave,
  createSchedule,
  schedulesOf,
  scheduleCard,
  call,
  uiLogin,
  openLeaves,
  openInbox,
  card,
  nextWindow,
} from './helpers';

const md = (ymd: string) => `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`;

test.describe('審核卡片：批准後人力', () => {
  test('st1. 2 人部門、最少在職預設 3 → unmeasurable，批准鈕仍可點', async ({ page }) => {
    const dept = await createDept();
    const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    const id = await createLeave(emp, nextWindow(1));
    await createSchedule(emp, [3, 10]);
    const sch = (await schedulesOf(emp))[0];

    await uiLogin(page, sup);
    await openLeaves(page);
    await openInbox(page, 'leave');
    const hint = card(page, id).getByTestId('staffing-hint');
    await expect(hint).toHaveAttribute('data-state', 'unmeasurable');
    await expect(hint).toContainText('本部門 2 人、規則要求最少 3 人，無法計算名額');
    await expect(card(page, id).getByTestId('leave-approve')).toBeEnabled();
    // 排休卡也有同一行提示
    await openInbox(page, 'schedule');
    await expect(scheduleCard(page, sch.id).getByTestId('staffing-hint')).toHaveAttribute(
      'data-state',
      'unmeasurable'
    );
  });

  test('st2. 5 人部門、最少在職 4：同日已有人批准 → short 並列出日期；其他日子 → ok；批准後提示消失', async ({
    page,
  }) => {
    const dept = await createDept();
    const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
    const e1 = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工1' });
    const e2 = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工2' });
    const e3 = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工3' });
    await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工4' });
    const r = await call('PUT', `/schedules/rules/${dept.id}`, sup.token, {
      min_on_duty_staff: 4,
    });
    expect(r.status).toBe(200);

    const same = nextWindow(1);
    const other = nextWindow(1);
    const approvedId = await createLeave(e1, same);
    expect((await call('POST', `/leaves/${approvedId}/approve`, sup.token, {})).status).toBe(200);
    const shortId = await createLeave(e2, same); // 與 e1 同日：5 − e1 − e2 = 3 < 4
    const okId = await createLeave(e3, other); // 5 − e3 = 4，剛好足夠

    await uiLogin(page, sup);
    await openLeaves(page);
    await openInbox(page, 'leave');
    const shortHint = card(page, shortId).getByTestId('staffing-hint');
    await expect(shortHint).toHaveAttribute('data-state', 'short');
    await expect(shortHint).toContainText(md(same.start));
    await expect(shortHint).toContainText('只剩 3 人（需 4 人）');
    const okHint = card(page, okId).getByTestId('staffing-hint');
    await expect(okHint).toHaveAttribute('data-state', 'ok');
    await expect(okHint).toContainText('批准後人力足夠');
    // short 只是提示，批准鈕仍可點
    await expect(card(page, shortId).getByTestId('leave-approve')).toBeEnabled();

    // 批准後該卡不再顯示提示；已處理檢視也不顯示
    await card(page, okId).getByTestId('leave-approve').click();
    await expect(card(page, okId)).toHaveAttribute('data-status', 'APPROVED');
    await expect(card(page, okId).getByTestId('staffing-hint')).toHaveCount(0);
    await page.getByTestId('inbox-status-done').click();
    await expect(page.getByTestId('staffing-hint')).toHaveCount(0);
  });

  test('st3. 只有 APPROVE_LEAVES 權限的員工（拿不到 /api/users）→ 一律 unknown', async ({
    page,
  }) => {
    const dept = await createDept();
    const reviewer = await createUser({
      role: 'EMPLOYEE',
      department: dept.id,
      label: '代審員工',
      permissions: ['APPROVE_LEAVES'],
    });
    const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
    const id = await createLeave(emp, nextWindow(1));

    await uiLogin(page, reviewer);
    await openLeaves(page);
    await openInbox(page, 'leave');
    const hint = card(page, id).getByTestId('staffing-hint');
    await expect(hint).toHaveAttribute('data-state', 'unknown');
    await expect(hint).toContainText('無法計算人力');
  });
});
