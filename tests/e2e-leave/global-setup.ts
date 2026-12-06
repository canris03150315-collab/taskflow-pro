import { bossToken, fakeIp } from './tests/helpers';

// 只確認本機前後端有起來，並預先取得老闆 token（簽 JWT，不碰任何遠端站台）。
export default async function globalSetup() {
  for (const url of ['http://localhost:3000', 'http://localhost:3001/api/health']) {
    const res = await fetch(url, { headers: { 'x-forwarded-for': fakeIp() } }).catch(() => null);
    if (!res || !res.ok) {
      throw new Error(`本機服務沒起來：${url}（請先啟動前端 3000 與後端 3001）`);
    }
  }
  process.env.E2E_BOSS_TOKEN = bossToken();
}
