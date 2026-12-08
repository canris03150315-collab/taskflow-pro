/**
 * 數據中心前端會打的每一支 API，路徑前綴都必須真的在 backend/dist/server.js 被 app.use 掛上。
 * 背景：工作報表一度接到 /api/reports，但這條路由 2026-06-02 就已從 server.js 移除；
 * 當時的 jest 是手動掛路由，所以沒抓到。這裡直接讀 server.js 原始碼，不靠任何手動掛載。
 */
const fs = require('fs');
const path = require('path');

const server = fs.readFileSync(path.join(__dirname, '../dist/server.js'), 'utf8');
const api = fs.readFileSync(path.join(__dirname, '../../services/api.ts'), 'utf8');

// 排除註解掉的行
const live = server
  .split(/\r?\n/)
  .filter((l) => !/^\s*\/\//.test(l))
  .join('\n');
const mounted = (prefix) =>
  new RegExp(`app\\.use\\(\\s*['"]${prefix.replace(/\//g, '\\/')}['"]`).test(live);

describe('server.js 掛載', () => {
  test.each(['/api/work-logs', '/api/tasks', '/api/finance', '/api/performance'])(
    '%s 有被 app.use 掛上',
    (p) => {
      expect(mounted(p)).toBe(true);
    }
  );

  test('已移除的舊報表路由沒有被掛（數據中心不可再依賴它）', () => {
    expect(mounted('/api/reports')).toBe(false);
  });

  test('services/api.ts 裡每一支 getRange 打的路徑前綴都有掛', () => {
    const found = [...api.matchAll(/'GET',\s*`(\/[a-z-]+)\/(?:reviews\/)?range\?/g)].map(
      (m) => m[1]
    );
    const prefixes = [...new Set(found)].sort();
    expect(prefixes).toEqual(['/finance', '/performance', '/tasks', '/work-logs']);
    for (const p of prefixes) expect(mounted(`/api${p}`)).toBe(true);
  });
});
