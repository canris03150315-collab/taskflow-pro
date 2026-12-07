import { test, expect } from './fixtures';
import {
  createDept,
  createUser,
  createLeave,
  uiLogin,
  openLeaves,
  gotoTab,
  nextWindow,
} from './helpers';

test.describe('規則載入有上限', () => {
  test('cap1. 老闆（全部門範圍）進待我審核：規則請求有上限（≤ 20 次）、沒有 429', async ({
    page,
  }) => {
    // 造出 20 個各有一張待審請假的部門（測試資料庫本來就累積了很多部門，只會更多）
    for (let i = 0; i < 20; i++) {
      const dept = await createDept();
      const emp = await createUser({ role: 'EMPLOYEE', department: dept.id, label: `員工${i}` });
      await createLeave(emp, nextWindow(1));
    }
    const boss = await createUser({
      role: 'BOSS',
      department: (await createDept()).id,
      label: '老闆',
    });

    let ruleRequests = 0;
    let tooMany = 0;
    page.on('request', (r) => {
      if (r.url().includes('/api/schedules/rules/')) ruleRequests++;
    });
    page.on('response', (r) => {
      if (r.status() === 429) tooMany++;
    });

    await uiLogin(page, boss);
    await openLeaves(page);
    await gotoTab(page, 'review');
    // 等到有卡片的人力提示出現，再多等一下讓所有排隊中的請求落地，才能數得準
    await expect(page.getByTestId('staffing-hint').first()).toBeVisible();
    await page.waitForTimeout(3000);

    // 佇列最多 15 個部門；班表分頁與摘要自己另有幾次（量測約 4 次：老闆本人部門與預設部門）。
    // 沒有上限時這裡會是數百次，所以 20 足以抓到回歸。
    expect(ruleRequests).toBeLessThanOrEqual(20);
    expect(tooMany).toBe(0);
    // 超過上限的部門維持「無法計算人力」，而不是消失或報錯
    await expect(
      page.locator('[data-testid="staffing-hint"][data-state="unknown"]').first()
    ).toBeVisible();
  });
});
