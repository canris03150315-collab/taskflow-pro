import { test, expect } from './fixtures';
import {
  call,
  createDept,
  createUser,
  uiLogin,
  openDataCenter,
  openDcTab,
  insertReviewRow,
  reviewsOf,
  twMonth,
} from './helpers';

/**
 * 部門數據中心「績效」分頁與績效寫入規則：月份切換、主管只看自己部門、員工只看自己已發布的、
 * 舊重複列不能被主管繞過、沒帶 status 不會把已發布打回草稿。
 */

const rows = (page: any) => page.locator('[data-testid^="dc-row-"]');
const list = (r: any): any[] =>
  Array.isArray(r?.json) ? r.json : (r?.json?.reviews ?? r?.json?.data ?? []);

test('P1. 績效分頁：預設本月；切上個月、近三個月；主管只看到自己部門的人', async ({ page }) => {
  const dept = await createDept();
  const otherDept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const stranger = await createUser({
    role: 'EMPLOYEE',
    department: otherDept.id,
    label: '外部門員工',
  });
  const now = new Date().toISOString();
  const thisM = insertReviewRow({
    target_user_id: emp.id,
    period: twMonth(0),
    reviewer_id: sup.id,
    updated_at: now,
  });
  const lastM = insertReviewRow({
    target_user_id: emp.id,
    period: twMonth(-1),
    reviewer_id: sup.id,
    updated_at: now,
  });
  const outsider = insertReviewRow({
    target_user_id: stranger.id,
    period: twMonth(0),
    reviewer_id: sup.id,
    updated_at: now,
  });

  await uiLogin(page, sup);
  await openDataCenter(page);
  await openDcTab(page, 'performance');
  await expect(page.getByTestId(`dc-row-${thisM}`)).toBeVisible();
  await expect(page.getByTestId(`dc-row-${lastM}`)).toHaveCount(0);
  await expect(page.getByTestId(`dc-row-${outsider}`)).toHaveCount(0);

  await page.getByTestId('dc-pmonth-last').click();
  await expect(page.getByTestId(`dc-row-${lastM}`)).toBeVisible();
  await expect(page.getByTestId(`dc-row-${thisM}`)).toHaveCount(0);

  await page.getByTestId('dc-pmonth-last3').click();
  await expect(page.getByTestId(`dc-row-${thisM}`)).toBeVisible();
  await expect(page.getByTestId(`dc-row-${lastM}`)).toBeVisible();
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByTestId('dc-sum-count-value')).toHaveText('2 份');
});

test('P2. 員工打 API 只拿得到自己已發布的考核；寫入一律 403', async () => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const peer = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '同事' });
  const now = new Date().toISOString();
  insertReviewRow({
    target_user_id: emp.id,
    period: twMonth(0),
    reviewer_id: sup.id,
    updated_at: now,
    status: 'PUBLISHED',
  });
  insertReviewRow({
    target_user_id: emp.id,
    period: twMonth(-1),
    reviewer_id: sup.id,
    updated_at: now,
    status: 'DRAFT',
  });
  insertReviewRow({
    target_user_id: peer.id,
    period: twMonth(0),
    reviewer_id: sup.id,
    updated_at: now,
    status: 'PUBLISHED',
  });

  const r = await call('GET', '/performance/reviews', emp.token);
  expect(r.status).toBe(200);
  const mine = list(r);
  expect(mine.length).toBe(1);
  expect(mine.every((x: any) => (x.targetUserId ?? x.target_user_id) === emp.id)).toBe(true);

  const w = await call('POST', '/performance/reviews', emp.token, {
    targetUserId: emp.id,
    period: twMonth(0),
    ratingWorkAttitude: 5,
  });
  expect(w.status).toBe(403);
  expect(reviewsOf(emp.id).length).toBe(2);
});

test('P3. 同月有舊重複列時：主管用舊列的 id 也改不到別人寫的新列（一律以最新一筆判斷權限）', async () => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const period = twMonth(0);
  const oldId = insertReviewRow({
    target_user_id: emp.id,
    period,
    reviewer_id: sup.id,
    updated_at: '2026-01-01T00:00:00.000Z',
    comment: '舊',
  });
  const newId = insertReviewRow({
    target_user_id: emp.id,
    period,
    reviewer_id: mgr.id,
    updated_at: new Date().toISOString(),
    comment: '新',
  });
  const before = JSON.stringify(reviewsOf(emp.id));

  const res = await call('POST', '/performance/reviews', sup.token, {
    id: oldId,
    targetUserId: emp.id,
    period,
    managerComment: '主管想改',
    ratingWorkAttitude: 1,
  });
  expect(res.status).toBe(403);
  expect(JSON.stringify(reviewsOf(emp.id))).toBe(before);
  expect(
    reviewsOf(emp.id)
      .map((x) => x.id)
      .sort()
  ).toEqual([oldId, newId].sort());
});

test('P4. 補寫評分時沒帶 status：已發布的考核維持已發布', async () => {
  const dept = await createDept();
  const mgr = await createUser({ role: 'MANAGER', department: dept.id, label: '經理' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const period = twMonth(0);
  const id = insertReviewRow({
    target_user_id: emp.id,
    period,
    reviewer_id: mgr.id,
    updated_at: new Date().toISOString(),
    status: 'PUBLISHED',
  });
  const res = await call('POST', '/performance/reviews', mgr.token, {
    targetUserId: emp.id,
    period,
    managerComment: '補一句',
    ratingWorkAttitude: 4,
  });
  expect(res.status).toBe(200);
  const after = reviewsOf(emp.id);
  expect(after.length).toBe(1);
  expect(after[0].id).toBe(id);
  expect(after[0].status).toBe('PUBLISHED');
  expect(after[0].manager_comment).toBe('補一句');
});

test('P5. 舊紀錄的評核人是空值時，不算「上級寫的」：主管可以改', async () => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  const period = twMonth(0);
  insertReviewRow({
    target_user_id: emp.id,
    period,
    reviewer_id: null,
    updated_at: new Date().toISOString(),
    status: 'DRAFT',
  });
  const res = await call('POST', '/performance/reviews', sup.token, {
    targetUserId: emp.id,
    period,
    managerComment: '接手補寫',
    ratingWorkAttitude: 3,
  });
  expect(res.status).toBe(200);
  const after = reviewsOf(emp.id);
  expect(after.length).toBe(1);
  expect(after[0].reviewer_id).toBe(sup.id);
});

const openPerformance = async (page: any) => {
  const nav = page.getByRole('button', { name: /績效考核/ }).first();
  await nav.click();
  await expect(page.getByText('考核月份:')).toBeVisible();
};
const cardOf = (page: any, name: string) =>
  page.locator('div.bg-white.p-6').filter({ has: page.getByText(name, { exact: true }) });

test('P6. 績效頁面：主管新增考核、同畫面再修改一次，資料庫仍只有一列', async ({ page }) => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  await uiLogin(page, sup);
  await openPerformance(page);

  const card = cardOf(page, emp.name);
  await card.getByRole('button', { name: '開始評核' }).click();
  await page.getByPlaceholder('請輸入評語...').fill('第一次評語');
  await page.getByRole('button', { name: '完成並發布' }).click();
  await expect(page.getByText('考核已儲存')).toBeVisible();
  await expect.poll(() => reviewsOf(emp.id).length).toBe(1);
  const firstId = reviewsOf(emp.id)[0].id;

  // 不重新整理，同一個畫面直接再修改
  await cardOf(page, emp.name).getByRole('button', { name: '修改' }).click();
  await page.getByPlaceholder('請輸入評語...').fill('第二次評語');
  await page.getByRole('button', { name: '完成並發布' }).click();
  await expect.poll(() => reviewsOf(emp.id)[0]?.manager_comment).toBe('第二次評語');
  const after = reviewsOf(emp.id);
  expect(after.length).toBe(1);
  expect(after[0].id).toBe(firstId);
  expect(after[0].reviewer_id).toBe(sup.id);
});

test('P7. 績效頁面：主管對同部門另一位主管沒有評核或修改的按鈕', async ({ page }) => {
  const dept = await createDept();
  const sup = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管甲' });
  const sup2 = await createUser({ role: 'SUPERVISOR', department: dept.id, label: '主管乙' });
  const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: '員工' });
  insertReviewRow({
    target_user_id: sup2.id,
    period: twMonth(0),
    reviewer_id: sup.id,
    updated_at: new Date().toISOString(),
  });
  await uiLogin(page, sup);
  await openPerformance(page);
  await expect(cardOf(page, emp.name).getByRole('button', { name: '開始評核' })).toBeVisible();
  const other = cardOf(page, sup2.name);
  await expect(other).toBeVisible();
  await expect(other.getByRole('button')).toHaveCount(0); // 已有考核也沒有「修改」
});
