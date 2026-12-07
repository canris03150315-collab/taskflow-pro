// C 席：對抗式測試。斷言寫「正確行為應該是什麼」；產品做錯就讓它紅著。
// 跑法：cd backend && npx jest tests/adversarial.test.js
const fs = require('fs');
const path = require('path');
const { createEnv, addDays, futureMonths, todayTaipei } = require('./adversarial.helper');
const policy = require('../dist/utils/leave-policy');

const ROOT = path.join(__dirname, '..', '..');

// ---- 前端靜態抽測的共用工具 ----
// 只轉譯 components/leave/leaveModel.ts 這一個檔（純函式、零 React 依賴），
// 不再靠元件原始碼的文字切段；元件怎麼拆都不影響。
const LEAVE_DIR = path.join(ROOT, 'components', 'leave');
function loadLeaveModel() {
  const ts = require('typescript');
  const code = ts.transpileModule(fs.readFileSync(path.join(LEAVE_DIR, 'leaveModel.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText;
  const m = { exports: {} };
  new Function('module', 'exports', 'require', code)(m, m.exports, require);
  return m.exports;
}
// components/leave 底下所有 .ts／.tsx 串成一份（給「不得出現／必須出現某段文字」的全域斷言用）
function readAllLeaveSrc() {
  const out = [];
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, f);
      if (fs.statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(f)) out.push(fs.readFileSync(p, 'utf8'));
    }
  };
  walk(LEAVE_DIR);
  return out.join('\n');
}

let E; // 整個檔案共用一個環境（schedules router 是模組層級單例，工廠只能呼叫一次）
let T;
const d = (n) => addDays(T, n);
let empSeq = 0;
async function newUser(role, dept, perms, extra) {
  const key = `${role.toLowerCase()}${++empSeq}`;
  await E.addUser(key, role, dept, perms, extra);
  return key;
}

beforeAll(async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  E = await createEnv({ withAi: true, withDepartments: true });
  T = todayTaipei();
  await E.addUser('boss', 'BOSS', 'Management');
  await E.addUser('mgr', 'MANAGER', 'Management');
  await E.addUser('supA', 'SUPERVISOR', 'A');
  await E.addUser('supB', 'SUPERVISOR', 'B');
  await E.addUser('supAperm', 'SUPERVISOR', 'A', ['APPROVE_LEAVES']);
  await E.addUser('empA', 'EMPLOYEE', 'A');
  await E.addUser('empB', 'EMPLOYEE', 'B');
  await E.addUser('supEmpty', 'SUPERVISOR', '');
  await E.addUser('empEmpty', 'EMPLOYEE', '');
  await E.addUser('supInactive', 'SUPERVISOR', 'A', null, { is_active: 0 });
});

afterAll(async () => {
  if (E) await E.close();
  jest.restoreAllMocks();
});

// ======================================================================
describe('權限繞過', () => {
  it('一般 EMPLOYEE 打每一支審核／調整／取消／規則端點都應 403（不可 2xx）', async () => {
    const victim = await newUser('EMPLOYEE', 'A');
    const lid = await E.insertLeave(E.U[victim].id, { dept: 'A', start: d(200), end: d(200) });
    const lidApproved = await E.insertLeave(E.U[victim].id, {
      dept: 'A',
      status: 'APPROVED',
      start: d(201),
      end: d(201),
    });
    const { m1 } = futureMonths();
    const sid = await E.insertSchedule(E.U[victim].id, {
      dept: 'A',
      year: m1.year,
      month: m1.month,
      days: [2],
    });
    const sidApproved = await E.insertSchedule(E.U[victim].id, {
      dept: 'A',
      year: m1.year,
      month: m1.month,
      days: [3],
      status: 'APPROVED',
    });
    const attempts = [
      ['POST', `/api/leaves/${lid}/approve`, {}],
      ['POST', `/api/leaves/${lid}/reject`, { approval_notes: 'x' }],
      ['DELETE', `/api/leaves/${lid}`],
      ['DELETE', `/api/leaves/${lidApproved}`],
      ['GET', `/api/leaves/${lid}`],
      ['PUT', '/api/leaves/rules/A', { max_concurrent_leaves: 9 }],
      ['POST', `/api/schedules/${sid}/approve`, {}],
      ['POST', `/api/schedules/${sid}/reject`, { review_notes: 'x' }],
      ['PUT', `/api/schedules/${sid}`, { selectedDays: [5] }],
      ['DELETE', `/api/schedules/${sid}`],
      ['DELETE', `/api/schedules/${sidApproved}`],
      ['PUT', '/api/schedules/rules/A', { max_days_per_month: 30 }],
    ];
    const got = [];
    for (const [m, u, b] of attempts) {
      const r = await E.call(m, u, 'empA', b);
      got.push(`${m} ${u.replace(/\/[LS]\d+-\w+/, '/:id')} -> ${r.status}`);
    }
    expect(got.filter((g) => !/-> 403$/.test(g))).toEqual([]);
    expect(E.leaveRow(lid).status).toBe('PENDING');
    expect(E.scheduleRow(sid).status).toBe('PENDING');
  });

  it.each([
    ['JSON 字串常值 "APPROVE_LEAVES"', '"APPROVE_LEAVES"'],
    ['字串 "null"', 'null'],
    ['巢狀陣列 [["APPROVE_LEAVES"]]', '[["APPROVE_LEAVES"]]'],
    ['物件 {"0":"APPROVE_LEAVES"}', '{"0":"APPROVE_LEAVES","length":1}'],
    [
      '超長陣列（10 萬個無關權限）',
      JSON.stringify(Array.from({ length: 100000 }, (_, i) => `P${i}`)),
    ],
    ['大小寫不同 "approve_leaves"', '["approve_leaves"]'],
    ['非 JSON 原始字串 APPROVE_LEAVES', 'APPROVE_LEAVES'],
  ])('EMPLOYEE 的 permissions 為怪型別（%s）不可取得審核權', async (_label, raw) => {
    const key = await newUser('EMPLOYEE', 'A', raw);
    const owner = await newUser('EMPLOYEE', 'A');
    const lid = await E.insertLeave(E.U[owner].id, { dept: 'A', start: d(210), end: d(210) });
    const r = await E.call('POST', `/api/leaves/${lid}/approve`, key, {});
    expect(r.status).not.toBe(200);
    expect(E.leaveRow(lid).status).toBe('PENDING');
  });

  it('停用帳號（is_active=0）的主管拿舊 token 批假應 403', async () => {
    const lid = await E.insertLeave(E.U.empA.id, { dept: 'A', start: d(220), end: d(220) });
    const r = await E.call('POST', `/api/leaves/${lid}/approve`, 'supInactive', {});
    expect(r.status).toBe(403);
    expect(E.leaveRow(lid).status).toBe('PENDING');
  });

  it('部門為空字串的主管不應被當成「空字串部門」的主管：看不到也批不了部門為空的員工的單', async () => {
    const lid = await E.insertLeave(E.U.empEmpty.id, { dept: '', start: d(230), end: d(230) });
    const list = await E.call('GET', '/api/leaves', 'supEmpty');
    expect(list.status).toBe(200);
    expect(list.json.map((x) => x.id)).not.toContain(lid);
    const r = await E.call('POST', `/api/leaves/${lid}/approve`, 'supEmpty', {});
    expect(r.status).toBe(403);
    expect(E.leaveRow(lid).status).toBe('PENDING');
  });

  it('部門為空字串的主管批「已刪除使用者、單上部門為空」的孤兒單應 403', async () => {
    const lid = await E.insertLeave('u-ghost-empty', { dept: '', start: d(231), end: d(231) });
    const r = await E.call('POST', `/api/leaves/${lid}/approve`, 'supEmpty', {});
    expect(r.status).toBe(403);
  });

  it('已刪除使用者留下的單：清單可見性與能否批准一致（單上部門 A → supA 看得到也批得了，supB 都不行）', async () => {
    const lid = await E.insertLeave('u-ghost-A', { dept: 'A', start: d(232), end: d(232) });
    const la = await E.call('GET', '/api/leaves', 'supA');
    const lb = await E.call('GET', '/api/leaves', 'supB');
    expect(la.json.map((x) => x.id)).toContain(lid);
    expect(lb.json.map((x) => x.id)).not.toContain(lid);
    expect((await E.call('POST', `/api/leaves/${lid}/approve`, 'supB', {})).status).toBe(403);
    expect((await E.call('POST', `/api/leaves/${lid}/approve`, 'supA', {})).status).toBe(200);
  });

  it('已刪除使用者、單上 department_id 為 NULL：DEPT 主管看不到也批不了（不因 null===undefined 類比較放行）', async () => {
    const id = 'Lnull-' + Date.now();
    E.db.db
      .prepare(
        `INSERT INTO leave_requests (id,user_id,department_id,leave_type,start_date,end_date,days,status) VALUES (?,?,?,?,?,?,?,?)`
      )
      .run(id, 'u-ghost-null', null, 'ANNUAL', d(233), d(233), 1, 'PENDING');
    expect((await E.call('POST', `/api/leaves/${id}/approve`, 'supA', {})).status).toBe(403);
    const la = await E.call('GET', '/api/leaves', 'supA');
    expect(la.json.map((x) => x.id)).not.toContain(id);
  });

  it('沒有 Bearer token、亂簽的 token、簽給不存在使用者的 token 都應 401', async () => {
    const lid = await E.insertLeave(E.U.empA.id, { dept: 'A', start: d(234), end: d(234) });
    expect((await E.call('POST', `/api/leaves/${lid}/approve`, null, {})).status).toBe(401);
    expect(
      (await E.rawCall('POST', `/api/leaves/${lid}/approve`, 'not.a.jwt', { body: {} })).status
    ).toBe(401);
    const jwt = require('jsonwebtoken');
    const forged = jwt.sign({ id: 'u-boss' }, 'wrong-secret');
    expect(
      (await E.rawCall('POST', `/api/leaves/${lid}/approve`, forged, { body: {} })).status
    ).toBe(401);
    const ghost = jwt.sign(
      { id: 'u-nobody', role: 'BOSS' },
      process.env.JWT_SECRET || 'your-secret-key-change-in-production'
    );
    expect(
      (await E.rawCall('POST', `/api/leaves/${lid}/approve`, ghost, { body: {} })).status
    ).toBe(401);
  });
});

// ======================================================================
describe('狀態機與並行', () => {
  it('同一張單並行 approve＋reject：恰好一個成功，最終狀態等於成功的那個', async () => {
    const lid = await E.insertLeave(E.U.empA.id, { dept: 'A', start: d(300), end: d(300) });
    const [a, r] = await Promise.all([
      E.call('POST', `/api/leaves/${lid}/approve`, 'supA', {}),
      E.call('POST', `/api/leaves/${lid}/reject`, 'supAperm', { approval_notes: 'no' }),
    ]);
    const ok = [a, r].filter((x) => x.status === 200);
    expect(ok).toHaveLength(1);
    expect([a.status, r.status].every((s) => [200, 400, 409].includes(s))).toBe(true);
    expect(E.leaveRow(lid).status).toBe(a.status === 200 ? 'APPROVED' : 'REJECTED');
  });

  it('同一張單並行 approve＋本人 DELETE：不得 500，最終狀態與回應一致', async () => {
    const owner = await newUser('EMPLOYEE', 'A');
    const lid = await E.insertLeave(E.U[owner].id, { dept: 'A', start: d(301), end: d(301) });
    const [a, del] = await Promise.all([
      E.call('POST', `/api/leaves/${lid}/approve`, 'supA', {}),
      E.call('DELETE', `/api/leaves/${lid}`, owner),
    ]);
    expect([a.status, del.status]).not.toContain(500);
    const st = E.leaveRow(lid).status;
    if (del.status === 200) expect(st).toBe('CANCELLED');
    else expect(st).toBe('APPROVED');
  });

  it.each(['CANCELLED', 'REJECTED', 'APPROVED'])(
    '狀態 %s 的單：approve／reject 一律 400/409，不改資料',
    async (status) => {
      const lid = await E.insertLeave(E.U.empA.id, {
        dept: 'A',
        status,
        start: d(310),
        end: d(310),
      });
      const a = await E.call('POST', `/api/leaves/${lid}/approve`, 'supA', {});
      const r = await E.call('POST', `/api/leaves/${lid}/reject`, 'supA', { approval_notes: 'x' });
      expect([400, 409]).toContain(a.status);
      expect([400, 409]).toContain(r.status);
      expect(E.leaveRow(lid).status).toBe(status);
    }
  );

  it.each(['CANCELLED', 'REJECTED'])(
    '狀態 %s 的單：本人與主管 DELETE 都應 400，不覆蓋紀錄',
    async (status) => {
      const lid = await E.insertLeave(E.U.empA.id, {
        dept: 'A',
        status,
        start: d(311),
        end: d(311),
      });
      expect((await E.call('DELETE', `/api/leaves/${lid}`, 'empA')).status).toBe(400);
      expect((await E.call('DELETE', `/api/leaves/${lid}`, 'supA')).status).toBe(400);
      expect(E.leaveRow(lid).status).toBe(status);
    }
  );

  it('取消已批准的單後，再申請同日期應成功（CANCELLED 不擋重疊）', async () => {
    const owner = await newUser('EMPLOYEE', 'A');
    const r1 = await E.call('POST', '/api/leaves', owner, {
      leave_type: 'ANNUAL',
      start_date: d(320),
      end_date: d(321),
    });
    expect(r1.status).toBe(200);
    expect((await E.call('POST', `/api/leaves/${r1.json.id}/approve`, 'supA', {})).status).toBe(
      200
    );
    expect((await E.call('DELETE', `/api/leaves/${r1.json.id}`, owner)).status).toBe(200);
    const r2 = await E.call('POST', '/api/leaves', owner, {
      leave_type: 'ANNUAL',
      start_date: d(320),
      end_date: d(321),
    });
    expect(r2.status).toBe(200);
  });

  it('同一人並行送兩張重疊的假單：只能有一張成功（另一張 409）', async () => {
    const owner = await newUser('EMPLOYEE', 'A');
    const rs = await Promise.all([
      E.call('POST', '/api/leaves', owner, {
        leave_type: 'SICK',
        start_date: d(330),
        end_date: d(332),
      }),
      E.call('POST', '/api/leaves', owner, {
        leave_type: 'SICK',
        start_date: d(331),
        end_date: d(333),
      }),
      E.call('POST', '/api/leaves', owner, {
        leave_type: 'SICK',
        start_date: d(332),
        end_date: d(332),
      }),
    ]);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    expect(rs.filter((r) => r.status === 409)).toHaveLength(2);
  });

  it('同一人並行送同月兩張排假：只能有一張成功', async () => {
    const owner = await newUser('EMPLOYEE', 'A');
    const { m2 } = futureMonths();
    const rs = await Promise.all([
      E.call('POST', '/api/schedules', owner, {
        year: m2.year,
        month: m2.month,
        selectedDays: [1],
      }),
      E.call('POST', '/api/schedules', owner, {
        year: m2.year,
        month: m2.month,
        selectedDays: [2],
      }),
    ]);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it('PENDING 單（無衝突）帶 conflict_override:true 批准，不應被記成「覆蓋衝突」', async () => {
    const lid = await E.insertLeave(E.U.empA.id, { dept: 'A', start: d(340), end: d(340) });
    const r = await E.call('POST', `/api/leaves/${lid}/approve`, 'supA', {
      conflict_override: true,
    });
    expect(r.status).toBe(200);
    expect(E.leaveRow(lid).conflict_override).toBe(0);
  });

  it('PENDING 單帶 conflict_override:"false"（字串）批准，不應被記成覆蓋衝突', async () => {
    const lid = await E.insertLeave(E.U.empA.id, { dept: 'A', start: d(341), end: d(341) });
    const r = await E.call('POST', `/api/leaves/${lid}/approve`, 'supA', {
      conflict_override: 'false',
    });
    expect(r.status).toBe(200);
    expect(E.leaveRow(lid).conflict_override).toBe(0);
  });

  it('本人不應能把「已經休完」（結束日早於今天）的已批准假單取消掉，抹掉休假紀錄', async () => {
    const owner = await newUser('EMPLOYEE', 'A');
    const lid = await E.insertLeave(E.U[owner].id, {
      dept: 'A',
      status: 'APPROVED',
      start: d(-10),
      end: d(-8),
    });
    const r = await E.call('DELETE', `/api/leaves/${lid}`, owner);
    expect(r.status).toBe(400);
    expect(E.leaveRow(lid).status).toBe('APPROVED');
  });
});

// ======================================================================
describe('輸入攻擊（請假）', () => {
  it.each([
    ['2月30日', '2027-02-30'],
    ['13月', '2027-13-01'],
    ['全零', '0000-00-00'],
    ['0099 年（Date.UTC 兩位數年陷阱）', '0099-01-01'],
    ['帶時間', '2027-01-05T00:00:00'],
    ['前置空白', ' 2027-01-05'],
    ['尾端換行', '2027-01-05\n'],
    ['未補零', '2027-1-5'],
    ['全形數字', '２０２７-01-05'],
    ['陣列', ['2027-01-05']],
    ['物件', { toString: '2027-01-05' }],
    ['數字', 20270105],
  ])('start_date 為 %s 應 400', async (_l, v) => {
    const r = await E.call('POST', '/api/leaves', 'empB', {
      leave_type: 'SICK',
      start_date: v,
      end_date: '2027-01-06',
    });
    expect(r.status).toBe(400);
  });

  it.each([
    ['物件', { code: 'ANNUAL' }],
    ['陣列', ['ANNUAL']],
    ['超長字串', 'A'.repeat(100000)],
    ['__proto__', '__proto__'],
    ['constructor', 'constructor'],
    ['hasOwnProperty', 'hasOwnProperty'],
    ['小寫代碼 annual', 'annual'],
  ])('leave_type 為 %s 應 400', async (_l, v) => {
    const r = await E.call('POST', '/api/leaves', 'empB', {
      leave_type: v,
      start_date: d(400),
      end_date: d(400),
    });
    expect(r.status).toBe(400);
  });

  it.each([
    ['物件', { a: 1 }],
    ['布林', true],
    ['陣列', ['a', 'b']],
  ])('reason 為 %s 應 400（不是 500）', async (_l, v) => {
    const owner = await newUser('EMPLOYEE', 'B');
    const r = await E.call('POST', '/api/leaves', owner, {
      leave_type: 'SICK',
      start_date: d(401),
      end_date: d(401),
      reason: v,
    });
    expect(r.status).toBe(400);
  });

  it('proxy_user_id 為物件應 400（不是 500）', async () => {
    const owner = await newUser('EMPLOYEE', 'B');
    const r = await E.call('POST', '/api/leaves', owner, {
      leave_type: 'SICK',
      start_date: d(402),
      end_date: d(402),
      proxy_user_id: { x: 1 },
    });
    expect(r.status).toBe(400);
  });

  it('reason 1MB 應被拒（400/413），不應整段寫進資料庫再廣播給所有主管', async () => {
    const owner = await newUser('EMPLOYEE', 'B');
    const r = await E.call('POST', '/api/leaves', owner, {
      leave_type: 'SICK',
      start_date: d(403),
      end_date: d(403),
      reason: 'x'.repeat(1024 * 1024),
    });
    expect([400, 413]).toContain(r.status);
  });

  it('reason 含 HTML、引號、SQL 片段：參數化寫入、原樣存回，資料表不受影響', async () => {
    const owner = await newUser('EMPLOYEE', 'B');
    const evil = `<img src=x onerror=alert(1)> '"; DROP TABLE leave_requests; -- \u0000`;
    const before = E.db.db.prepare('SELECT COUNT(*) c FROM leave_requests').get().c;
    const r = await E.call('POST', '/api/leaves', owner, {
      leave_type: 'SICK',
      start_date: d(404),
      end_date: d(404),
      reason: evil,
    });
    expect(r.status).toBe(200);
    expect(E.leaveRow(r.json.id).reason).toBe(evil);
    expect(E.db.db.prepare('SELECT COUNT(*) c FROM leave_requests').get().c).toBe(before + 1);
  });

  it('駁回備註只有空白／全形空白／換行 應 400', async () => {
    const lid = await E.insertLeave(E.U.empA.id, { dept: 'A', start: d(405), end: d(405) });
    for (const notes of ['   ', '\n\t', '　']) {
      const r = await E.call('POST', `/api/leaves/${lid}/reject`, 'supA', {
        approval_notes: notes,
      });
      expect(r.status).toBe(400);
    }
    expect(E.leaveRow(lid).status).toBe('PENDING');
  });

  it('approve 帶 approval_notes 為物件應 400（不是 500）', async () => {
    const lid = await E.insertLeave(E.U.empA.id, { dept: 'A', start: d(406), end: d(406) });
    const r = await E.call('POST', `/api/leaves/${lid}/approve`, 'supA', {
      approval_notes: { a: 1 },
    });
    expect(r.status).toBe(400);
    expect(E.leaveRow(lid).status).toBe('PENDING');
  });

  it(':id 帶 SQL 片段：GET／approve／DELETE 都 404，資料不變', async () => {
    const before = E.db.db
      .prepare("SELECT COUNT(*) c FROM leave_requests WHERE status='PENDING'")
      .get().c;
    for (const bad of ["x' OR '1'='1", '1;DELETE FROM leave_requests']) {
      const enc = encodeURIComponent(bad);
      expect((await E.rawCall('GET', `/api/leaves/${bad}`, 'boss')).status).toBe(404);
      expect((await E.call('POST', `/api/leaves/${enc}/approve`, 'boss', {})).status).toBe(404);
      expect((await E.call('DELETE', `/api/leaves/${enc}`, 'boss')).status).toBe(404);
    }
    expect(
      E.db.db.prepare("SELECT COUNT(*) c FROM leave_requests WHERE status='PENDING'").get().c
    ).toBe(before);
  });

  it('body 為空、text/plain、壞掉的 JSON：一律 4xx 不 500', async () => {
    const r1 = await E.rawCall('POST', '/api/leaves', 'empB');
    const r2 = await E.rawCall('POST', '/api/leaves', 'empB', {
      body: 'leave_type=SICK',
      contentType: 'text/plain',
    });
    const r3 = await E.rawCall('POST', '/api/leaves', 'empB', {
      body: '{"leave_type":',
      contentType: 'application/json',
    });
    const lid = await E.insertLeave(E.U.empA.id, { dept: 'A', start: d(407), end: d(407) });
    const r4 = await E.rawCall('POST', `/api/leaves/${lid}/reject`, 'supA');
    const r5 = await E.rawCall('PUT', '/api/leaves/rules/A', 'supA', { body: '[1,2]' });
    for (const r of [r1, r2, r3, r4]) expect(r.status).toBeGreaterThanOrEqual(400);
    for (const r of [r1, r2, r3, r4, r5]) expect(r.status).toBeLessThan(500);
  });
});

// ======================================================================
describe('日期邏輯', () => {
  it('todayTaipei 在 UTC 15:59:59 仍是當天、16:00:00 跳到隔天（跨年）', () => {
    const spy = jest.spyOn(Date, 'now');
    spy.mockReturnValue(Date.UTC(2026, 11, 31, 15, 59, 59, 999));
    expect(policy.todayTaipei()).toBe('2026-12-31');
    spy.mockReturnValue(Date.UTC(2026, 11, 31, 16, 0, 0, 0));
    expect(policy.todayTaipei()).toBe('2027-01-01');
    spy.mockRestore();
  });

  it('台北 12/31 23:59 申請 12/31 可以；台北 1/1 00:00 再申請 12/31 應 400（過去日期）', async () => {
    const spy = jest.spyOn(Date, 'now');
    try {
      const u1 = await newUser('EMPLOYEE', 'B');
      spy.mockReturnValue(Date.UTC(2026, 11, 31, 15, 59, 59));
      const ok = await E.call('POST', '/api/leaves', u1, {
        leave_type: 'SICK',
        start_date: '2026-12-31',
        end_date: '2026-12-31',
      });
      expect(ok.status).toBe(200);
      const u2 = await newUser('EMPLOYEE', 'B');
      spy.mockReturnValue(Date.UTC(2026, 11, 31, 16, 0, 0));
      const bad = await E.call('POST', '/api/leaves', u2, {
        leave_type: 'SICK',
        start_date: '2026-12-31',
        end_date: '2026-12-31',
      });
      expect(bad.status).toBe(400);
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    ['閏年跨 2/29', '2028-02-28', '2028-03-01', 3],
    ['平年 2/28→3/1', '2027-02-28', '2027-03-01', 2],
    ['跨年', '2027-12-31', '2028-01-01', 2],
    ['閏日單日', '2028-02-29', '2028-02-29', 1],
    ['跨月 1/31→2/1', '2027-01-31', '2027-02-01', 2],
    ['整年', '2027-01-01', '2027-12-31', 365],
  ])('days 後端重算：%s', async (_l, s, e, days) => {
    const owner = await newUser('EMPLOYEE', 'B');
    const r = await E.call('POST', '/api/leaves', owner, {
      leave_type: 'ANNUAL',
      start_date: s,
      end_date: e,
      days: 999,
    });
    expect(r.status).toBe(200);
    expect(r.json.days).toBe(days);
  });

  it('平年 2027-02-29 應 400', async () => {
    const r = await E.call('POST', '/api/leaves', 'empB', {
      leave_type: 'ANNUAL',
      start_date: '2027-02-29',
      end_date: '2027-02-29',
    });
    expect(r.status).toBe(400);
  });

  it('重疊邊界：頭尾同一天、包含、被包含都 409；相鄰不重疊 200', async () => {
    const owner = await newUser('EMPLOYEE', 'B');
    const base = await E.call('POST', '/api/leaves', owner, {
      leave_type: 'ANNUAL',
      start_date: '2027-03-10',
      end_date: '2027-03-12',
    });
    expect(base.status).toBe(200);
    const cases = [
      ['2027-03-12', '2027-03-14', 409],
      ['2027-03-08', '2027-03-10', 409],
      ['2027-03-09', '2027-03-13', 409],
      ['2027-03-11', '2027-03-11', 409],
      ['2027-03-10', '2027-03-12', 409],
    ];
    for (const [s, e, code] of cases) {
      const r = await E.call('POST', '/api/leaves', owner, {
        leave_type: 'SICK',
        start_date: s,
        end_date: e,
      });
      expect([s, e, r.status]).toEqual([s, e, code]);
    }
    expect(
      (
        await E.call('POST', '/api/leaves', owner, {
          leave_type: 'SICK',
          start_date: '2027-03-13',
          end_date: '2027-03-13',
        })
      ).status
    ).toBe(200);
    expect(
      (
        await E.call('POST', '/api/leaves', owner, {
          leave_type: 'SICK',
          start_date: '2027-03-07',
          end_date: '2027-03-09',
        })
      ).status
    ).toBe(200);
  });

  it('同一人另有 CONFLICT 舊單時，新申請同日期不被擋（規格：重疊不計 CONFLICT）', async () => {
    const owner = await newUser('EMPLOYEE', 'B');
    await E.insertLeave(E.U[owner].id, {
      dept: 'B',
      status: 'CONFLICT',
      start: '2027-04-01',
      end: '2027-04-01',
    });
    const r = await E.call('POST', '/api/leaves', owner, {
      leave_type: 'SICK',
      start_date: '2027-04-01',
      end_date: '2027-04-01',
    });
    expect(r.status).toBe(200);
  });
});

// ======================================================================
describe('排假', () => {
  it.each([
    ['字串數字 "3"', '{"year":Y,"month":M,"selectedDays":["3"]}', 400],
    ['浮點 3.5', '{"year":Y,"month":M,"selectedDays":[3.5]}', 400],
    ['負數', '{"year":Y,"month":M,"selectedDays":[-1]}', 400],
    ['null', '{"year":Y,"month":M,"selectedDays":null}', 400],
    ['陣列內 null', '{"year":Y,"month":M,"selectedDays":[null]}', 400],
    ['物件', '{"year":Y,"month":M,"selectedDays":{"0":3,"length":1}}', 400],
    ['month 字串', '{"year":Y,"month":"M","selectedDays":[3]}', 400],
    ['year 字串', '{"year":"Y","month":M,"selectedDays":[3]}', 400],
    ['month 0', '{"year":Y,"month":0,"selectedDays":[3]}', 400],
    ['month 13', '{"year":Y,"month":13,"selectedDays":[3]}', 400],
  ])('POST 排假 %s → %s', async (_l, tpl, code) => {
    const owner = await newUser('EMPLOYEE', 'B');
    const { m1 } = futureMonths();
    const body = tpl.replace(/Y/g, String(m1.year)).replace(/M/g, String(m1.month));
    const r = await E.rawCall('POST', '/api/schedules', owner, { body });
    expect(r.status).toBe(code);
  });

  it('POST 排假 3.0（JSON 會解析成整數 3）可接受', async () => {
    const owner = await newUser('EMPLOYEE', 'B');
    const { m1 } = futureMonths();
    const r = await E.rawCall('POST', '/api/schedules', owner, {
      body: `{"year":${m1.year},"month":${m1.month},"selectedDays":[3.0]}`,
    });
    expect(r.status).toBe(200);
  });

  it('超大 selectedDays 陣列（20 萬筆）應快速 400，不 500', async () => {
    const owner = await newUser('EMPLOYEE', 'B');
    const { m1 } = futureMonths();
    const big = Array.from({ length: 200000 }, (_, i) => (i % 28) + 1);
    const r = await E.call('POST', '/api/schedules', owner, {
      year: m1.year,
      month: m1.month,
      selectedDays: big,
    });
    expect(r.status).toBe(400);
  });

  it('2 月 29／30：2028 閏年 29 日可、30 日不可；2027 平年 29 日不可', async () => {
    const a = await newUser('EMPLOYEE', 'B');
    expect(
      (await E.call('POST', '/api/schedules', a, { year: 2028, month: 2, selectedDays: [29] }))
        .status
    ).toBe(200);
    const b = await newUser('EMPLOYEE', 'B');
    expect(
      (await E.call('POST', '/api/schedules', b, { year: 2028, month: 2, selectedDays: [30] }))
        .status
    ).toBe(400);
    expect(
      (await E.call('POST', '/api/schedules', b, { year: 2027, month: 2, selectedDays: [29] }))
        .status
    ).toBe(400);
  });

  it('同月重送：前一張被駁回／撤回／取消後都可以再送', async () => {
    const { m1 } = futureMonths();
    // 駁回
    const u1 = await newUser('EMPLOYEE', 'A');
    const s1 = await E.call('POST', '/api/schedules', u1, {
      year: m1.year,
      month: m1.month,
      selectedDays: [4],
    });
    expect(
      (
        await E.call('POST', `/api/schedules/${s1.json.schedule.id}/reject`, 'supA', {
          review_notes: 'no',
        })
      ).status
    ).toBe(200);
    expect(
      (
        await E.call('POST', '/api/schedules', u1, {
          year: m1.year,
          month: m1.month,
          selectedDays: [5],
        })
      ).status
    ).toBe(200);
    // 撤回
    const u2 = await newUser('EMPLOYEE', 'A');
    const s2 = await E.call('POST', '/api/schedules', u2, {
      year: m1.year,
      month: m1.month,
      selectedDays: [4],
    });
    expect((await E.call('DELETE', `/api/schedules/${s2.json.schedule.id}`, u2)).status).toBe(200);
    expect(
      (
        await E.call('POST', '/api/schedules', u2, {
          year: m1.year,
          month: m1.month,
          selectedDays: [5],
        })
      ).status
    ).toBe(200);
    // 取消
    const u3 = await newUser('EMPLOYEE', 'A');
    const s3 = await E.call('POST', '/api/schedules', u3, {
      year: m1.year,
      month: m1.month,
      selectedDays: [4],
    });
    expect(
      (await E.call('POST', `/api/schedules/${s3.json.schedule.id}/approve`, 'supA', {})).status
    ).toBe(200);
    expect((await E.call('DELETE', `/api/schedules/${s3.json.schedule.id}`, 'supA')).status).toBe(
      200
    );
    expect(
      (
        await E.call('POST', '/api/schedules', u3, {
          year: m1.year,
          month: m1.month,
          selectedDays: [5],
        })
      ).status
    ).toBe(200);
  });

  it('主管調整（PUT）把天數調到超過每月上限（預設 8）應 400', async () => {
    const owner = await newUser('EMPLOYEE', 'A');
    const { m3 } = futureMonths();
    const s = await E.call('POST', '/api/schedules', owner, {
      year: m3.year,
      month: m3.month,
      selectedDays: [1, 2],
    });
    expect(s.status).toBe(200);
    const r = await E.call('PUT', `/api/schedules/${s.json.schedule.id}`, 'supA', {
      selectedDays: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    });
    expect(r.status).toBe(400);
    expect(E.scheduleRow(s.json.schedule.id).total_days).toBe(2);
  });

  it('調整已被本人撤回（刪除）的排假應 404', async () => {
    const owner = await newUser('EMPLOYEE', 'A');
    const { m3 } = futureMonths();
    const s = await E.call('POST', '/api/schedules', owner, {
      year: m3.year,
      month: m3.month,
      selectedDays: [6],
    });
    await E.call('DELETE', `/api/schedules/${s.json.schedule.id}`, owner);
    expect(
      (await E.call('PUT', `/api/schedules/${s.json.schedule.id}`, 'supA', { selectedDays: [7] }))
        .status
    ).toBe(404);
  });

  it('DELETE 別人的 PENDING 排假：同部門員工 403、同部門主管 400（只能駁回），資料都還在', async () => {
    const owner = await newUser('EMPLOYEE', 'A');
    const { m3 } = futureMonths();
    const s = await E.call('POST', '/api/schedules', owner, {
      year: m3.year,
      month: m3.month,
      selectedDays: [8],
    });
    const sid = s.json.schedule.id;
    expect((await E.call('DELETE', `/api/schedules/${sid}`, 'empA')).status).toBe(403);
    expect((await E.call('DELETE', `/api/schedules/${sid}`, 'supA')).status).toBe(400);
    expect(E.scheduleRow(sid)).toBeTruthy();
  });

  it('MANAGER 跨部門每個動作都可；無權限 SUPERVISOR 跨部門每個動作都 403', async () => {
    const { m3 } = futureMonths();
    const ownerB = await newUser('EMPLOYEE', 'B');
    const s = await E.call('POST', '/api/schedules', ownerB, {
      year: m3.year,
      month: m3.month,
      selectedDays: [9],
    });
    const sid = s.json.schedule.id;
    expect(
      (await E.call('PUT', `/api/schedules/${sid}`, 'supA', { selectedDays: [10] })).status
    ).toBe(403);
    expect((await E.call('POST', `/api/schedules/${sid}/approve`, 'supA', {})).status).toBe(403);
    expect(
      (await E.call('POST', `/api/schedules/${sid}/reject`, 'supA', { review_notes: 'x' })).status
    ).toBe(403);
    expect(
      (await E.call('PUT', `/api/schedules/${sid}`, 'mgr', { selectedDays: [10] })).status
    ).toBe(200);
    expect((await E.call('POST', `/api/schedules/${sid}/approve`, 'mgr', {})).status).toBe(200);
    expect((await E.call('DELETE', `/api/schedules/${sid}`, 'supA')).status).toBe(403);
    expect((await E.call('DELETE', `/api/schedules/${sid}`, 'mgr')).status).toBe(200);
    expect(E.scheduleRow(sid).status).toBe('CANCELLED');
  });

  it.each([
    ['非數字字串', { max_days_per_month: 'abc' }, 400],
    ['布林', { max_days_per_month: true }, 400],
    ['陣列', { max_days_per_month: [5] }, 400],
    ['null', { min_on_duty_staff: null }, 400],
    ['小數', { submission_deadline: 2.5 }, 400],
    ['負數字串', { submission_deadline: '-1' }, 400],
  ])('排假規則 PUT %s → %s', async (_l, body, code) => {
    const r = await E.call('PUT', '/api/schedules/rules/B', 'supB', body);
    expect(r.status).toBe(code);
  });

  it('排假規則 PUT 空 body：200 且不改既有值', async () => {
    await E.call('PUT', '/api/schedules/rules/B', 'supB', { max_days_per_month: 6 });
    const r = await E.call('PUT', '/api/schedules/rules/B', 'supB', {});
    expect(r.status).toBe(200);
    expect(r.json.rules.max_days_per_month).toBe(6);
  });

  it('排假規則 submission_deadline 應落在 1–31，max_days_per_month 不應超過 31（例：99999 應 400）', async () => {
    const r1 = await E.call('PUT', '/api/schedules/rules/B', 'supB', {
      submission_deadline: 99999,
    });
    const r2 = await E.call('PUT', '/api/schedules/rules/B', 'supB', { max_days_per_month: 99999 });
    expect(r1.status).toBe(400);
    expect(r2.status).toBe(400);
  });

  it('GET 排假規則帶怪部門 id（SQL 片段、路徑字元）回預設值且不寫入', async () => {
    const before = E.db.db.prepare('SELECT COUNT(*) c FROM schedule_rules').get().c;
    for (const bad of ["'; DROP TABLE schedule_rules;--", '..%2F..%2Fetc', '%00']) {
      const r = await E.rawCall('GET', `/api/schedules/rules/${encodeURIComponent(bad)}`, 'empA');
      expect(r.status).toBe(200);
      expect(r.json.max_days_per_month).toBe(8);
    }
    expect(E.db.db.prepare('SELECT COUNT(*) c FROM schedule_rules').get().c).toBe(before);
  });

  it('不可送「已經過去的月份」的排假（例：上個月）', async () => {
    const owner = await newUser('EMPLOYEE', 'A');
    const { prev } = futureMonths();
    const r = await E.call('POST', '/api/schedules', owner, {
      year: prev.year,
      month: prev.month,
      selectedDays: [1],
    });
    expect(r.status).toBe(400);
  });

  // 裁決改寫：後端規則權限不改（非本部門的 SUPERVISOR＋APPROVE_LEAVES 仍是 403）；
  // 由前端保證：只有 BOSS／MANAGER 才對「所選部門」存規則，其他人一律存自己部門，且看別的部門時不顯示規則鈕。
  it('SUPERVISOR＋APPROVE_LEAVES 對別的部門（B）存排假規則：後端維持 403；前端目標部門只在 BOSS／MANAGER 時用 selectedDepartment', async () => {
    const r = await E.call('PUT', '/api/schedules/rules/B', 'supAperm', { max_days_per_month: 7 });
    expect(r.status).toBe(403);
    // 重組後：判斷搬進 leaveModel.ts 的 canPickRuleDept／getRuleTargetDept，頁面（LeavePage）用它們算 ruleTargetDept
    const view = readAllLeaveSrc();
    const modelSrc = fs.readFileSync(path.join(LEAVE_DIR, 'leaveModel.ts'), 'utf8');
    const m = view.match(/const ruleTargetDept = ([^;]+);/);
    expect(m).toBeTruthy();
    expect(m[1]).toMatch(/getRuleTargetDept\(currentUser,\s*selectedDepartment\)/);
    expect(modelSrc).toMatch(
      /canPickRuleDept\(currentUser\)\s*\?\s*selectedDepartment\s*:\s*currentUser\.department/
    );
    expect(modelSrc).toMatch(
      /const canPickRuleDept = \(currentUser: User\): boolean =>\s*currentUser\.role === 'BOSS' \|\| currentUser\.role === 'MANAGER'/
    );
    expect(view).toMatch(/updateRules\(ruleTargetDept,/);
    // 行為驗證（比原本的文字比對更強）：只有 BOSS／MANAGER 用所選部門
    const model = loadLeaveModel();
    for (const role of ['BOSS', 'MANAGER', 'SUPERVISOR', 'EMPLOYEE']) {
      const u = { id: 'me', role, department: 'A', permissions: ['APPROVE_LEAVES'] };
      expect(model.getRuleTargetDept(u, 'B')).toBe(
        role === 'BOSS' || role === 'MANAGER' ? 'B' : 'A'
      );
    }
  });

  it('主管取消「上個月」已批准的排假：後端 400（前端卻顯示刪除鈕，見報告）', async () => {
    const owner = await newUser('EMPLOYEE', 'A');
    const { prev } = futureMonths();
    const sid = await E.insertSchedule(E.U[owner].id, {
      dept: 'A',
      year: prev.year,
      month: prev.month,
      days: [1],
      status: 'APPROVED',
    });
    const r = await E.call('DELETE', `/api/schedules/${sid}`, 'supA');
    expect(r.status).toBe(400); // 後端行為本身合理；不一致在前端
  });
});

// ======================================================================
describe('回歸', () => {
  it('db.run() 回傳 {changes, lastInsertRowid}', async () => {
    const r = await E.db.run("UPDATE leave_requests SET updated_at = updated_at WHERE id = 'nope'");
    expect(r).toEqual(expect.objectContaining({ changes: 0 }));
  });

  it('backend/dist 沒有把 db.run() 的回傳值拿去 res.json 或當 if 條件的呼叫端（靜態掃描）', () => {
    const dist = path.join(__dirname, '..', 'dist');
    const hits = [];
    const walk = (dir) => {
      for (const f of fs.readdirSync(dir)) {
        const p = path.join(dir, f);
        if (fs.statSync(p).isDirectory()) walk(p);
        else if (f.endsWith('.js')) {
          const src = fs.readFileSync(p, 'utf8');
          const re =
            /(json\(\s*(await\s+)?[\w.]*db\.run\(|if\s*\(\s*!?\s*(await\s+)?[\w.]*db\.run\(|[^?\n]\?[ \t]+(await[ \t]+)?[\w.]*db\.run\()/g;
          let m;
          while ((m = re.exec(src)))
            hits.push(`${path.relative(dist, p)}:${src.slice(0, m.index).split('\n').length}`);
        }
      }
    };
    walk(dist);
    expect(hits).toEqual([]);
  });

  it('server.js 只呼叫一次 schedulesRoutes 工廠（router 是模組層級單例，叫兩次會重複註冊且吃第一個 db）', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'dist', 'server.js'), 'utf8');
    expect((src.match(/schedulesRoutes\(/g) || []).length).toBe(1);
  });

  it('GET /leaves 的 JOIN 不會讓 users 的同名欄位（id、created_at）蓋掉假單欄位', async () => {
    const owner = await newUser('EMPLOYEE', 'A');
    E.db.db.prepare("UPDATE users SET created_at = '1999-01-01' WHERE id = ?").run(E.U[owner].id);
    const lid = await E.insertLeave(E.U[owner].id, { dept: 'OLD', start: d(500), end: d(500) });
    const list = await E.call('GET', '/api/leaves', 'boss');
    const row = list.json.find((x) => x.id === lid);
    expect(row).toBeTruthy();
    expect(row.user_id).toBe(E.U[owner].id);
    expect(row.created_at).not.toBe('1999-01-01');
    expect(row.department_id).toBe('A');
    expect(row).not.toHaveProperty('owner_dept');
    expect(row).not.toHaveProperty('password');
  });

  it('GET /schedules 的 JOIN 不會讓 users 欄位蓋掉排假欄位、也不洩漏 password', async () => {
    const owner = await newUser('EMPLOYEE', 'A');
    const { m3 } = futureMonths();
    const sid = await E.insertSchedule(E.U[owner].id, {
      dept: 'OLD',
      year: m3.year,
      month: m3.month,
      days: [11],
    });
    const list = await E.call('GET', '/api/schedules', 'boss');
    const row = list.json.find((x) => x.id === sid);
    expect(row).toBeTruthy();
    expect(row.department_id).toBe('A');
    expect(row).not.toHaveProperty('password');
  });

  it('刪除舊部門時，已調到新部門的員工掛在舊部門 id 上的假單／排假不應被連帶刪掉', async () => {
    E.db.db
      .prepare(
        "INSERT OR IGNORE INTO departments (id,name,theme,icon) VALUES ('OLDDEPT','舊部門','slate','x')"
      )
      .run();
    const mover = await newUser('EMPLOYEE', 'B');
    const lid = await E.insertLeave(E.U[mover].id, {
      dept: 'OLDDEPT',
      status: 'APPROVED',
      start: d(510),
      end: d(510),
    });
    const { m3 } = futureMonths();
    const sid = await E.insertSchedule(E.U[mover].id, {
      dept: 'OLDDEPT',
      year: m3.year,
      month: m3.month,
      days: [12],
      status: 'APPROVED',
    });
    // 修改後的設計：supB（現任部門）看得到這張單
    const seen = await E.call('GET', '/api/leaves', 'supB');
    expect(seen.json.map((x) => x.id)).toContain(lid);
    const del = await E.call('DELETE', '/api/departments/OLDDEPT', 'boss');
    expect(del.status).toBe(200);
    expect(E.leaveRow(lid)).toBeTruthy();
    expect(E.scheduleRow(sid)).toBeTruthy();
  });
});

// ======================================================================
describe('AI 助理路徑（/api/ai/confirm，不經 LLM：直接寫入待確認動作）', () => {
  let n = 0;
  async function confirmAs(who, action, params) {
    await E.call('POST', '/api/ai/confirm', who, { pendingActionId: 'warmup' }); // 觸發 ensureTables
    const id = `pa-${++n}-${Date.now()}`;
    const now = new Date();
    E.db.db
      .prepare(
        'INSERT INTO ai_pending_actions (id,user_id,actions,status,created_at,expires_at) VALUES (?,?,?,?,?,?)'
      )
      .run(
        id,
        E.U[who].id,
        JSON.stringify([{ action, params, description: action }]),
        'pending',
        now.toISOString(),
        new Date(now.getTime() + 60000).toISOString()
      );
    const r = await E.call('POST', '/api/ai/confirm', who, { pendingActionId: id });
    return { status: r.status, result: r.json && r.json.results && r.json.results[0] };
  }

  it('別部門主管透過 AI 批准 A 部門的假：應失敗、資料不變', async () => {
    const lid = await E.insertLeave(E.U.empA.id, { dept: 'A', start: d(600), end: d(600) });
    const r = await confirmAs('supB', 'APPROVE_LEAVE', { leaveId: lid });
    expect(r.result.success).toBe(false);
    expect(E.leaveRow(lid).status).toBe('PENDING');
  });

  it('主管透過 AI 批自己的假：應失敗', async () => {
    const lid = await E.insertLeave(E.U.supA.id, { dept: 'A', start: d(601), end: d(601) });
    const r = await confirmAs('supA', 'APPROVE_LEAVE', { leaveId: lid });
    expect(r.result.success).toBe(false);
    expect(E.leaveRow(lid).status).toBe('PENDING');
  });

  it('透過 AI 批准／駁回已批准或已取消的單：應失敗、不改狀態', async () => {
    const a = await E.insertLeave(E.U.empA.id, {
      dept: 'A',
      status: 'APPROVED',
      start: d(602),
      end: d(602),
    });
    const c = await E.insertLeave(E.U.empA.id, {
      dept: 'A',
      status: 'CANCELLED',
      start: d(603),
      end: d(603),
    });
    expect((await confirmAs('supA', 'REJECT_LEAVE', { leaveId: a })).result.success).toBe(false);
    expect((await confirmAs('supA', 'APPROVE_LEAVE', { leaveId: c })).result.success).toBe(false);
    expect(E.leaveRow(a).status).toBe('APPROVED');
    expect(E.leaveRow(c).status).toBe('CANCELLED');
  });

  it('透過 AI 批准 CONFLICT 舊單：應與 REST 一致記 conflict_override=1', async () => {
    const lid = await E.insertLeave(E.U.empA.id, {
      dept: 'A',
      status: 'CONFLICT',
      start: d(604),
      end: d(604),
    });
    const r = await confirmAs('supA', 'APPROVE_LEAVE', { leaveId: lid });
    expect(r.result.success).toBe(true);
    expect(E.leaveRow(lid).conflict_override).toBe(1);
  });

  it('透過 AI 申請與自己 PENDING 假單重疊的假：應被擋（REST 會 409）', async () => {
    const lid = await E.insertLeave(E.U.supB.id, { dept: 'B', start: d(610), end: d(612) });
    const before = E.db.db
      .prepare('SELECT COUNT(*) c FROM leave_requests WHERE user_id = ?')
      .get(E.U.supB.id).c;
    const r = await confirmAs('supB', 'CREATE_LEAVE_REQUEST', {
      type: '特休',
      startDate: d(611),
      endDate: d(611),
      reason: 'ai',
    });
    expect(r.result.success).toBe(false);
    expect(
      E.db.db.prepare('SELECT COUNT(*) c FROM leave_requests WHERE user_id = ?').get(E.U.supB.id).c
    ).toBe(before);
    expect(lid).toBeTruthy();
  });

  it('透過 AI 申請過去日期的假：應被擋（REST 會 400）', async () => {
    const before = E.db.db
      .prepare('SELECT COUNT(*) c FROM leave_requests WHERE user_id = ?')
      .get(E.U.supB.id).c;
    const r = await confirmAs('supB', 'CREATE_LEAVE_REQUEST', {
      type: '病假',
      startDate: d(-30),
      endDate: d(-29),
      reason: 'ai',
    });
    expect(r.result.success).toBe(false);
    expect(
      E.db.db.prepare('SELECT COUNT(*) c FROM leave_requests WHERE user_id = ?').get(E.U.supB.id).c
    ).toBe(before);
  });
});

// ======================================================================
describe('前端靜態抽測（不開瀏覽器）', () => {
  const model = loadLeaveModel();
  const modelSrc = fs.readFileSync(path.join(LEAVE_DIR, 'leaveModel.ts'), 'utf8');
  // 所有 components/leave 原始碼串成一份（全域「不得出現」斷言與少數文字區段用）
  const src = readAllLeaveSrc();

  // 前端假別正規化：直接用 leaveModel.ts 轉譯後的 normalizeLeaveType／LEAVE_TYPE_ALIASES
  function loadFrontendNormalize() {
    return {
      normalizeLeaveType: model.normalizeLeaveType,
      LEAVE_TYPE_ALIASES: model.LEAVE_TYPE_ALIASES,
    };
  }
  // 前端審核範圍：getReviewScope／canReviewItem 現在都是 leaveModel.ts 的純函式
  function loadFrontendScope() {
    return (currentUser) => ({
      reviewScope: model.getReviewScope(currentUser),
      canApprove: model.getReviewScope(currentUser) !== 'NONE',
      canReviewItem: (ownerId) => model.canReviewItem(currentUser, ownerId),
    });
  }

  it('前後端假別對照表一致', () => {
    const fe = loadFrontendNormalize();
    for (const [zh, code] of Object.entries(fe.LEAVE_TYPE_ALIASES))
      expect(policy.normalizeLeaveType(zh)).toBe(code);
    for (const zh of ['病假', '事假', '特休', '年假', '婚假', '喪假', '產假', '生理假'])
      expect(fe.normalizeLeaveType(zh)).toBe(policy.normalizeLeaveType(zh));
  });

  it.each([' 特休 ', '颱風假', '', 'toString', '__proto__', 'constructor'])(
    '前後端 normalizeLeaveType(%p) 結果一致',
    (v) => {
      const fe = loadFrontendNormalize();
      expect(fe.normalizeLeaveType(v)).toBe(policy.normalizeLeaveType(v));
    }
  );

  it('前端 canReviewItem 與後端 canReview 在 角色×權限×本人（同部門）全部組合一致', () => {
    const feScope = loadFrontendScope();
    const roles = ['BOSS', 'MANAGER', 'SUPERVISOR', 'EMPLOYEE'];
    const perms = [undefined, [], ['APPROVE_LEAVES'], ['MANAGE_LEAVE_RULES']];
    const diffs = [];
    for (const role of roles)
      for (const p of perms)
        for (const own of [true, false]) {
          const user = { id: 'me', role, department: 'A', permissions: p };
          const ownerId = own ? 'me' : 'other';
          const fe = feScope(user);
          const be = policy.canReview(user, ownerId, 'A');
          if (fe.reviewScope !== policy.reviewScope(user) || fe.canReviewItem(ownerId) !== be.ok) {
            diffs.push(
              `${role}/${JSON.stringify(p)}/own=${own}: fe=${fe.canReviewItem(ownerId)} be=${be.ok}`
            );
          }
        }
    expect(diffs).toEqual([]);
  });

  it('移除請假規則 modal 後沒有殘留 handleUpdateRules／api.leaves.update／leaves 規則 API 呼叫', () => {
    expect(src).not.toMatch(/handleUpdateRules/);
    expect(src).not.toMatch(/api\.leaves\.(update|updateRules|getRules)\b/);
    const apiSrc = fs.readFileSync(path.join(ROOT, 'services', 'api.ts'), 'utf8');
    const leavesBlock = apiSrc.slice(
      apiSrc.indexOf('  leaves: {'),
      apiSrc.indexOf('  leaves: {') + 800
    );
    expect(leavesBlock).not.toMatch(/\bupdate:\s*async/);
  });

  it("viewMode 型別不應殘留已移除的 'rules' 分頁", () => {
    expect(src).not.toMatch(/useState<'list' \| 'calendar' \| 'rules'>/);
  });

  it('排假規則載入不可用 || 吃掉合法的 0（後端允許 ≥0）', () => {
    const block = src.slice(
      src.indexOf('const loadScheduleRules'),
      src.indexOf('// Save schedule rules')
    );
    expect(block).not.toMatch(/max_days_per_month \|\| /);
    expect(block).not.toMatch(/min_on_duty_staff \|\| /);
  });

  it('排假「待審數」應只算目前清單看得到的（ALL 範圍主管：清單只顯示所選部門）', () => {
    // 待審數的計算現在是 leaveModel.ts 的 countPendingSchedules（原本寫在元件裡）
    const count = modelSrc.slice(
      modelSrc.indexOf('export const countPendingSchedules'),
      modelSrc.indexOf('export const isPastMonthSchedule')
    );
    // 清單有 department_id === selectedDepartment 的過濾；待審數也要有，否則 (N) 對不上清單
    expect(count).toMatch(/selectedDepartment/);
    // 行為：給了所選部門就只算該部門；沒給＝全部；自己的單不算（非 BOSS）
    const boss = { id: 'b', role: 'BOSS', department: 'A' };
    const sup = { id: 's', role: 'SUPERVISOR', department: 'A' };
    const rows = [
      { id: '1', user_id: 'e1', department_id: 'A', status: 'PENDING' },
      { id: '2', user_id: 'e2', department_id: 'B', status: 'PENDING' },
      { id: '3', user_id: 's', department_id: 'A', status: 'PENDING' },
      { id: '4', user_id: 'e1', department_id: 'A', status: 'APPROVED' },
    ];
    expect(model.countPendingSchedules(rows, boss, 'A')).toBe(2);
    expect(model.countPendingSchedules(rows, boss)).toBe(3);
    expect(model.countPendingSchedules(rows, sup, 'A')).toBe(1);
  });

  it('已批准排假的「刪除」鈕應排除過去月份（後端一律 400「無法刪除過去的排班」）', () => {
    // 判斷現在是 leaveModel.ts 的 isPastMonthSchedule（原本是元件內 canManageApproved／isPastMonthSchedule）
    const block = modelSrc.slice(
      modelSrc.indexOf('export const isPastMonthSchedule'),
      modelSrc.indexOf('export const parseSelectedDays')
    );
    expect(block).toMatch(/year|month/);
    const now = new Date(2026, 11, 7);
    expect(model.isPastMonthSchedule({ year: 2026, month: 11 }, now)).toBe(true);
    expect(model.isPastMonthSchedule({ year: 2026, month: 12 }, now)).toBe(false);
    expect(model.isPastMonthSchedule({ year: 2025, month: 12 }, now)).toBe(true);
    expect(model.isPastMonthSchedule({ year: 2027, month: 1 }, now)).toBe(false);
  });
});
