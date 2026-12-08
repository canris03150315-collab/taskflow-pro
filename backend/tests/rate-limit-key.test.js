/**
 * 限流分桶：已登入（token 簽章驗證通過）按使用者，其餘按來源 IP。
 * 背景：公司有人走 VPN，同一個出口 IP 上會有很多人；只按 IP 分桶會讓他們互相擠爆。
 */
const http = require('http');
const express = require('express');
const rateLimit = require('express-rate-limit');
const jwt = require('jsonwebtoken');

const SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';
const { rateLimitKey } = require('../dist/utils/rate-limit-key');

const sign = (id, opts = { expiresIn: '1h' }, secret = SECRET) =>
  jwt.sign({ id, username: id, role: 'EMPLOYEE' }, secret, opts);
const reqOf = (authorization, ip = '10.0.0.1') => ({
  headers: authorization === undefined ? {} : { authorization },
  ip,
});

describe('rateLimitKey（純函式）', () => {
  test('有效 token → user:<id>，與 IP 無關', () => {
    const t = sign('u-1');
    expect(rateLimitKey(reqOf(`Bearer ${t}`, '1.1.1.1'))).toBe('user:u-1');
    expect(rateLimitKey(reqOf(`Bearer ${t}`, '2.2.2.2'))).toBe('user:u-1');
  });

  test('沒帶 token → ip:<ip>', () => {
    expect(rateLimitKey(reqOf(undefined, '1.1.1.1'))).toBe('ip:1.1.1.1');
  });

  test('別把密鑰簽的（偽造）token 不能換桶子 → 落回 IP', () => {
    const forged = sign('victim', { expiresIn: '1h' }, 'not-the-real-secret');
    expect(rateLimitKey(reqOf(`Bearer ${forged}`, '3.3.3.3'))).toBe('ip:3.3.3.3');
  });

  test('過期 token → 落回 IP', () => {
    const expired = sign('u-2', { expiresIn: -10 });
    expect(rateLimitKey(reqOf(`Bearer ${expired}`, '4.4.4.4'))).toBe('ip:4.4.4.4');
  });

  test('亂七八糟的標頭不會丟例外 → 落回 IP', () => {
    for (const h of ['', 'Bearer', 'Bearer ', 'Bearer not.a.jwt', 'xxx', 'Basic abc']) {
      expect(rateLimitKey(reqOf(h, '5.5.5.5'))).toBe('ip:5.5.5.5');
    }
    expect(rateLimitKey({ headers: { authorization: ['a', 'b'] }, ip: '5.5.5.5' })).toBe(
      'ip:5.5.5.5'
    );
    expect(rateLimitKey({ ip: '5.5.5.5' })).toBe('ip:5.5.5.5');
  });

  test('token 沒有 id 欄位 → 落回 IP', () => {
    const noId = jwt.sign({ username: 'x' }, SECRET, { expiresIn: '1h' });
    expect(rateLimitKey(reqOf(`Bearer ${noId}`, '6.6.6.6'))).toBe('ip:6.6.6.6');
  });

  test('沒有 IP 也回得出字串（不讓限流套件拿到 undefined）', () => {
    expect(rateLimitKey({ headers: {} })).toBe('ip:unknown');
  });
});

describe('接上 express-rate-limit（上限 3 次）', () => {
  let server;
  let base;

  beforeAll(async () => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(
      '/api',
      rateLimit({
        windowMs: 60 * 1000,
        max: 3,
        standardHeaders: true,
        legacyHeaders: false,
        validate: false,
        keyGenerator: rateLimitKey,
      })
    );
    app.get('/api/ping', (_req, res) => res.json({ ok: true }));
    await new Promise((resolve) => {
      server = http.createServer(app).listen(0, '127.0.0.1', resolve);
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(() => new Promise((resolve) => server.close(resolve)));

  const hit = async (ip, token) => {
    const headers = { 'X-Forwarded-For': ip };
    if (token) headers.Authorization = `Bearer ${token}`;
    const r = await fetch(`${base}/api/ping`, { headers });
    return r.status;
  };

  test('同一個 VPN 出口 IP 上的兩個人各有自己的額度，互不影響', async () => {
    const vpn = '203.0.113.10';
    const a = sign('vpn-a');
    const b = sign('vpn-b');
    expect([await hit(vpn, a), await hit(vpn, a), await hit(vpn, a)]).toEqual([200, 200, 200]);
    expect(await hit(vpn, a)).toBe(429); // A 用完了
    expect([await hit(vpn, b), await hit(vpn, b), await hit(vpn, b)]).toEqual([200, 200, 200]);
    expect(await hit(vpn, b)).toBe(429);
    // 同一個 IP 上沒登入的請求（例如登入頁）也還有自己的額度
    expect(await hit(vpn)).toBe(200);
  });

  test('同一個人換 IP 不會多拿額度', async () => {
    const c = sign('roamer');
    expect([
      await hit('198.51.100.1', c),
      await hit('198.51.100.2', c),
      await hit('198.51.100.3', c),
    ]).toEqual([200, 200, 200]);
    expect(await hit('198.51.100.4', c)).toBe(429);
  });

  test('沒登入的請求仍然按 IP 限流；偽造 token 換不到新桶子', async () => {
    const ip = '192.0.2.77';
    expect([await hit(ip), await hit(ip), await hit(ip)]).toEqual([200, 200, 200]);
    expect(await hit(ip)).toBe(429);
    const forged = sign('anyone', { expiresIn: '1h' }, 'not-the-real-secret');
    expect(await hit(ip, forged)).toBe(429);
    expect(await hit(ip, sign('someone-else', { expiresIn: -10 }))).toBe(429);
  });
});
