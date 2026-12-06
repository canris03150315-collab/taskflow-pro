import { test, expect, watchSpinner, spinnerSeen } from './fixtures';
import {
  createDept,
  createUser,
  createLeave,
  nextWindow,
  insertLegacyLeave,
  uiLogin,
  openLeaves,
  card,
  call,
  TestUser,
} from './helpers';

async function world() {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  return { dept, sup, emp };
}

test.describe('主管審核請假', () => {
  test('1. 登入表單登入（不重整）→ 請假管理分頁直接開、看得到待審特休、分頁帶待審數', async ({
    page,
  }) => {
    const { sup, emp } = await world();
    const id = await createLeave(emp, {
      ...(() => {
        const w = nextWindow();
        return { start: w.start };
      })(),
      type: 'ANNUAL',
      reason: '出遊',
    });
    await uiLogin(page, sup);
    await openLeaves(page);
    // 有待審 → 預設就開在請假分頁（不用點分頁）
    await expect(page.getByTestId('leave-apply-open')).toBeVisible();
    await expect(page.getByTestId('tab-leave')).toContainText('請假管理 (1)');
    const c = card(page, id);
    await expect(c).toBeVisible();
    await expect(c).toHaveAttribute('data-status', 'PENDING');
    await expect(c).toContainText('特休');
    await expect(c).toContainText(emp.name);
    await expect(c).toContainText('待審核');
    await expect(c.getByTestId('leave-approve')).toBeVisible();
    await expect(c.getByTestId('leave-reject')).toBeVisible();
  });

  test('2. 批准：留在請假分頁、卡變 APPROVED、沒有整頁載入畫面、待審數減一', async ({ page }) => {
    const { sup, emp } = await world();
    const w1 = nextWindow();
    const w2 = nextWindow();
    const id1 = await createLeave(emp, { start: w1.start });
    const id2 = await createLeave(emp, { start: w2.start });
    await uiLogin(page, sup);
    await openLeaves(page);
    await expect(page.getByTestId('tab-leave')).toContainText('請假管理 (2)');
    // 在分頁鈕上做記號：元件若被卸載重建，記號會消失
    await page.getByTestId('tab-leave').evaluate((el) => el.setAttribute('data-e2e-mark', 'alive'));
    await watchSpinner(page);
    await card(page, id1).getByTestId('leave-approve').click();
    await expect(card(page, id1)).toHaveAttribute('data-status', 'APPROVED');
    await expect(card(page, id1)).toContainText('已批准');
    await expect(page.getByTestId('tab-leave')).toContainText('請假管理 (1)');
    // 仍在請假分頁（申請鈕只在請假分頁出現）、另一張仍待審
    await expect(page.getByTestId('leave-apply-open')).toBeVisible();
    await expect(card(page, id2)).toHaveAttribute('data-status', 'PENDING');
    await expect(page.getByTestId('tab-leave')).toHaveAttribute('data-e2e-mark', 'alive');
    expect(await spinnerSeen(page), '批准過程不該出現全螢幕載入畫面').toBe(false);
    await expect(card(page, id1).getByTestId('leave-approve')).toHaveCount(0);
  });

  test('3. 駁回：頁內視窗（零原生 dialog）、空白禁用、填原因後 REJECTED 並顯示備註', async ({
    page,
    guard,
  }) => {
    const { sup, emp } = await world();
    const id = await createLeave(emp, { start: nextWindow().start });
    await uiLogin(page, sup);
    await openLeaves(page);
    await card(page, id).getByTestId('leave-reject').click();
    await expect(page.getByTestId('reject-modal')).toBeVisible();
    await expect(page.getByTestId('reject-confirm')).toBeDisabled();
    await page.getByTestId('reject-notes').fill('   ');
    await expect(page.getByTestId('reject-confirm')).toBeDisabled();
    await page.getByTestId('reject-notes').fill('人力不足請改期');
    await expect(page.getByTestId('reject-confirm')).toBeEnabled();
    await page.getByTestId('reject-confirm').click();
    await expect(page.getByTestId('reject-modal')).toHaveCount(0);
    await expect(card(page, id)).toHaveAttribute('data-status', 'REJECTED');
    await expect(card(page, id)).toContainText('已駁回');
    await expect(card(page, id)).toContainText('審核備註');
    await expect(card(page, id)).toContainText('人力不足請改期');
    expect(guard.dialogs).toEqual([]);
  });

  test('4. 舊 CONFLICT 單：看得到、有重疊提示、可批准；另一張可駁回；沒有「覆蓋批准」鈕', async ({
    page,
  }) => {
    const { dept, sup, emp } = await world();
    const a = insertLegacyLeave({
      user_id: emp.id,
      department_id: dept.id,
      leave_type: 'ANNUAL',
      start_date: nextWindow().start,
      status: 'CONFLICT',
      has_conflict: 1,
    });
    const b = insertLegacyLeave({
      user_id: emp.id,
      department_id: dept.id,
      leave_type: 'PERSONAL',
      start_date: nextWindow().start,
      status: 'CONFLICT',
      has_conflict: 1,
    });
    await uiLogin(page, sup);
    await openLeaves(page);
    await expect(page.getByTestId('tab-leave')).toContainText('請假管理 (2)');
    await expect(card(page, a)).toBeVisible();
    await expect(card(page, a)).toHaveAttribute('data-status', 'CONFLICT');
    await expect(card(page, a)).toContainText('有衝突');
    await expect(card(page, a)).toContainText('與本人另一張假單重疊');
    await expect(page.getByText('覆蓋批准')).toHaveCount(0);
    await card(page, a).getByTestId('leave-approve').click();
    await expect(card(page, a)).toHaveAttribute('data-status', 'APPROVED');
    await card(page, b).getByTestId('leave-reject').click();
    await page.getByTestId('reject-notes').fill('衝突駁回');
    await page.getByTestId('reject-confirm').click();
    await expect(card(page, b)).toHaveAttribute('data-status', 'REJECTED');
    await expect(card(page, b)).toContainText('衝突駁回');
    await expect(page.getByTestId('tab-leave')).not.toContainText('(');
  });

  test('5. leave_type=「特休」舊單：有特休徽章，假別篩選「特休」仍看得到', async ({ page }) => {
    const { dept, sup, emp } = await world();
    const id = insertLegacyLeave({
      user_id: emp.id,
      department_id: dept.id,
      leave_type: '特休',
      start_date: nextWindow().start,
      status: 'PENDING',
    });
    const sick = await createLeave(emp, { start: nextWindow().start, type: 'SICK' });
    await uiLogin(page, sup);
    await openLeaves(page);
    const c = card(page, id);
    await expect(c).toBeVisible();
    await expect(c.getByText('特休', { exact: true })).toBeVisible();
    const typeSelect = page
      .locator('select')
      .filter({ has: page.locator('option', { hasText: '特休' }) });
    await typeSelect.selectOption({ label: '特休' });
    await expect(card(page, id)).toBeVisible();
    await expect(card(page, sick)).toHaveCount(0);
  });

  test('6. department_id=空字串的舊單（申請人在主管部門）：看得到、批得了', async ({ page }) => {
    const { sup, emp } = await world();
    const id = insertLegacyLeave({
      user_id: emp.id,
      department_id: '',
      leave_type: 'ANNUAL',
      start_date: nextWindow().start,
      status: 'PENDING',
    });
    await uiLogin(page, sup);
    await openLeaves(page);
    await expect(card(page, id)).toBeVisible();
    await expect(page.getByTestId('tab-leave')).toContainText('請假管理 (1)');
    await card(page, id).getByTestId('leave-approve').click();
    await expect(card(page, id)).toHaveAttribute('data-status', 'APPROVED');
  });

  test('7. 主管自己的待審單：沒有批准／駁回鈕、有提示；老闆看得到並可批', async ({
    page,
    newCtx,
  }) => {
    const { dept, sup } = await world();
    const id = await createLeave(sup, { start: nextWindow().start });
    await uiLogin(page, sup);
    await openLeaves(page);
    await page.getByTestId('tab-leave').click(); // 自己的單不計待審 → 預設開排班分頁
    const c = card(page, id);
    await expect(c).toBeVisible();
    await expect(c).toContainText('需由上一層主管審核');
    await expect(c.getByTestId('leave-approve')).toHaveCount(0);
    await expect(c.getByTestId('leave-reject')).toHaveCount(0);

    const boss = await createUser({ role: 'BOSS', department: dept.id, label: '老闆' });
    const { page: bp } = await newCtx();
    await uiLogin(bp, boss);
    await openLeaves(bp);
    await bp.getByTestId('tab-leave').click();
    const bc = card(bp, id);
    await expect(bc).toBeVisible();
    await expect(bc.getByTestId('leave-approve')).toBeVisible();
    await bc.getByTestId('leave-approve').click();
    await expect(bc).toHaveAttribute('data-status', 'APPROVED');
  });

  test('10. dept-select：沒有 APPROVE_LEAVES 的主管看不到；有的看得到', async ({
    page,
    newCtx,
  }) => {
    const dept = await createDept();
    const plain = await createUser({
      role: 'SUPERVISOR',
      department: dept.id,
      label: '無權限主管',
    });
    const perm = await createUser({
      role: 'SUPERVISOR',
      department: dept.id,
      label: '有權限主管',
      permissions: ['APPROVE_LEAVES'],
    });
    await uiLogin(page, plain);
    await openLeaves(page);
    await page.getByTestId('tab-schedule').click();
    await expect(page.getByTestId('schedule-review-open')).toBeVisible();
    await expect(page.getByTestId('dept-select')).toHaveCount(0);

    const { page: p2 } = await newCtx();
    await uiLogin(p2, perm);
    await openLeaves(p2);
    await p2.getByTestId('tab-schedule').click();
    await expect(p2.getByTestId('schedule-review-open')).toBeVisible();
    await expect(p2.getByTestId('dept-select')).toBeVisible();
    // 補一個旁證：沒權限的主管 API 只拿得到本部門
    const other = await createDept();
    const eo = await createUser({ role: 'EMPLOYEE', department: other.id });
    await createLeave(eo, { start: nextWindow().start });
    const r = await call('GET', '/leaves', plain.token);
    const list: any[] = Array.isArray(r.json) ? r.json : (r.json?.leaves ?? []);
    expect(list.some((l) => l.user_id === eo.id)).toBe(false);
  });
});
