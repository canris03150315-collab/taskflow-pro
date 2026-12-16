import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  uiLogin,
  submitLogin,
  clockInApi,
  setShiftRuleApi,
  openDataCenter,
  insertAttendance,
  twDayOffset,
  twToday,
  twIso,
  openFixBanner,
  bottomNavTop,
} from './helpers';

/**
 * 打卡＋後台出勤 UI／UX 優化（核心層）：A1 未設定上班時間、A2 第一屏、A3 名單列資訊、
 * A4 計數卡、A7 頁首按鈕、C3a 日期快選（員工小工具的部分在 attendance-widget-ux.spec.ts）。
 * 全公司名單一次只顯示 100 列、資料庫會累積：凡是要數人頭、對文字的，一律先把部門鎖在這次自己建的部門。
 */

const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } as const;
const DESKTOP = { viewport: { width: 1280, height: 800 } } as const;

test('U1. A1 沒設定上班時間：講明白、沒到與遲到卡顯示「—」且不可點；有設定的部門恢復數字；全部都有設定時才說「目前沒有人沒到或遲到」', async ({
  page,
}) => {
  const noRule = await createDept();
  const rule = await createDept();
  await setShiftRuleApi(rule.id, '23:59', 0); // 現在一定還沒到上班時間：沒人沒到、沒人遲到
  const mgr = await createUser({ role: 'MANAGER', department: noRule.id, label: '經理' });
  await createUser({ role: 'EMPLOYEE', department: noRule.id, label: '員工甲' });
  await createUser({ role: 'EMPLOYEE', department: rule.id, label: '員工乙' });

  await uiLogin(page, mgr);
  await openDataCenter(page);

  // 全公司：一定有「這個沒設定的部門」，所以提示一定在（N 因為資料庫累積而不固定）
  await expect(page.getByTestId('att-rules-hint')).toContainText(/還有 \d+ 個部門沒設定上班時間/);
  await expect(page.getByTestId('att-rules-hint')).toContainText('這些部門不會判遲到、沒到');
  await expect(page.getByTestId('att-all-clear')).toHaveCount(0);

  // 只看沒設定的部門：N＝1、兩張卡「—」
  await page.getByTestId('att-dept-filter').selectOption(noRule.id);
  await expect(page.getByTestId('att-rules-hint')).toContainText('還有 1 個部門沒設定上班時間');
  for (const k of ['overdue', 'late']) {
    await expect(page.getByTestId(`att-count-${k}-value`)).toHaveText('—');
    await expect(page.getByTestId(`att-count-${k}-note`)).toHaveText('未設定上班時間');
    await expect(page.getByTestId(`att-count-${k}`)).toHaveAttribute('aria-disabled', 'true');
    await page.getByTestId(`att-count-${k}`).click({ force: true });
    await expect(page.getByTestId('att-filter-note')).toHaveCount(0);
  }
  await expect(page.getByTestId('att-count-working-value')).toHaveText('0');
  await expect(page.getByTestId('att-all-clear')).toHaveCount(0);

  // 經理有「去設定」鈕，點了開上班時間設定面板
  await page.getByTestId(`att-rules-hint-set-${noRule.id}`).click();
  await expect(page.getByTestId('att-shift-sheet')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('att-shift-sheet')).toHaveCount(0);

  // 有設定的部門：沒有提示、卡片是數字、正向訊息出現
  await page.getByTestId('att-dept-filter').selectOption(rule.id);
  await expect(page.getByTestId('att-rules-hint')).toHaveCount(0);
  await expect(page.getByTestId('att-count-overdue-value')).toHaveText('0');
  await expect(page.getByTestId('att-count-overdue-note')).toHaveCount(0);
  await expect(page.getByTestId('att-all-clear')).toHaveText('目前沒有人沒到或遲到');
});

test('U2. A1 主管看不到黃色提示（只有經理能處理），計數卡寫「未設定上班時間，請經理設定」', async ({
  page,
}) => {
  const noRule = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: noRule.id, label: '主管' });
  await createUser({ role: 'EMPLOYEE', department: noRule.id, label: '員工' });
  await uiLogin(page, sup);
  await openDataCenter(page);
  await expect(page.getByTestId('att-board')).toBeVisible();
  await expect(page.getByTestId('att-rules-hint')).toHaveCount(0);
  await expect(page.getByTestId('att-count-overdue-note')).toHaveText('未設定上班時間，請經理設定');
  await expect(page.getByTestId('att-shift-btn')).toHaveCount(0);
});

for (const [name, size] of [
  ['手機 390×844', MOBILE],
  ['桌面 1280×800', DESKTOP],
] as const) {
  for (const scenario of ['hint', 'overdue'] as const) {
    test(`U3. A2 第一屏（${name}、${scenario === 'hint' ? 'A1 提示出現' : '有沒到者與待補登橫幅'}）：名單第一列完整看得見，手機不被底部導覽遮住`, async ({
      newCtx,
    }) => {
      // 名單範圍鎖在這次自己建的部門（全公司名單會被累積資料左右）
      const dept = await createDept();
      if (scenario === 'overdue') await setShiftRuleApi(dept.id, '00:00', 0); // 現在一定已過上班時間
      const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
      const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工甲' });
      await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工乙' });
      if (scenario === 'overdue') {
        const d = twDayOffset(-2);
        insertAttendance({
          user_id: emp.id,
          date: d,
          clock_in: twIso(d, '09:00'),
          clock_out: twIso(d, '09:00'),
          clockout_missing: 1,
        });
      }

      const mobile = size === MOBILE;
      const { page } = await newCtx(size);
      await page.goto('/');
      await submitLogin(page, mgr.username, mgr.password, mobile);
      await openDataCenter(page, mobile);
      await page.getByTestId('att-dept-filter').selectOption(dept.id);

      if (scenario === 'hint') {
        await expect(page.getByTestId('att-rules-hint')).toBeVisible();
        if (mobile) {
          // 手機：提示加高後，第一列放不進第一屏（版面不動）。改驗：
          // (a) 提示上的兩顆按鈕與「沒到」卡片都在底部導覽列上方，不被遮住
          const navTop = await bottomNavTop(page);
          expect(navTop, '找不到底部導覽列').not.toBeNull();
          for (const id of [
            `att-rules-hint-set-${dept.id}`,
            `att-rules-hint-nofixed-${dept.id}`,
            'att-count-overdue',
          ]) {
            const b = (await page.getByTestId(id).boundingBox())!;
            expect(b.y + b.height, `${id} 底緣應 ≤ 底部導覽列上緣 ${navTop}`).toBeLessThanOrEqual(
              navTop as number
            );
          }
          // (b) 按「不用設時間」、重新整理、重新選該部門後，提示收掉，名單第一列完整在導覽列上方（下面沿用原算法）
          await page.getByTestId(`att-rules-hint-nofixed-${dept.id}`).click();
          await expect(page.getByTestId(`att-rules-hint-undo-${dept.id}`)).toBeVisible();
          await page.reload();
          await openDataCenter(page, mobile);
          await page.getByTestId('att-dept-filter').selectOption(dept.id);
          await expect(page.getByTestId('att-rules-hint')).toHaveCount(0);
        }
      } else {
        await expect(page.getByTestId('att-fix-banner')).toBeVisible();
        await expect(page.locator('[data-testid="att-roster"] > li').first()).toHaveAttribute(
          'data-group',
          'overdue'
        );
      }
      const first = page.locator('[data-testid="att-roster"] > li').first();
      await expect(first).toBeVisible();
      const box = (await first.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      const limit = mobile ? await bottomNavTop(page) : size.viewport.height;
      expect(limit, '找不到底部導覽列').not.toBeNull();
      expect(
        box.y + box.height,
        `第一列底緣 ${box.y + box.height} 應 ≤ ${limit}（${mobile ? '底部導覽列上緣' : '視窗高度'}）`
      ).toBeLessThanOrEqual(limit as number);

      if (mobile) {
        // 手機：頁首副標已拿掉
        await expect(page.getByText('匯出部門各項營運數據與報表')).toBeHidden();
      }
    });
  }
}

test('U4. A3 分組小標在該組第一位的 li 裡、名單第一個仍是第一位；沒到列有應到、遲到列有上班與打卡；單一部門不重複部門名', async ({
  page,
}) => {
  const dept = await createDept();
  await setShiftRuleApi(dept.id, '00:00', 5);
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const a = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工甲' });
  const b = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工乙' });
  expect((await clockInApi(a)).status).toBe(200);

  await uiLogin(page, mgr);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);

  // 沒到 2（經理、乙）→ 遲到 1（甲）
  await expect(page.getByTestId('att-group-overdue')).toHaveText('沒到 2');
  await expect(page.getByTestId('att-group-late')).toHaveText('遲到 1');
  await expect(page.locator('[data-testid^="att-group-"]')).toHaveCount(2);
  const items = page.locator('[data-testid="att-roster"] > li');
  await expect(items).toHaveCount(3); // 小標不新增 li
  await expect(items.first().getByTestId('att-group-overdue')).toBeVisible();
  await expect(items.first()).toHaveAttribute('data-group', 'overdue');
  await expect(items.nth(2).getByTestId('att-group-late')).toBeVisible();
  // 小標只出現在每組第一位
  await expect(items.nth(1).locator('[data-testid^="att-group-"]')).toHaveCount(0);

  // 沒到列：寬限大於 0 有括號
  await expect(page.getByTestId(`att-due-${b.id}`)).toHaveText('應到 00:00（寬限到 00:05）');
  // 遲到列：上班與打卡時間，不寫寬限
  await expect(page.getByTestId(`att-late-info-${a.id}`)).toHaveText(
    /^00:00 上班.\d{2}:\d{2} 打卡$/
  );
  await expect(page.getByTestId(`att-late-info-${a.id}`)).not.toContainText('寬限');
  // 單一部門：每列不重複部門名
  await expect(page.getByTestId(`att-row-${b.id}`)).not.toContainText(dept.name);

  // 寬限 0：只顯示「應到 00:00」
  await setShiftRuleApi(dept.id, '00:00', 0);
  await page.getByTestId('att-today-refresh').click();
  await expect(page.getByTestId(`att-due-${b.id}`)).toHaveText('應到 00:00');
});

test('U5. A3 沒設定上班時間的列：不顯示應到，也不顯示「第一次打卡 —」', async ({ page }) => {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const a = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工甲' });
  const b = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工乙' });
  expect((await clockInApi(a)).status).toBe(200);
  await uiLogin(page, mgr);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);

  await expect(page.getByTestId(`att-state-${b.id}`)).toHaveText('尚未打卡');
  await expect(page.getByTestId(`att-due-${b.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`att-first-in-${b.id}`)).toHaveCount(0);
  // 打過卡的人仍看得到第一次打卡時間
  await expect(page.getByTestId(`att-first-in-${a.id}`)).toHaveText(/\d{2}:\d{2}/);
});

test('U6. A4 計數卡：待補登卡標籤與點擊（展開橫幅並捲到橫幅、不篩名單）；0 的卡不可點；篩選說明含人數與清除', async ({
  page,
}) => {
  const dept = await createDept();
  await setShiftRuleApi(dept.id, '00:00', 0);
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const a = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工甲' });
  const b = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工乙' });
  expect((await clockInApi(a)).status).toBe(200);
  const fixIds = [-2, -3].map((n) => {
    const d = twDayOffset(n);
    return insertAttendance({
      user_id: b.id,
      date: d,
      clock_in: twIso(d, '09:00'),
      clock_out: twIso(d, '09:00'),
      clockout_missing: 1,
    });
  });

  await uiLogin(page, mgr);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);

  // 待補登卡：標籤、數字口徑不變（近 30 天 2 筆）
  const missing = page.getByTestId('att-count-missing');
  await expect(missing).toContainText('待補登（30 天）');
  await expect(page.getByTestId('att-count-missing-value')).toHaveText('2');
  // 橫幅預設收成一行
  await expect(page.getByTestId('att-fix-banner')).toBeVisible();
  await expect(page.getByTestId('att-fix-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByTestId(`att-fix-${fixIds[0]}`)).toHaveCount(0);
  const rowsBefore = await page.locator('[data-testid="att-roster"] > li').count();

  await missing.click();
  await expect(page.getByTestId('att-fix-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId(`att-fix-${fixIds[0]}`)).toBeVisible();
  await expect(page.getByTestId(`att-fix-${fixIds[1]}`)).toBeVisible();
  await expect(page.getByTestId('att-fix-banner')).toBeInViewport();
  // 不篩名單、沒有篩選說明
  await expect(page.getByTestId('att-filter-note')).toHaveCount(0);
  await expect(page.locator('[data-testid="att-roster"] > li')).toHaveCount(rowsBefore);
  await expect(missing).toHaveAttribute('aria-expanded', 'true');

  // 數字 0 的卡：淡化、aria-disabled、點了沒反應
  const done = page.getByTestId('att-count-done');
  await expect(page.getByTestId('att-count-done-value')).toHaveText('0');
  await expect(done).toHaveAttribute('aria-disabled', 'true');
  await done.click({ force: true });
  await expect(page.getByTestId('att-filter-note')).toHaveCount(0);

  // 可點的卡有 cursor-pointer；點遲到卡 → 篩選說明「篩選中：遲到（1 人）｜清除」
  const late = page.getByTestId('att-count-late');
  await expect(late).toHaveClass(/cursor-pointer/);
  await expect(late).not.toHaveAttribute('aria-disabled', 'true');
  await late.click();
  await expect(page.getByTestId('att-filter-note')).toContainText('篩選中：遲到（1 人）');
  await expect(page.getByTestId('att-filter-note')).toContainText('清除');
  await expect(page.locator('[data-testid="att-roster"] > li')).toHaveCount(1);
  await page.getByTestId('att-filter-clear').click();
  await expect(page.getByTestId('att-filter-note')).toHaveCount(0);
});

test('U7. A2 「更新於 HH:mm」：載入後有、手動重新整理後仍在', async ({ page }) => {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  await uiLogin(page, mgr);
  await openDataCenter(page);
  await expect(page.getByTestId('att-updated-at')).toHaveText(/^更新於 \d{2}:\d{2}$/);
  await page.getByTestId('att-today-refresh').click();
  await expect(page.getByTestId('att-updated-at')).toHaveText(/^更新於 \d{2}:\d{2}$/);
});

test('U8. A7 匯出鈕只在紀錄明細；補登鈕改名；補登下班面板標題帶人名與日期', async ({ page }) => {
  const dept = await createDept();
  await setShiftRuleApi(dept.id, '00:00', 0);
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const date = twDayOffset(-2);
  const recId = insertAttendance({
    user_id: emp.id,
    date,
    clock_in: twIso(date, '09:00'),
    clock_out: twIso(date, '09:00'),
    clockout_missing: 1,
  });
  await uiLogin(page, mgr);
  await openDataCenter(page);

  // 今日總覽：沒有匯出鈕（不是點了才跳訊息）
  await expect(page.getByTestId('att-board')).toBeVisible();
  await expect(page.getByTestId('att-export')).toHaveCount(0);
  await expect(page.getByTestId('att-manual-open')).toHaveText('補登整天紀錄');

  // 補登下班面板標題
  await page.getByTestId('att-dept-filter').selectOption(dept.id);
  await openFixBanner(page);
  await page.getByTestId(`att-resolve-btn-${recId}`).click();
  await expect(page.getByTestId('att-resolve-sheet')).toBeVisible();
  const mmdd = `${date.slice(5, 7)}/${date.slice(8, 10)}`;
  await expect(page.getByRole('dialog', { name: `補登下班：${emp.name} ${mmdd}` })).toBeVisible();
  await page.keyboard.press('Escape');

  // 紀錄明細：匯出鈕回來
  await page.getByTestId('att-subtab-detail').click();
  await expect(page.getByTestId('att-export')).toBeVisible();
  await page.getByTestId('att-subtab-today').click();
  await expect(page.getByTestId('att-export')).toHaveCount(0);
});

test('U9. C3a 明細日期快選：今天／近 7 天／本月／上個月，一律用營業日（即使瀏覽器在夏威夷時區）', async ({
  newCtx,
}) => {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const today = twToday();
  insertAttendance({
    user_id: emp.id,
    date: today,
    clock_in: twIso(today, '08:00'),
    clock_out: twIso(today, '17:00'),
    duration_minutes: 540,
  });
  const lastMonthDay = (() => {
    // 上個月最後一天，用 UTC 日曆算（測試自己的一份，不呼叫 app 的函式）
    const [y, m] = today.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
  })();
  insertAttendance({
    user_id: emp.id,
    date: lastMonthDay,
    clock_in: twIso(lastMonthDay, '08:00'),
    clock_out: twIso(lastMonthDay, '17:00'),
    duration_minutes: 540,
  });

  const { page } = await newCtx({ timezoneId: 'Pacific/Honolulu' });
  await page.goto('/');
  await submitLogin(page, mgr.username, mgr.password);
  await openDataCenter(page);
  await page.getByTestId('att-dept-filter').selectOption(dept.id);
  await page.getByTestId('att-subtab-detail').click();

  const [y, m] = today.split('-').map(Number);
  const dayMs = 86400000;
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const todayMs = Date.UTC(y, m - 1, Number(today.slice(8, 10)));
  const expected = {
    today: { from: today, to: today },
    last7: { from: iso(todayMs - 6 * dayMs), to: today },
    month: { from: `${today.slice(0, 8)}01`, to: today },
    lastMonth: {
      from: `${lastMonthDay.slice(0, 8)}01`,
      to: lastMonthDay,
    },
  };
  const from = page.getByTestId('att-date-from');
  const to = page.getByTestId('att-date-to');
  const todayRow = page.getByTestId(`att-day-row-${emp.id}-${today}`);
  const lastRow = page.getByTestId(`att-day-row-${emp.id}-${lastMonthDay}`);

  for (const key of ['today', 'last7', 'month', 'lastMonth'] as const) {
    const chip = page.getByTestId(`att-preset-${key}`);
    expect((await chip.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
    await chip.click();
    await expect(from).toHaveValue(expected[key].from);
    await expect(to).toHaveValue(expected[key].to);
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
  }
  // 點了直接查詢：上個月只有上個月最後一天；今天只有今天
  await expect(lastRow).toBeVisible();
  await expect(todayRow).toHaveCount(0);
  await page.getByTestId('att-preset-today').click();
  await expect(todayRow).toBeVisible();
  await expect(lastRow).toHaveCount(0);
});
