/**
 * 補登 API client（services/api.ts 的 attendance.fixes）：
 * 路徑、body、回傳形狀，以及 request() 把 code、item 帶在例外上而 message 不變。
 * api.ts 用 import.meta 與 localStorage，這裡轉譯後換掉 import.meta、注入假的 fetch 與 localStorage。
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

function loadApi(fetchImpl) {
  const file = path.join(__dirname, '..', '..', 'services', 'api.ts');
  const src = fs.readFileSync(file, 'utf8').replace(/import\.meta/g, '({})');
  const code = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText;
  const store = { auth_token: 'tok' };
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => {
      store[k] = String(v);
    },
    removeItem: (k) => {
      delete store[k];
    },
  };
  const fakeRequire = (id) => {
    if (id === '../types') return { DEFAULT_DEPARTMENTS: [], DEFAULT_MENU_GROUPS: [] };
    return require(id);
  };
  const m = { exports: {} };
  new Function('module', 'exports', 'require', 'fetch', 'localStorage', code)(
    m,
    m.exports,
    fakeRequire,
    fetchImpl,
    localStorage
  );
  return m.exports;
}

function reply(status, body) {
  return Promise.resolve({
    ok: status >= 200 && status < 300,
    status,
    statusText: 'X',
    text: () => Promise.resolve(JSON.stringify(body)),
  });
}

describe('補登 API client', () => {
  let calls;
  let respond;
  let api;
  let errSpy;

  beforeEach(() => {
    calls = [];
    respond = () => reply(200, { success: true });
    api = loadApi((url, init) => {
      calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
      return respond(url, init);
    }).api;
    errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => errSpy.mockRestore());

  const REQ = { id: 'rq-1', status: 'PENDING', version: 1 };

  test('十個方法的路徑、方法、body 與回傳值', async () => {
    const F = api.attendance.fixes;

    respond = () =>
      reply(200, { success: true, nowIso: 'N', missing: [{ recordId: 'r1' }], requests: [REQ] });
    expect(await F.mine()).toEqual({
      nowIso: 'N',
      missing: [{ recordId: 'r1' }],
      requests: [REQ],
      absent: [],
    });

    respond = () => reply(200, { success: true, request: REQ });
    const body = {
      kind: 'CLOCK_OUT',
      recordId: 'r1',
      clockOut: '08:10',
      clockOutDate: '2026-12-15',
      reason: '忘了打',
    };
    expect(await F.submit(body)).toEqual(REQ);
    expect(await F.edit('rq-1', { version: 1, clockOut: '09:00', reason: '改' })).toEqual(REQ);
    expect(await F.withdraw('rq-1', 2)).toEqual(REQ);
    expect(await F.approve('rq-1', 3)).toEqual(REQ);
    expect(await F.reject('rq-1', 4, '時間不對')).toEqual(REQ);

    respond = () => reply(200, { success: true });
    expect(await F.seen('rq-1')).toBeUndefined();
    respond = () => reply(200, { success: true, count: 2 });
    expect(await F.prompt('r1')).toBe(2);
    respond = () => reply(200, { success: true });
    expect(await F.absentReply('2026-12-14', 'OTHER', '去看醫生')).toBeUndefined();
    respond = () => reply(200, { success: true, requests: [REQ] });
    expect(await F.review()).toEqual([REQ]);
    expect(await F.review('done')).toEqual([REQ]);

    expect(calls.map((c) => [c.method, c.url, c.body])).toEqual([
      ['GET', '/api/attendance/fixes/mine', undefined],
      ['POST', '/api/attendance/fixes', body],
      ['PUT', '/api/attendance/fixes/rq-1', { version: 1, clockOut: '09:00', reason: '改' }],
      ['POST', '/api/attendance/fixes/rq-1/withdraw', { version: 2 }],
      ['POST', '/api/attendance/fixes/rq-1/approve', { version: 3 }],
      ['POST', '/api/attendance/fixes/rq-1/reject', { version: 4, reason: '時間不對' }],
      ['POST', '/api/attendance/fixes/rq-1/seen', {}],
      ['POST', '/api/attendance/fixes/prompt', { recordId: 'r1' }],
      [
        'POST',
        '/api/attendance/fixes/absent-reply',
        { date: '2026-12-14', reply: 'OTHER', note: '去看醫生' },
      ],
      ['GET', '/api/attendance/fixes/review?status=pending', undefined],
      ['GET', '/api/attendance/fixes/review?status=done', undefined],
    ]);
  });

  test('錯誤：帶 status、code、item，message 仍是後端文字', async () => {
    const item = { recordId: 'r1', date: '2026-12-14' };
    respond = () =>
      reply(409, { success: false, error: '這天有漏打的下班卡', code: 'HAS_MISSING', item });
    let err;
    try {
      await api.attendance.fixes.submit({
        kind: 'FULL_DAY',
        date: '2026-12-14',
        clockIn: '08:00',
        clockOut: '17:00',
        reason: 'x',
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('這天有漏打的下班卡');
    expect(err.status).toBe(409);
    expect(err.code).toBe('HAS_MISSING');
    expect(err.item).toEqual(item);
  });

  test('既有 API 的錯誤形狀不變：沒有 code、item，message 不變', async () => {
    respond = () => reply(400, { success: false, error: '請填寫補登原因' });
    let err;
    try {
      await api.attendance.fixes.approve('rq-1', 1);
    } catch (e) {
      err = e;
    }
    expect(err.message).toBe('請填寫補登原因');
    expect(err.status).toBe(400);
    expect('code' in err).toBe(false);
    expect('item' in err).toBe(false);

    respond = () => reply(500, {});
    let err2;
    try {
      await api.attendance.getToday();
    } catch (e) {
      err2 = e;
    }
    expect(err2.message).toBe('API Error: X');
    expect(err2.status).toBe(500);
    expect('code' in err2).toBe(false);
  });
});
