import { test as base, expect, BrowserContext, Page, Browser } from '@playwright/test';
import { fakeIp, rotateApiIp, reqStats } from './helpers';

/**
 * 每個案例自動：
 *  - 收集 console error／pageerror，結束時斷言沒有「非預期」的錯誤
 *  - 計算原生 dialog（alert/confirm/prompt）次數，結束時斷言為 0
 *  - 全螢幕載入畫面（「載入中...」）出現次數可由 spinnerSeen(page) 查
 */
const NOISE: RegExp[] = [
  // EMPLOYEE 沒有權限列出使用者：GET /api/users 回 403（既有行為，非本次修復範圍）
  /status of 403 \(Forbidden\) @http:\/\/localhost:3000\/api\/users$/,
  // 未登入就先跑 loadData 的啟動雜訊（登入頁階段 /api 回 401＋「缺少認證 Token」），非本次修復範圍
  /Failed to load resource: the server responded with a status of 401/,
  /缺少認證 Token/,
];

export interface Guard {
  errors: string[];
  dialogs: string[];
  expectError: (re: RegExp) => void;
  hook: (ctx: BrowserContext) => void;
}

export const test = base.extend<{
  guard: Guard;
  newCtx: (
    opts?: Parameters<Browser['newContext']>[0]
  ) => Promise<{ ctx: BrowserContext; page: Page }>;
}>({
  guard: [
    async ({ context }, use) => {
      const errors: string[] = [];
      const dialogs: string[] = [];
      const allowed: RegExp[] = [...NOISE];
      const hookPage = (p: Page) => {
        p.on('request', (r) => {
          if (r.url().includes('/api/')) reqStats.thisBrowser++;
        });
        p.on('console', (m) => {
          if (m.type() === 'error') errors.push(`[console] ${m.text()} @${m.location().url}`);
        });
        p.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
        p.on('dialog', async (d) => {
          dialogs.push(`${d.type()}: ${d.message()}`);
          await d.dismiss();
        });
      };
      const hook = (ctx: BrowserContext) => {
        ctx.pages().forEach(hookPage);
        ctx.on('page', hookPage);
      };
      rotateApiIp();
      reqStats.thisHelper = 0;
      reqStats.thisBrowser = 0;
      await context.setExtraHTTPHeaders({ 'x-forwarded-for': fakeIp() });
      hook(context);
      await use({
        errors,
        dialogs,
        expectError: (re) => allowed.push(re),
        hook,
      });
      // 請求量統計（只有設 E2E_COUNT_FILE 時才會寫出）：每個測試的來源位址各自一個桶子
      reqStats.browser += reqStats.thisBrowser;
      reqStats.maxHelperPerTest = Math.max(reqStats.maxHelperPerTest, reqStats.thisHelper);
      reqStats.maxBrowserPerTest = Math.max(reqStats.maxBrowserPerTest, reqStats.thisBrowser);
      const unexpected = errors.filter((e) => !allowed.some((re) => re.test(e)));
      expect(unexpected, `非預期的 console／頁面錯誤:\n${unexpected.join('\n')}`).toEqual([]);
      expect(dialogs, `不應出現原生 dialog:\n${dialogs.join('\n')}`).toEqual([]);
    },
    { auto: true },
  ],
  newCtx: async ({ browser, guard }, use) => {
    const made: BrowserContext[] = [];
    // Playwright fixture callback, not a React hook.
    // eslint-disable-next-line react-hooks/rules-of-hooks
    await use(async (opts) => {
      const ctx = await browser.newContext({
        locale: 'zh-TW',
        timezoneId: 'Asia/Taipei',
        baseURL: 'http://localhost:3000',
        extraHTTPHeaders: { 'x-forwarded-for': fakeIp() },
        ...opts,
      });
      made.push(ctx);
      guard.hook(ctx);
      const page = await ctx.newPage();
      return { ctx, page };
    });
    for (const c of made) await c.close();
  },
});

export { expect };

/** 在頁面裝觀察器：記錄全螢幕「載入中...」是否出現過。 */
export async function watchSpinner(page: Page) {
  await page.evaluate(() => {
    (window as any).__spinnerSeen = false;
    const check = () => {
      if (document.body && document.body.innerText.includes('載入中...'))
        (window as any).__spinnerSeen = true;
    };
    new MutationObserver(check).observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });
}
export const spinnerSeen = (page: Page) =>
  page.evaluate(() => (window as any).__spinnerSeen === true);
