import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  createLeave,
  createSchedule,
  insertLegacyLeave,
  nextMonth,
  nextWindow,
  dayOffset,
  call,
  uiLogin,
  submitLogin,
  openLeaves,
  gotoTab,
  openInbox,
  card,
  myLeaveRow,
  myScheduleRow,
  schedulesOf,
  noHorizontalScroll,
} from './helpers';

/** A1 新增案例（MIGRATION.md C 節 N 系列）。 */
async function world() {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  return { dept, sup, emp };
}

const bodyText = (page: any) => page.locator('body').innerText() as Promise<string>;

test.describe('A1 新增案例', () => {
  test('N1. 預設分頁：審核者且有待審 → 直接落在「待我審核」', async ({ page }) => {
    const { sup, emp } = await world();
    await createLeave(emp, { start: nextWindow().start });
    await uiLogin(page, sup);
    await openLeaves(page);
    await expect(page.getByTestId('tab-review')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('tab-mine')).toHaveAttribute('aria-selected', 'false');
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (1)');
  });

  test('N2. 預設分頁：一般員工、與只有自己待審單的審核者 → 落在「我的假」', async ({
    page,
    newCtx,
  }) => {
    const { sup, emp } = await world();
    await uiLogin(page, emp);
    await openLeaves(page);
    await expect(page.getByTestId('tab-mine')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('tab-review')).toHaveCount(0); // 員工沒有收件匣

    await createLeave(sup, { start: nextWindow().start }); // 主管自己的單不計待審
    const { page: sp } = await newCtx();
    await uiLogin(sp, sup);
    await openLeaves(sp);
    await expect(sp.getByTestId('tab-mine')).toHaveAttribute('aria-selected', 'true');
    await expect(sp.getByTestId('tab-review')).not.toContainText('(');
  });

  test('N5. 收件匣類型籤 all／leave／schedule；假別篩選只在「請假」；ALL 範圍才有 dept-select 與搜尋', async ({
    page,
    newCtx,
  }) => {
    const { dept, sup, emp } = await world();
    const lid = await createLeave(emp, { start: nextWindow().start });
    await createSchedule(emp, [3, 10]);
    await uiLogin(page, sup);
    await openLeaves(page);
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (2)');
    await page.getByTestId('inbox-filter-all').click();
    await expect(page.getByTestId('leave-card')).toHaveCount(1);
    await expect(page.getByTestId('schedule-card')).toHaveCount(1);
    await page.getByTestId('inbox-filter-leave').click();
    await expect(card(page, lid)).toBeVisible();
    await expect(page.getByTestId('schedule-card')).toHaveCount(0);
    await expect(page.getByTestId('inbox-leave-type')).toBeVisible();
    await page.getByTestId('inbox-filter-schedule').click();
    await expect(page.getByTestId('schedule-card')).toHaveCount(1);
    await expect(page.getByTestId('leave-card')).toHaveCount(0);
    await expect(page.getByTestId('inbox-leave-type')).toHaveCount(0);
    // 部門主管（DEPT）沒有部門下拉與搜尋
    await expect(page.getByTestId('dept-select')).toHaveCount(0);
    await expect(page.getByTestId('inbox-search')).toHaveCount(0);

    const boss = await createUser({ role: 'BOSS', department: dept.id, label: '老闆' });
    const { page: bp } = await newCtx();
    await uiLogin(bp, boss);
    await openLeaves(bp);
    await gotoTab(bp, 'review');
    await expect(bp.getByTestId('dept-select')).toBeVisible();
    await expect(bp.getByTestId('dept-select')).toHaveValue('all'); // 收件匣預設「全部」
    await expect(bp.getByTestId('inbox-search')).toBeVisible();
  });

  test('N6. 待審｜已處理：批准後卡片留在待審、切換後才離開；已處理一次 30 筆＋載入更多', async ({
    page,
  }) => {
    const { dept, sup, emp } = await world();
    const id = await createLeave(emp, { start: nextWindow().start });
    await uiLogin(page, sup);
    await openLeaves(page);
    await expect(page.getByTestId('inbox-status-pending')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('inbox-status-done').click();
    await expect(card(page, id)).toHaveCount(0);
    await expect(page.getByTestId('inbox-empty')).toBeVisible();
    await page.getByTestId('inbox-status-pending').click();
    await card(page, id).getByTestId('leave-approve').click();
    await expect(card(page, id)).toHaveAttribute('data-status', 'APPROVED'); // 留在原位
    await page.getByTestId('inbox-status-done').click();
    await expect(card(page, id)).toHaveAttribute('data-status', 'APPROVED');
    await page.getByTestId('inbox-status-pending').click();
    await expect(card(page, id)).toHaveCount(0); // 切換後才離開待審

    // 再塞 30 筆已批准（共 31 筆已處理）
    for (let i = 0; i < 30; i++)
      insertLegacyLeave({
        user_id: emp.id,
        department_id: dept.id,
        leave_type: 'ANNUAL',
        start_date: dayOffset(100 + i),
        status: 'APPROVED',
      });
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
    await gotoTab(page, 'review');
    await page.getByTestId('inbox-status-done').click();
    await expect(page.getByTestId('leave-card')).toHaveCount(30);
    await page.getByTestId('inbox-load-more').click();
    await expect(page.getByTestId('leave-card')).toHaveCount(31);
    await expect(page.getByTestId('inbox-load-more')).toHaveCount(0);
  });

  test('N7. 主管審一張請假＋一張排休不需切換分頁', async ({ page }) => {
    const { sup, emp } = await world();
    const lid = await createLeave(emp, { start: nextWindow().start });
    await createSchedule(emp, [3, 10]);
    await uiLogin(page, sup);
    await openLeaves(page);
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (2)');
    const stay = async () => {
      await expect(page.getByTestId('tab-review')).toHaveAttribute('aria-selected', 'true');
      await expect(page.getByTestId('tab-mine')).toHaveAttribute('aria-selected', 'false');
    };
    await stay();
    await card(page, lid).getByTestId('leave-approve').click();
    await expect(card(page, lid)).toHaveAttribute('data-status', 'APPROVED');
    await stay();
    await expect(page.getByTestId('tab-review')).toContainText('待我審核 (1)');
    await page.getByTestId('schedule-card').getByTestId('schedule-approve').click();
    await expect(page.getByTestId('schedule-card')).toHaveAttribute('data-status', 'APPROVED');
    await stay();
    await expect(page.getByTestId('tab-review')).not.toContainText('(');
  });

  test('N8. 我的紀錄：請假與排休合排、未來在上，過去的收進「較早的紀錄」', async ({ page }) => {
    const { dept, sup, emp } = await world();
    const nm = nextMonth();
    await createSchedule(emp, [3, 10]); // 排序鍵＝下個月 1 日
    const farLeave = await createLeave(emp, { start: dayOffset(100) }); // 一定在下個月 1 日之後
    const pastLeave = insertLegacyLeave({
      user_id: emp.id,
      department_id: dept.id,
      leave_type: 'PERSONAL',
      start_date: dayOffset(-10),
      status: 'APPROVED',
    });
    void sup;
    await uiLogin(page, emp);
    await openLeaves(page);
    await gotoTab(page, 'mine');
    const order = () =>
      page
        .locator('[data-testid="my-leave-row"], [data-testid="my-schedule-row"]')
        .evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
    expect(await order()).toEqual(['my-schedule-row', 'my-leave-row']);
    await expect(myLeaveRow(page, farLeave)).toBeVisible();
    await expect(myLeaveRow(page, pastLeave)).toHaveCount(0);
    await expect(page.getByTestId('my-schedule-row')).toHaveAttribute(
      'data-year-month',
      `${nm.year}-${String(nm.month).padStart(2, '0')}`
    );
    await expect(page.getByTestId('my-schedule-row')).toContainText('3、10 日（共 2 天）');
    await page.getByTestId('earlier-records').click();
    await expect(myLeaveRow(page, pastLeave)).toBeVisible();
  });

  test('N9. 列尾動作語意：待審請假→撤回；已批准請假→取消這張假；待審排休→撤回', async ({
    page,
  }) => {
    const { sup, emp } = await world();
    const pending = await createLeave(emp, { start: nextWindow().start });
    const approved = await createLeave(emp, { start: nextWindow().start });
    expect((await call('POST', `/leaves/${approved}/approve`, sup.token, {})).status).toBeLessThan(
      300
    );
    await createSchedule(emp, [3]);
    const sid = (await schedulesOf(emp))[0].id;
    await uiLogin(page, emp);
    await openLeaves(page);
    await gotoTab(page, 'mine');
    await expect(myLeaveRow(page, pending).getByTestId('leave-withdraw')).toHaveText('撤回');
    await expect(myLeaveRow(page, pending).getByTestId('leave-cancel-approved')).toHaveCount(0);
    await expect(myLeaveRow(page, approved).getByTestId('leave-cancel-approved')).toHaveText(
      '取消這張假'
    );
    await expect(myLeaveRow(page, approved).getByTestId('leave-withdraw')).toHaveCount(0);
    await expect(myScheduleRow(page, sid).getByTestId('schedule-withdraw')).toHaveText('撤回');
    // 撤回待審請假
    await myLeaveRow(page, pending).getByTestId('leave-withdraw').click();
    await expect(page.getByTestId('confirm-dialog')).toContainText('撤回');
    await page.getByTestId('confirm-ok').click();
    await expect(myLeaveRow(page, pending).getByTestId('leave-withdraw')).toHaveCount(0);
  });

  test('N10. 已批准排休：沒有按鈕，只有小字「已批准的排休要調整請找主管」', async ({ page }) => {
    const { sup, emp } = await world();
    await createSchedule(emp, [4, 11]);
    const sid = (await schedulesOf(emp))[0].id;
    expect((await call('POST', `/schedules/${sid}/approve`, sup.token, {})).status).toBeLessThan(
      300
    );
    await uiLogin(page, emp);
    await openLeaves(page);
    await gotoTab(page, 'mine');
    const row = myScheduleRow(page, sid);
    await expect(row).toHaveAttribute('data-status', 'APPROVED');
    await expect(row.getByRole('button')).toHaveCount(0);
    await expect(row).toContainText('已批准的排休要調整請找主管');
  });

  test('N15. 審核者自己的待審單只在「我的假」；老闆例外：兩處都有', async ({ page, newCtx }) => {
    const { dept, sup } = await world();
    const lid = await createLeave(sup, { start: nextWindow().start });
    await createSchedule(sup, [5]);
    const sid = (await schedulesOf(sup))[0].id;
    await uiLogin(page, sup);
    await openLeaves(page);
    await gotoTab(page, 'mine');
    await expect(myLeaveRow(page, lid)).toContainText('需由上一層主管審核');
    await expect(myScheduleRow(page, sid)).toContainText('需由上一層主管審核');
    await gotoTab(page, 'review');
    await expect(page.getByTestId('tab-review')).not.toContainText('(');
    await expect(card(page, lid)).toHaveCount(0);
    await page.getByTestId('inbox-filter-schedule').click();
    await expect(page.getByTestId('schedule-card')).toHaveCount(0);

    // 老闆自己的待審單：同時在「我的假」與收件匣（可自審）
    const boss = await createUser({ role: 'BOSS', department: dept.id, label: '老闆' });
    const bl = await createLeave(boss, { start: nextWindow().start });
    const { page: bp } = await newCtx();
    await uiLogin(bp, boss);
    await openLeaves(bp);
    await gotoTab(bp, 'mine');
    await expect(myLeaveRow(bp, bl)).toBeVisible();
    await expect(myLeaveRow(bp, bl)).not.toContainText('需由上一層主管審核');
    await gotoTab(bp, 'review');
    await expect(card(bp, bl)).toBeVisible();
    await expect(card(bp, bl).getByTestId('leave-approve')).toBeVisible();
  });

  test('N16. 名詞統一：沒有「排班／排假」，有「排休／請假」；頁名仍是假表管理', async ({
    page,
  }) => {
    const { sup, emp } = await world();
    await createLeave(emp, { start: nextWindow().start });
    await createSchedule(emp, [3]);
    await uiLogin(page, sup);
    await openLeaves(page);
    const all: string[] = [];
    for (const tab of ['review', 'mine', 'team'] as const) {
      await gotoTab(page, tab);
      all.push(await bodyText(page));
    }
    await gotoTab(page, 'mine');
    await page.getByTestId('schedule-open').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    all.push(await bodyText(page));
    await page.keyboard.press('Escape');
    const text = all.join('\n');
    for (const old of ['排班', '排假', '月度排班', '提交排班'])
      expect(text, `不應出現「${old}」`).not.toContain(old);
    expect(text).toContain('排休');
    expect(text).toContain('請假');
    await expect(page.locator('h1')).toHaveText('假表管理');
  });

  test('N17. 請假「行事曆／開發中」佔位已刪', async ({ page }) => {
    const { sup, emp } = await world();
    await createLeave(emp, { start: nextWindow().start });
    await uiLogin(page, sup);
    await openLeaves(page);
    for (const tab of ['review', 'mine', 'team'] as const) {
      await gotoTab(page, tab);
      const t = await bodyText(page);
      expect(t).not.toContain('行事曆');
      expect(t).not.toContain('開發中');
    }
  });

  test('N19. 舊 CONFLICT 單在「我的假」顯示「與其他假重疊，待主管決定」', async ({ page }) => {
    const { dept, emp } = await world();
    const id = insertLegacyLeave({
      user_id: emp.id,
      department_id: dept.id,
      leave_type: 'ANNUAL',
      start_date: nextWindow().start,
      status: 'CONFLICT',
      has_conflict: 1,
    });
    await uiLogin(page, emp);
    await openLeaves(page);
    await gotoTab(page, 'mine');
    const row = myLeaveRow(page, id);
    await expect(row).toHaveAttribute('data-status', 'CONFLICT');
    await expect(row.getByTestId('status-chip')).toContainText('有重疊');
    await expect(row).toContainText('與其他假重疊，待主管決定');
  });

  test('N20. 分頁可及性：tablist／tab／aria-selected／tabpanel，鍵盤 Enter 可切換', async ({
    page,
  }) => {
    const { sup, emp } = await world();
    await createLeave(emp, { start: nextWindow().start });
    await uiLogin(page, sup);
    await openLeaves(page);
    await expect(page.getByRole('tablist')).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(3);
    await expect(page.getByRole('tab', { selected: true })).toHaveCount(1);
    await expect(page.getByRole('tabpanel')).toBeVisible();
    await page.getByTestId('tab-team').focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('tab-team')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('tab-review')).toHaveAttribute('aria-selected', 'false');
  });

  test('N21. 手機 375：三個分頁籤都在畫面內、≥44px、沒有橫向捲動', async ({ newCtx }) => {
    const { sup, emp } = await world();
    await createLeave(emp, { start: nextWindow().start });
    await createSchedule(emp, [3, 10]);
    const { page } = await newCtx({
      viewport: { width: 375, height: 812 },
      isMobile: true,
      hasTouch: true,
    });
    await page.goto('/');
    await submitLogin(page, sup.username, sup.password, true);
    await openLeaves(page, true);
    for (const tab of ['mine', 'review', 'team'] as const) {
      const t = page.getByTestId(`tab-${tab}`);
      await expect(t).toBeInViewport();
      const box = (await t.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(43.5);
      await t.tap();
      await expect(t).toHaveAttribute('aria-selected', 'true');
      await noHorizontalScroll(page);
    }
    // 收件匣上的主要按鈕 ≥44px
    await gotoTab(page, 'review');
    for (const id of ['leave-approve']) {
      const b = page.getByTestId(id).first();
      if (await b.count()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    }
  });

  test('N22. 部門班表：員工也能進；ALL 範圍的 dept-select 預設自己的部門', async ({
    page,
    newCtx,
  }) => {
    const { dept, emp } = await world();
    await uiLogin(page, emp);
    await openLeaves(page);
    await gotoTab(page, 'team');
    await expect(page.getByTestId('team-month-title')).toBeVisible();
    await expect(page.getByTestId('dept-select')).toHaveCount(0);

    const boss = await createUser({ role: 'BOSS', department: dept.id, label: '老闆' });
    const { page: bp } = await newCtx();
    await uiLogin(bp, boss);
    await openLeaves(bp);
    await gotoTab(bp, 'team');
    await expect(bp.getByTestId('dept-select')).toHaveValue(dept.id);
  });
});
