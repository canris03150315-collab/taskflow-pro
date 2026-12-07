import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  createLeave,
  createSchedule,
  schedulesOf,
  leavesOf,
  call,
  uiLogin,
  openLeaves,
  openInbox,
  card,
  nextWindow,
  TestUser,
} from './helpers';

async function makeDept(emps: number, min: number) {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const list: TestUser[] = [];
  for (let i = 1; i <= emps; i++) {
    list.push(await createUser({ role: 'EMPLOYEE', department: dept.id, label: `員工${i}` }));
  }
  const r = await call('PUT', `/schedules/rules/${dept.id}`, sup.token, { min_on_duty_staff: min });
  expect(r.status).toBe(200);
  return { dept, sup, emps: list };
}

const statusOf = async (u: TestUser) => (await leavesOf(u))[0].status;

test.describe('批次批准', () => {
  test('bt1. 三張待審其中一張人力不足 → 鈕顯示 2 → 確認視窗只列兩人 → 兩張 APPROVED、另一張仍 PENDING', async ({
    page,
  }) => {
    // 5 人（主管＋4 員工）、最少在職 4
    const { sup, emps } = await makeDept(4, 4);
    const [e1, e2, e3, e4] = emps;
    const x = nextWindow(1);
    const preId = await createLeave(e4, x); // 已批准，占掉 X 日
    expect((await call('POST', `/leaves/${preId}/approve`, sup.token, {})).status).toBe(200);
    await createLeave(e1, x); // X 日：5 − e4 − e1 = 3 < 4 → 不足
    await createLeave(e2, nextWindow(1));
    await createLeave(e3, nextWindow(1));

    await uiLogin(page, sup);
    await openLeaves(page);
    await openInbox(page, 'leave');
    const btn = page.getByTestId('batch-approve');
    await expect(btn).toBeVisible();
    await expect(btn).toContainText('批准人力足夠的 2 張');

    await btn.click();
    const dlg = page.getByTestId('confirm-dialog');
    await expect(dlg).toContainText(e2.name);
    await expect(dlg).toContainText(e3.name);
    await expect(dlg).not.toContainText(e1.name);
    await page.getByTestId('confirm-ok').click();

    await expect(
      page.getByText('已批准 2 張，略過 0 張（已被處理或人力已變），未成功 0 張')
    ).toBeVisible();
    await expect.poll(() => statusOf(e2)).toBe('APPROVED');
    expect(await statusOf(e3)).toBe('APPROVED');
    expect(await statusOf(e1)).toBe('PENDING');
  });

  test('bt2. 確認前被別人先批准其中一張 → 略過 1、不報錯', async ({ page, guard }) => {
    // 後端對「已非待審」的請假回 400，瀏覽器網路層與 api 層各留一行 console（預期）
    guard.expectError(/status of 400|無法再次操作/);
    const { sup, emps } = await makeDept(4, 3);
    const [e1, e2] = emps;
    const id1 = await createLeave(e1, nextWindow(1));
    await createLeave(e2, nextWindow(1));

    await uiLogin(page, sup);
    await openLeaves(page);
    await openInbox(page, 'leave');
    await expect(page.getByTestId('batch-approve')).toContainText('2 張');
    await page.getByTestId('batch-approve').click();
    await expect(page.getByTestId('confirm-dialog')).toContainText(e1.name);
    // 對話框開著時，另一位審核者先批准了 e1 的單
    expect((await call('POST', `/leaves/${id1}/approve`, sup.token, {})).status).toBe(200);
    await page.getByTestId('confirm-ok').click();

    await expect(
      page.getByText('已批准 1 張，略過 1 張（已被處理或人力已變），未成功 0 張')
    ).toBeVisible();
    expect(await statusOf(e1)).toBe('APPROVED');
    await expect.poll(() => statusOf(e2)).toBe('APPROVED');
  });

  test('bt3. 某張回 500 → 前面已批准、該張與後面未處理、總結寫明', async ({ page, guard }) => {
    const { sup, emps } = await makeDept(5, 3);
    const [e1, e2, e3] = emps;
    await createLeave(e1, nextWindow(1));
    const id2 = await createLeave(e2, nextWindow(1));
    await createLeave(e3, nextWindow(1));
    guard.expectError(/500|boom|批准/);

    await uiLogin(page, sup);
    await openLeaves(page);
    await openInbox(page, 'leave');
    await expect(page.getByTestId('batch-approve')).toContainText('3 張');
    await page.route(`**/api/leaves/${id2}/approve`, (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'boom' }),
      })
    );
    await page.getByTestId('batch-approve').click();
    await page.getByTestId('confirm-ok').click();

    await expect(
      page.getByText(/已批准 1 張，略過 0 張（已被處理或人力已變），未成功 2 張/)
    ).toBeVisible();
    await expect(page.getByText(/其後 1 張未處理/)).toBeVisible();
    expect(await statusOf(e1)).toBe('APPROVED');
    expect(await statusOf(e2)).toBe('PENDING');
    expect(await statusOf(e3)).toBe('PENDING');
  });

  test('bt4. 拿不到名單的審核者（APPROVE_LEAVES 員工）→ 沒有批次鈕', async ({ page }) => {
    const { dept } = await makeDept(3, 2);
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
    await expect(card(page, id)).toBeVisible();
    await expect(card(page, id).getByTestId('staffing-hint')).toHaveAttribute(
      'data-state',
      'unknown'
    );
    await expect(page.getByTestId('batch-approve')).toHaveCount(0);
  });

  test('bt5. 排休也一樣：確認前被別人先批准其中一張 → 略過 1、其餘成功、不報錯', async ({
    page,
    guard,
  }) => {
    // 後端對「已非待審」的排休回 400「只能審核待審的排班」，瀏覽器網路層與 api 層各留一行 console（預期）
    guard.expectError(/status of 400|只能審核待審/);
    const { sup, emps } = await makeDept(4, 3);
    const [e1, e2] = emps;
    await createSchedule(e1, [3]);
    await createSchedule(e2, [10]);
    const s1 = (await schedulesOf(e1))[0];

    await uiLogin(page, sup);
    await openLeaves(page);
    await openInbox(page, 'schedule');
    await expect(page.getByTestId('batch-approve')).toContainText('2 張');
    await page.getByTestId('batch-approve').click();
    await expect(page.getByTestId('confirm-dialog')).toContainText(e1.name);
    expect((await call('POST', `/schedules/${s1.id}/approve`, sup.token, {})).status).toBe(200);
    await page.getByTestId('confirm-ok').click();

    await expect(
      page.getByText('已批准 1 張，略過 1 張（已被處理或人力已變），未成功 0 張')
    ).toBeVisible();
    await expect.poll(async () => (await schedulesOf(e2))[0].status).toBe('APPROVED');
    expect((await schedulesOf(e1))[0].status).toBe('APPROVED');
  });
});
