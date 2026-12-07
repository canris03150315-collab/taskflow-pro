import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  createLeave,
  createSchedule,
  nextMonth,
  dayOffset,
  call,
  uiLogin,
  submitLogin,
  openLeaves,
  gotoTab,
  openInbox,
  myLeaveRow,
  myScheduleRow,
  schedulesOf,
  leavesOf,
  noHorizontalScroll,
} from './helpers';

/** A2 新增案例（MIGRATION.md F3：N23–N32）。 */
async function world() {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  return { dept, sup, emp };
}

const nextMonthDate = (day: number) => {
  const { year, month } = nextMonth();
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
};

const sortedDays = (s: any): number[] =>
  (JSON.parse(s.selected_days) as number[]).sort((a, b) => a - b);

test.describe('A2 新增案例', () => {
  test('N23. 請假「明天、特休」三次點擊送出（我要請假 → 明天 → 送出）', async ({ page }) => {
    const { emp } = await world();
    await uiLogin(page, emp);
    await openLeaves(page);
    await expect(page.getByTestId('tab-mine')).toHaveAttribute('aria-selected', 'true');

    await page.getByTestId('leave-apply-open').click(); // 1
    await expect(page.getByTestId('leave-days')).toHaveValue('—');
    await expect(page.getByTestId('leave-apply-submit')).toBeDisabled();
    await expect(page.getByTestId('leave-type-ANNUAL')).toHaveAttribute('aria-pressed', 'true');
    await page.getByTestId('leave-date-tomorrow').click(); // 2
    await expect(page.getByTestId('leave-days')).toHaveValue('1');
    await page.getByTestId('leave-apply-submit').click(); // 3

    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('my-leave-row')).toHaveCount(1);
    const mine = await leavesOf(emp);
    expect(mine).toHaveLength(1);
    expect(mine[0].leave_type).toBe('ANNUAL');
    expect(mine[0].start_date).toBe(dayOffset(1));
    expect(mine[0].end_date).toBe(dayOffset(1));
  });

  test('N24. 自訂日期：選了開始日，結束日自動帶同一天；天數唯讀自動算', async ({ page }) => {
    const { emp } = await world();
    await uiLogin(page, emp);
    await openLeaves(page);
    await page.getByTestId('leave-apply-open').click();
    await expect(page.getByTestId('leave-start')).toHaveCount(0); // 選「自訂」才出現
    await page.getByTestId('leave-date-custom').click();
    await expect(page.getByTestId('leave-days')).toHaveAttribute('readonly', '');

    const s = dayOffset(30);
    await page.getByTestId('leave-start').fill(s);
    await expect(page.getByTestId('leave-end')).toHaveValue(s);
    await expect(page.getByTestId('leave-days')).toHaveValue('1');
    await page.getByTestId('leave-end').fill(dayOffset(32));
    await expect(page.getByTestId('leave-days')).toHaveValue('3');
    // 開始日改到比結束日晚 → 結束日跟著走
    await page.getByTestId('leave-start').fill(dayOffset(40));
    await expect(page.getByTestId('leave-end')).toHaveValue(dayOffset(40));
    await expect(page.getByTestId('leave-days')).toHaveValue('1');
    // 沒選日期：天數顯示「—」、送出鈕 disabled
    await page.getByTestId('leave-date-today').click();
    await page.getByTestId('leave-date-custom').click();
    await expect(page.getByTestId('leave-days')).toHaveValue('—');
    await expect(page.getByTestId('leave-apply-submit')).toBeDisabled();
  });

  test('N25. 選日面板：本人已請假的日子灰掉、標「已請假」、不可選', async ({ page }) => {
    const { emp } = await world();
    await createLeave(emp, { start: nextMonthDate(15) });
    await uiLogin(page, emp);
    await openLeaves(page);
    await page.getByTestId('schedule-open').click();
    const d15 = page.getByTestId('day-15');
    await expect(d15).toBeDisabled();
    await expect(d15).toContainText('已請假');
    await expect(page.getByTestId('day-14')).toBeEnabled();
    await page.getByTestId('day-14').click();
    await expect(page.getByTestId('schedule-picked-count')).toHaveText('已選 1／上限 8 天');
    // 切到下下個月：那個月沒有請假，15 號可選；回來後仍是灰的
    await page.getByTestId('schedule-month-next').click();
    await expect(page.getByTestId('schedule-picked-count')).toHaveText('已選 0／上限 8 天');
    await expect(page.getByTestId('day-15')).toBeEnabled();
    await page.getByTestId('schedule-month-prev').click();
    await expect(page.getByTestId('day-15')).toBeDisabled();
  });

  test('N26. 待審排休「修改」：帶入原日子，按送出才撤回舊單並送新單', async ({ page }) => {
    const { emp } = await world();
    await createSchedule(emp, [3, 10]);
    const old = (await schedulesOf(emp))[0];
    await uiLogin(page, emp);
    await openLeaves(page);
    await myScheduleRow(page, old.id).getByTestId('schedule-edit').click();
    await expect(page.getByRole('dialog')).toContainText('修改排休');
    await expect(page.getByTestId('day-3')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('day-10')).toHaveAttribute('aria-pressed', 'true');
    // 還沒按送出：舊單仍在
    expect((await schedulesOf(emp)).map((s: any) => s.id)).toEqual([old.id]);
    await page.getByTestId('day-10').click();
    await page.getByTestId('day-17').click();
    await page.getByTestId('schedule-submit').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await expect(page.getByTestId('my-schedule-row')).toHaveCount(1);
    await expect(page.getByTestId('my-schedule-row')).toContainText('3、17 日');
    const now = await schedulesOf(emp);
    expect(now).toHaveLength(1);
    expect(now[0].id).not.toBe(old.id);
    expect(now[0].status).toBe('PENDING');
    expect(sortedDays(now[0])).toEqual([3, 17]);
  });

  test('N27. 「修改」時舊單剛被主管批准：顯示訊息、不送新單、不留半套狀態', async ({
    page,
    guard,
  }) => {
    guard.expectError(/status of (400|403|404|409)|撤回舊單失敗/);
    const { sup, emp } = await world();
    await createSchedule(emp, [3, 10]);
    const old = (await schedulesOf(emp))[0];
    await uiLogin(page, emp);
    await openLeaves(page);
    await myScheduleRow(page, old.id).getByTestId('schedule-edit').click();
    await page.getByTestId('day-17').click();
    // 另一方（主管）先動作
    expect((await call('POST', `/schedules/${old.id}/approve`, sup.token, {})).status).toBeLessThan(
      300
    );
    await page.getByTestId('schedule-submit').click();
    await expect(page.getByTestId('sheet-error')).toContainText('這張單剛被主管處理了');
    await expect(page.getByTestId('schedule-submit')).toBeDisabled();
    // 沒有半套狀態：只有原本那張（已批准、日子沒變），沒有新單
    const now = await schedulesOf(emp);
    expect(now).toHaveLength(1);
    expect(now[0].id).toBe(old.id);
    expect(now[0].status).toBe('APPROVED');
    expect(sortedDays(now[0])).toEqual([3, 10]);
    await page.getByTestId('sheet-close').click();
    await expect(myScheduleRow(page, old.id)).toHaveAttribute('data-status', 'APPROVED');
  });

  test('N28. 「修改後重送」：帶入原日子、剔除本人已請假的日子並說明', async ({ page }) => {
    const { sup, emp } = await world();
    await createSchedule(emp, [3, 10, 17]);
    const old = (await schedulesOf(emp))[0];
    await call('POST', `/schedules/${old.id}/reject`, sup.token, { review_notes: '人手不足' });
    const { month } = nextMonth();
    await createLeave(emp, { start: nextMonthDate(10) });

    await uiLogin(page, emp);
    await openLeaves(page);
    const row = myScheduleRow(page, old.id);
    await expect(row).toHaveAttribute('data-status', 'REJECTED');
    // 摘要卡的按鈕與列尾「修改後重送」同一個行為
    const cardBtn = page.getByTestId('schedule-summary-card').getByTestId('schedule-open');
    await expect(cardBtn).toHaveText('修改後重送');
    await cardBtn.click();
    await expect(page.getByTestId('day-3')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('day-10')).toBeDisabled();
    await expect(page.getByTestId('day-removed-notice')).toBeVisible();
    await page.getByTestId('sheet-close').click();
    await row.getByTestId('schedule-resubmit').click();
    await expect(page.getByTestId('day-3')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('day-17')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('day-10')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('day-10')).toBeDisabled();
    await expect(page.getByTestId('day-removed-notice')).toContainText(
      `${month}/10 已請假，已自動移除`
    );
    await page.getByTestId('schedule-submit').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const pend = (await schedulesOf(emp)).filter((s: any) => s.status === 'PENDING');
    expect(pend).toHaveLength(1);
    expect(sortedDays(pend[0])).toEqual([3, 17]);
  });

  test('N29a. 「修改」送新單失敗（POST 500）：面板不關、日子保留；再按一次只送新單', async ({
    page,
    guard,
  }) => {
    guard.expectError(/status of 500|提交失敗|Request failed: POST [/]schedules/);
    const { emp } = await world();
    await createSchedule(emp, [3, 10]);
    const old = (await schedulesOf(emp))[0];
    await uiLogin(page, emp);
    await openLeaves(page);
    await myScheduleRow(page, old.id).getByTestId('schedule-edit').click();
    await page.getByTestId('day-17').click();

    await page.route(/\/api\/schedules$/, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: '伺服器暫時失敗' }),
      });
    });
    await page.getByTestId('schedule-submit').click();
    await expect(page.getByTestId('sheet-error')).toContainText('原申請已撤回，請再按一次送出');
    await expect(page.getByRole('dialog')).toBeVisible();
    for (const d of ['3', '10', '17'])
      await expect(page.getByTestId(`day-${d}`)).toHaveAttribute('aria-pressed', 'true');
    expect(await schedulesOf(emp)).toHaveLength(0); // 舊單已撤回、新單沒送成

    await page.unroute(/\/api\/schedules$/);
    await page.getByTestId('schedule-submit').click(); // 這次只送新單，不會再撤回
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const now = await schedulesOf(emp);
    expect(now).toHaveLength(1);
    expect(now[0].status).toBe('PENDING');
    expect(sortedDays(now[0])).toEqual([3, 10, 17]);
  });

  test('N29b. 「修改後重送」送新單失敗（POST 500）：面板不關、日子保留、顯示錯誤', async ({
    page,
    guard,
  }) => {
    guard.expectError(/status of 500|提交失敗|Request failed: POST [/]schedules/);
    const { sup, emp } = await world();
    await createSchedule(emp, [4, 11]);
    const old = (await schedulesOf(emp))[0];
    await call('POST', `/schedules/${old.id}/reject`, sup.token, { review_notes: '不行' });
    await uiLogin(page, emp);
    await openLeaves(page);
    await myScheduleRow(page, old.id).getByTestId('schedule-resubmit').click();
    await page.route(/\/api\/schedules$/, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: '伺服器暫時失敗' }),
      });
    });
    await page.getByTestId('schedule-submit').click();
    await expect(page.getByTestId('sheet-error')).toContainText('伺服器暫時失敗');
    await expect(page.getByRole('dialog')).toBeVisible();
    for (const d of ['4', '11'])
      await expect(page.getByTestId(`day-${d}`)).toHaveAttribute('aria-pressed', 'true');
    expect((await schedulesOf(emp)).map((s: any) => s.status)).toEqual(['REJECTED']);
  });

  test('N30. BottomSheet：Esc 與點背景關閉、焦點回到原按鈕、焦點鎖定、鎖背景捲動', async ({
    page,
  }) => {
    const { emp } = await world();
    await uiLogin(page, emp);
    await openLeaves(page);
    const opener = page.getByTestId('leave-apply-open');
    await opener.focus();
    await opener.click();
    const dlg = page.getByRole('dialog');
    await expect(dlg).toBeVisible();
    await expect(dlg).toHaveAttribute('aria-modal', 'true');
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden');

    // Tab 繞一圈都不會跑出面板
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(
        true
      );
    }
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Shift+Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(
        true
      );
    }

    await page.keyboard.press('Escape');
    await expect(dlg).toHaveCount(0);
    await expect(opener).toBeFocused();
    expect(await page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');

    // 點背景關閉
    await opener.click();
    await expect(dlg).toBeVisible();
    await page.getByTestId('sheet-backdrop').click({ position: { x: 5, y: 5 } });
    await expect(dlg).toHaveCount(0);
    await expect(opener).toBeFocused();

    // 右上角關閉鈕
    await page.getByTestId('schedule-open').click();
    await expect(dlg).toBeVisible();
    await page.getByTestId('sheet-close').click();
    await expect(dlg).toHaveCount(0);
    await expect(page.getByTestId('schedule-open')).toBeFocused();
  });

  test('N31. 375px：面板按鈕不被底部導覽遮住、主要按鈕 ≥44px、無橫向捲動', async ({ newCtx }) => {
    const { emp } = await world();
    const { page } = await newCtx({
      viewport: { width: 375, height: 667 },
      isMobile: true,
      hasTouch: true,
    });
    await page.goto('/');
    await submitLogin(page, emp.username, emp.password, true);
    await page.locator('header button.md\\:hidden').first().click();
    await page.getByTestId('nav-leaves').click();
    await gotoTab(page, 'mine');

    const checkBig = async (ids: string[]) => {
      for (const id of ids) {
        const box = await page.getByTestId(id).first().boundingBox();
        expect(box, `${id} 應該看得到`).not.toBeNull();
        expect(box!.height, `${id} 高度`).toBeGreaterThanOrEqual(43.5);
        expect(box!.width, `${id} 寬度`).toBeGreaterThanOrEqual(43.5);
      }
    };
    // 點得到＝按鈕中心點最上層就是它自己（沒有被底部導覽或浮動鈕蓋住）
    const topmostIsSelf = (id: string) =>
      page.getByTestId(id).evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return !!hit && (hit === el || el.contains(hit));
      });

    await page.getByTestId('leave-apply-open').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await checkBig([
      'sheet-close',
      'leave-type-ANNUAL',
      'leave-type-SICK',
      'leave-type-PERSONAL',
      'leave-date-today',
      'leave-date-tomorrow',
      'leave-date-custom',
      'leave-apply-submit',
    ]);
    await expect(page.getByTestId('leave-apply-submit')).toBeInViewport({ ratio: 1 });
    expect(await topmostIsSelf('leave-apply-submit')).toBe(true);
    await page.getByTestId('leave-date-custom').click();
    await noHorizontalScroll(page);
    await page.getByTestId('sheet-close').click();

    await page.getByTestId('schedule-open').click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await checkBig([
      'day-1',
      'day-15',
      'schedule-month-prev',
      'schedule-month-next',
      'schedule-submit',
    ]);
    await expect(page.getByTestId('schedule-submit')).toBeInViewport({ ratio: 1 });
    expect(await topmostIsSelf('schedule-submit')).toBe(true);
    await noHorizontalScroll(page);
  });

  test('N32. 收件匣：DEPT 範圍不重複顯示分組標題；排休卡 ≥640px 才有迷你月曆條', async ({
    page,
    newCtx,
  }) => {
    const { sup, emp } = await world();
    await createSchedule(emp, [3, 10]);
    await uiLogin(page, sup);
    await openLeaves(page);
    await expect(page.getByTestId('tab-review')).toHaveAttribute('aria-selected', 'true');
    await openInbox(page, 'schedule');
    const c = page.getByTestId('schedule-card').filter({ hasText: emp.name });
    await expect(c).toBeVisible();
    await expect(page.getByRole('tabpanel').locator('h2')).toHaveCount(0);
    await expect(c.getByTestId('mini-calendar')).toBeVisible();
    await expect(c.getByTestId('mini-calendar').locator('span')).not.toHaveCount(0);

    const { page: mp } = await newCtx({ viewport: { width: 375, height: 800 } });
    await mp.goto('/');
    await submitLogin(mp, sup.username, sup.password, true);
    await mp.locator('header button.md\\:hidden').first().click();
    await mp.getByTestId('nav-leaves').click();
    await expect(mp.getByTestId('schedule-card')).toBeVisible();
    await expect(mp.getByTestId('mini-calendar')).toBeHidden();
  });
});
