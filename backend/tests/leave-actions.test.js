// B4：AI／service／總部 路徑對假單的建立、核准、駁回。
// 都不經過 LLM：
//   - service-api：POST /api/service/execute（ServiceToken）直接執行 action
//   - ai-assistant：把待確認動作直接寫進 ai_pending_actions，再打 POST /api/ai/confirm
//   - central/super-ai：同上，打 POST /api/central/super-ai/confirm（BOSS 限定）
const { createTestApp, addDays, taipeiToday } = require('./helpers/testApp');

const SERVICE_TOKEN = 'test-service-token';
const T = taipeiToday();
const d = (n) => addDays(T, n);

let t;
let U;
let prevToken;

beforeAll(async () => {
  prevToken = process.env.SERVICE_TOKEN;
  process.env.SERVICE_TOKEN = SERVICE_TOKEN;
  t = await createTestApp({
    mount: (app) => {
      const { leavesRoutes } = require('../dist/routes/leaves');
      app.use('/api/leaves', leavesRoutes);
      app.use('/api/service', require('../dist/routes/service-api'));
      app.use('/api/ai', require('../dist/routes/ai-assistant'));
      app.use('/api/central/super-ai', require('../dist/routes/central/super-ai'));
      app.use('/api/departments', require('../dist/routes/departments').departmentRoutes);
    },
  });
  // 正式站由 knex migration 建出 parent_department_id（刪部門路由會查）
  try {
    t.db.db.prepare('ALTER TABLE departments ADD COLUMN parent_department_id TEXT').run();
  } catch (e) {
    /* 已存在 */
  }
  // 與 ai-assistant／super-ai 的 initAITables 相同的表（確認端點會建，但我要先塞待確認動作）
  t.db.db
    .prepare(
      `CREATE TABLE IF NOT EXISTS ai_pending_actions (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, actions TEXT NOT NULL,
    status TEXT DEFAULT 'pending', created_at TEXT NOT NULL, expires_at TEXT NOT NULL)`
    )
    .run();
});

afterAll(async () => {
  if (prevToken === undefined) delete process.env.SERVICE_TOKEN;
  else process.env.SERVICE_TOKEN = prevToken;
  await t.close();
});

beforeEach(async () => {
  t.db.db.prepare('DELETE FROM leave_requests').run();
  t.db.db.prepare('DELETE FROM ai_pending_actions').run();
  t.db.db.prepare('DELETE FROM users').run();
  U = {
    boss: await t.makeUser({ role: 'BOSS', department: 'Management' }),
    mgr: await t.makeUser({ role: 'MANAGER', department: 'Management' }),
    supA: await t.makeUser({ role: 'SUPERVISOR', department: 'A' }),
    supB: await t.makeUser({ role: 'SUPERVISOR', department: 'B' }),
    supAperm: await t.makeUser({
      role: 'SUPERVISOR',
      department: 'A',
      permissions: ['APPROVE_LEAVES'],
    }),
    empA: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    empB: await t.makeUser({ role: 'EMPLOYEE', department: 'B' }),
  };
});

const row = (id) => t.dbGet('SELECT * FROM leave_requests WHERE id = ?', [id]);
const ids = (res) => (res.body || []).map((x) => x.id);

// ---------- 刪部門的連帶刪除 ----------
describe('DELETE /api/departments/:id 連帶刪除假單／排假', () => {
  it('只刪「申請人已不存在」的單；申請人還在（已調部門）的單與排假保留', async () => {
    t.db.db
      .prepare(
        "INSERT OR IGNORE INTO departments (id,name,theme,icon) VALUES ('OLDX','舊部門','slate','x')"
      )
      .run();
    const stay = await t.insertLeave(U.empA, { dept: 'OLDX', status: 'APPROVED', start: d(10) });
    const ghost = await t.insertLeave(
      { id: 'u-ghost-x', department: 'OLDX' },
      { dept: 'OLDX', start: d(11) }
    );
    const stayS = await t.insertSchedule(U.empA, {
      dept: 'OLDX',
      year: 2099,
      month: 5,
      days: [1],
      status: 'APPROVED',
    });
    const ghostS = await t.insertSchedule(
      { id: 'u-ghost-x', department: 'OLDX' },
      { dept: 'OLDX', year: 2099, month: 6, days: [1] }
    );
    const r = await t.api('DELETE', '/api/departments/OLDX', U.boss.token);
    expect(r.status).toBe(200);
    expect(row(stay)).toBeTruthy();
    expect(row(ghost)).toBeFalsy();
    expect(t.dbGet('SELECT id FROM schedules WHERE id = ?', [stayS])).toBeTruthy();
    expect(t.dbGet('SELECT id FROM schedules WHERE id = ?', [ghostS])).toBeFalsy();
  });
});

// ---------- service-api ----------
const svc = (action, params, token = { raw: `ServiceToken ${SERVICE_TOKEN}` }) =>
  t.api('POST', '/api/service/execute', token, { action, params });

describe('service-api /execute 驗證', () => {
  it('沒帶 Authorization → 401', async () => {
    expect((await svc('APPROVE_LEAVE', { leaveId: 'x' }, null)).status).toBe(401);
  });
  it('ServiceToken 錯誤 → 401，單不被動到', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const r = await svc('APPROVE_LEAVE', { leaveId: id }, { raw: 'ServiceToken wrong' });
    expect(r.status).toBe(401);
    expect(row(id).status).toBe('PENDING');
  });
  it('用一般使用者的 Bearer JWT 打 service API → 401', async () => {
    expect((await svc('APPROVE_LEAVE', { leaveId: 'x' }, U.boss.token)).status).toBe(401);
  });
  it('伺服器沒設 SERVICE_TOKEN → 503（不放行）', async () => {
    delete process.env.SERVICE_TOKEN;
    try {
      expect((await svc('APPROVE_LEAVE', { leaveId: 'x' })).status).toBe(503);
    } finally {
      process.env.SERVICE_TOKEN = SERVICE_TOKEN;
    }
  });
});

describe('service-api CREATE_LEAVE_REQUEST', () => {
  it('type「特休」→ 單的 leave_type 是代碼 ANNUAL、PENDING、天數含頭尾（3）', async () => {
    const r = await svc('CREATE_LEAVE_REQUEST', {
      type: '特休',
      startDate: d(10),
      endDate: d(12),
      reason: '家事',
    });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    const id = r.body.data.id;
    expect(row(id)).toMatchObject({
      leave_type: 'ANNUAL',
      status: 'PENDING',
      days: 3,
      start_date: d(10),
      end_date: d(12),
      reason: '家事',
    });
  });
  it('沒給 type → 預設事假 → PERSONAL', async () => {
    const r = await svc('CREATE_LEAVE_REQUEST', { startDate: d(10) });
    expect(row(r.body.data.id).leave_type).toBe('PERSONAL');
  });
  it('type 不認得（外星假）→ 拒絕、不建單（與 REST 一致）', async () => {
    const r = await svc('CREATE_LEAVE_REQUEST', { type: '外星假', startDate: d(10) });
    expect(r.body.success).toBe(false);
    expect(t.dbAll('SELECT * FROM leave_requests')).toHaveLength(0);
  });
  it('與自己 PENDING 假單重疊 → 拒絕、不建單（validateNewLeave）', async () => {
    const first = await svc('CREATE_LEAVE_REQUEST', {
      type: '病假',
      startDate: d(10),
      endDate: d(12),
    });
    expect(first.body.success).toBe(true);
    const r = await svc('CREATE_LEAVE_REQUEST', { type: '病假', startDate: d(11), endDate: d(11) });
    expect(r.body.success).toBe(false);
    expect(t.dbAll('SELECT * FROM leave_requests')).toHaveLength(1);
  });
  it('申請過去日期 → 拒絕、不建單', async () => {
    const r = await svc('CREATE_LEAVE_REQUEST', { type: '病假', startDate: d(-5), endDate: d(-4) });
    expect(r.body.success).toBe(false);
    expect(t.dbAll('SELECT * FROM leave_requests')).toHaveLength(0);
  });
  it('批准 CONFLICT 舊單 → conflict_override=1；批准 PENDING 單 → 0', async () => {
    const c = await t.insertLeave(U.empA, { dept: 'A', status: 'CONFLICT', start: d(10) });
    const p = await t.insertLeave(U.empB, { dept: 'B', start: d(10) });
    expect((await svc('APPROVE_LEAVE', { leaveId: c })).body.success).toBe(true);
    expect((await svc('APPROVE_LEAVE', { leaveId: p })).body.success).toBe(true);
    expect(row(c).conflict_override).toBe(1);
    expect(row(p).conflict_override).toBe(0);
  });
  it('建立後 BOSS 走 GET /api/leaves 看得到這張單', async () => {
    const r = await svc('CREATE_LEAVE_REQUEST', { type: '病假', startDate: d(10) });
    const list = await t.api('GET', '/api/leaves', U.boss.token);
    expect(ids(list)).toContain(r.body.data.id);
    expect(list.body.find((x) => x.id === r.body.data.id).leave_type).toBe('SICK');
  });
});

describe('service-api APPROVE_LEAVE / REJECT_LEAVE', () => {
  it('批准 PENDING（任一部門都可，老闆層級）→ success、APPROVED、approver_id=service-boss', async () => {
    const id = await t.insertLeave(U.empB, { dept: 'B', start: d(10) });
    const r = await svc('APPROVE_LEAVE', { leaveId: id });
    expect(r.body.success).toBe(true);
    expect(row(id)).toMatchObject({ status: 'APPROVED', approver_id: 'service-boss' });
    expect(row(id).approved_at).toBeTruthy();
  });
  it('駁回 PENDING → success、REJECTED', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const r = await svc('REJECT_LEAVE', { leaveId: id });
    expect(r.body.success).toBe(true);
    expect(row(id).status).toBe('REJECTED');
  });
  it('CONFLICT 舊單可批准', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', status: 'CONFLICT', start: d(10) });
    expect((await svc('APPROVE_LEAVE', { leaveId: id })).body.success).toBe(true);
    expect(row(id).status).toBe('APPROVED');
  });
  it('CONFLICT 舊單可駁回', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', status: 'CONFLICT', start: d(10) });
    expect((await svc('REJECT_LEAVE', { leaveId: id })).body.success).toBe(true);
    expect(row(id).status).toBe('REJECTED');
  });
  for (const st of ['APPROVED', 'REJECTED', 'CANCELLED']) {
    it(`對 ${st} 的單再批准 → success=false、訊息提到狀態、狀態不變`, async () => {
      const id = await t.insertLeave(U.empA, { dept: 'A', status: st, start: d(10) });
      const r = await svc('APPROVE_LEAVE', { leaveId: id });
      expect(r.body.success).toBe(false);
      expect(r.body.message).toContain(st);
      expect(row(id).status).toBe(st);
    });
    it(`對 ${st} 的單再駁回 → success=false、狀態不變`, async () => {
      const id = await t.insertLeave(U.empA, { dept: 'A', status: st, start: d(10) });
      const r = await svc('REJECT_LEAVE', { leaveId: id });
      expect(r.body.success).toBe(false);
      expect(row(id).status).toBe(st);
    });
  }
  it('批准後再批准同一張 → 第二次 success=false，approver 不變', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    await svc('APPROVE_LEAVE', { leaveId: id });
    const r = await svc('REJECT_LEAVE', { leaveId: id });
    expect(r.body.success).toBe(false);
    expect(row(id).status).toBe('APPROVED');
  });
  it('不存在的單 → success=false「找不到」', async () => {
    const r = await svc('APPROVE_LEAVE', { leaveId: 'nope' });
    expect(r.body.success).toBe(false);
    expect(r.body.message).toContain('找不到');
  });
});

// ---------- ai-assistant（登入者身分）與 super-ai（BOSS）共用的待確認動作 ----------
let pendSeq = 0;
function addPending(user, actions, { expired = false } = {}) {
  const id = `pend-${++pendSeq}-${Math.random().toString(36).slice(2, 6)}`;
  const exp = new Date(Date.now() + (expired ? -60000 : 5 * 60000)).toISOString();
  t.db.db
    .prepare(
      'INSERT INTO ai_pending_actions (id,user_id,actions,status,created_at,expires_at) VALUES (?,?,?,?,?,?)'
    )
    .run(id, user.id, JSON.stringify(actions), 'pending', new Date().toISOString(), exp);
  return id;
}
async function aiRun(user, action, params) {
  const pid = addPending(user, [{ action, params, description: action }]);
  const r = await t.api('POST', '/api/ai/confirm', user.token, { pendingActionId: pid });
  return { http: r, res: r.body && r.body.results && r.body.results[0], pid };
}

describe('ai-assistant /confirm 驗證', () => {
  it('一般員工打 /confirm → 403（requireManager）', async () => {
    const r = await t.api('POST', '/api/ai/confirm', U.empA.token, { pendingActionId: 'x' });
    expect(r.status).toBe(403);
  });
  it('不存在的 pendingActionId → 404', async () => {
    expect(
      (await t.api('POST', '/api/ai/confirm', U.supA.token, { pendingActionId: 'nope' })).status
    ).toBe(404);
  });
  it('別人的待確認動作不能拿來確認 → 404，單不被動到', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const pid = addPending(U.supB, [{ action: 'APPROVE_LEAVE', params: { leaveId: id } }]);
    const r = await t.api('POST', '/api/ai/confirm', U.supA.token, { pendingActionId: pid });
    expect(r.status).toBe(404);
    expect(row(id).status).toBe('PENDING');
  });
  it('過期的待確認動作 → 410，單不被動到', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const pid = addPending(U.supA, [{ action: 'APPROVE_LEAVE', params: { leaveId: id } }], {
      expired: true,
    });
    expect(
      (await t.api('POST', '/api/ai/confirm', U.supA.token, { pendingActionId: pid })).status
    ).toBe(410);
    expect(row(id).status).toBe('PENDING');
  });
  it('確認過一次後不能重複確認（第二次 404）', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const pid = addPending(U.supA, [{ action: 'APPROVE_LEAVE', params: { leaveId: id } }]);
    expect(
      (await t.api('POST', '/api/ai/confirm', U.supA.token, { pendingActionId: pid })).status
    ).toBe(200);
    expect(
      (await t.api('POST', '/api/ai/confirm', U.supA.token, { pendingActionId: pid })).status
    ).toBe(404);
  });
});

describe('ai-assistant CREATE_LEAVE_REQUEST', () => {
  it('主管 A 建立「特休」→ department_id 是申請人部門 A、leave_type=ANNUAL、PENDING，user_id 是主管', async () => {
    const { res } = await aiRun(U.supA, 'CREATE_LEAVE_REQUEST', {
      type: '特休',
      startDate: d(10),
      endDate: d(12),
      reason: 'x',
    });
    expect(res.success).toBe(true);
    const created = t.dbAll('SELECT * FROM leave_requests')[0];
    expect(created).toMatchObject({
      user_id: U.supA.id,
      department_id: 'A',
      leave_type: 'ANNUAL',
      status: 'PENDING',
      days: 3,
    });
  });
  it('建立後有審核範圍的人（MANAGER、跨部門主管）GET /api/leaves 看得到', async () => {
    await aiRun(U.supA, 'CREATE_LEAVE_REQUEST', { type: '特休', startDate: d(10) });
    const idCreated = t.dbAll('SELECT id FROM leave_requests')[0].id;
    expect(ids(await t.api('GET', '/api/leaves', U.mgr.token))).toContain(idCreated);
    expect(ids(await t.api('GET', '/api/leaves', U.supAperm.token))).toContain(idCreated);
    expect(ids(await t.api('GET', '/api/leaves', U.supB.token))).not.toContain(idCreated);
  });
  it('建立後 MANAGER 能經 REST 批准（部門判斷正確、不是 403）', async () => {
    await aiRun(U.supA, 'CREATE_LEAVE_REQUEST', { type: '特休', startDate: d(10) });
    const idCreated = t.dbAll('SELECT id FROM leave_requests')[0].id;
    expect((await t.api('POST', `/api/leaves/${idCreated}/approve`, U.mgr.token, {})).status).toBe(
      200
    );
  });
  it('建立人的部門以 users 表現況為準（A→B 後建立 → department_id=B）', async () => {
    await t.setDepartment(U.supA.id, 'B');
    await aiRun(U.supA, 'CREATE_LEAVE_REQUEST', { type: '病假', startDate: d(10) });
    expect(t.dbAll('SELECT department_id FROM leave_requests')[0].department_id).toBe('B');
  });
  it('type 不認得 → 拒絕、不建單', async () => {
    const { res } = await aiRun(U.supA, 'CREATE_LEAVE_REQUEST', {
      type: '外星假',
      startDate: d(10),
    });
    expect(res.success).toBe(false);
    expect(t.dbAll('SELECT leave_type FROM leave_requests')).toHaveLength(0);
  });
  it('沒給 type → PERSONAL', async () => {
    await aiRun(U.supA, 'CREATE_LEAVE_REQUEST', { startDate: d(10) });
    expect(t.dbAll('SELECT leave_type FROM leave_requests')[0].leave_type).toBe('PERSONAL');
  });
});

describe('ai-assistant APPROVE_LEAVE / REJECT_LEAVE（套用 canReview）', () => {
  it('本部門主管批准員工 PENDING → success、APPROVED、approver_id', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const { res } = await aiRun(U.supA, 'APPROVE_LEAVE', { leaveId: id });
    expect(res.success).toBe(true);
    expect(row(id)).toMatchObject({ status: 'APPROVED', approver_id: U.supA.id });
  });
  it('本部門主管駁回員工 PENDING → success、REJECTED', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const { res } = await aiRun(U.supA, 'REJECT_LEAVE', { leaveId: id });
    expect(res.success).toBe(true);
    expect(row(id).status).toBe('REJECTED');
  });
  it('他部門主管批准 → success=false「批准失敗」、狀態不變', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const { res } = await aiRun(U.supB, 'APPROVE_LEAVE', { leaveId: id });
    expect(res.success).toBe(false);
    expect(res.message).toContain('批准失敗');
    expect(row(id).status).toBe('PENDING');
  });
  it('他部門主管駁回 → success=false、狀態不變', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const { res } = await aiRun(U.supB, 'REJECT_LEAVE', { leaveId: id });
    expect(res.success).toBe(false);
    expect(row(id).status).toBe('PENDING');
  });
  it('主管批准自己的單 → success=false（不可審核自己）', async () => {
    const id = await t.insertLeave(U.supA, { dept: 'A', start: d(10) });
    const { res } = await aiRun(U.supA, 'APPROVE_LEAVE', { leaveId: id });
    expect(res.success).toBe(false);
    expect(res.message).toContain('自己');
    expect(row(id).status).toBe('PENDING');
  });
  it('主管駁回自己的單 → success=false', async () => {
    const id = await t.insertLeave(U.supA, { dept: 'A', start: d(10) });
    expect((await aiRun(U.supA, 'REJECT_LEAVE', { leaveId: id })).res.success).toBe(false);
  });
  it('BOSS 批准自己的單 → success', async () => {
    const id = await t.insertLeave(U.boss, { dept: 'Management', start: d(10) });
    expect((await aiRun(U.boss, 'APPROVE_LEAVE', { leaveId: id })).res.success).toBe(true);
    expect(row(id).status).toBe('APPROVED');
  });
  it('MANAGER 批准主管的單 → success；MANAGER 批准自己的 → 失敗', async () => {
    const s = await t.insertLeave(U.supA, { dept: 'A', start: d(10) });
    const m = await t.insertLeave(U.mgr, { dept: 'Management', start: d(11) });
    expect((await aiRun(U.mgr, 'APPROVE_LEAVE', { leaveId: s })).res.success).toBe(true);
    expect((await aiRun(U.mgr, 'APPROVE_LEAVE', { leaveId: m })).res.success).toBe(false);
  });
  it('單上 department_id 為空字串 → 現任部門主管批得了', async () => {
    const id = await t.insertLeave(U.empA, { dept: '', start: d(10) });
    expect((await aiRun(U.supA, 'APPROVE_LEAVE', { leaveId: id })).res.success).toBe(true);
  });
  it('員工已調 A→B：A 主管批准失敗、B 主管批准成功', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    await t.setDepartment(U.empA.id, 'B');
    expect((await aiRun(U.supA, 'APPROVE_LEAVE', { leaveId: id })).res.success).toBe(false);
    expect((await aiRun(U.supB, 'APPROVE_LEAVE', { leaveId: id })).res.success).toBe(true);
  });
  it('CONFLICT 舊單可批准', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', status: 'CONFLICT', start: d(10) });
    expect((await aiRun(U.supA, 'APPROVE_LEAVE', { leaveId: id })).res.success).toBe(true);
    expect(row(id).status).toBe('APPROVED');
  });
  it('CONFLICT 舊單可駁回', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', status: 'CONFLICT', start: d(10) });
    expect((await aiRun(U.supA, 'REJECT_LEAVE', { leaveId: id })).res.success).toBe(true);
    expect(row(id).status).toBe('REJECTED');
  });
  for (const st of ['APPROVED', 'REJECTED', 'CANCELLED']) {
    it(`對 ${st} 的單再批准 → success=false、狀態不變`, async () => {
      const id = await t.insertLeave(U.empA, { dept: 'A', status: st, start: d(10) });
      const { res } = await aiRun(U.supA, 'APPROVE_LEAVE', { leaveId: id });
      expect(res.success).toBe(false);
      expect(res.message).toContain(st);
      expect(row(id).status).toBe(st);
    });
    it(`對 ${st} 的單再駁回 → success=false、狀態不變`, async () => {
      const id = await t.insertLeave(U.empA, { dept: 'A', status: st, start: d(10) });
      expect((await aiRun(U.supA, 'REJECT_LEAVE', { leaveId: id })).res.success).toBe(false);
      expect(row(id).status).toBe(st);
    });
  }
  it('不存在的單 → success=false「找不到」', async () => {
    const { res } = await aiRun(U.supA, 'APPROVE_LEAVE', { leaveId: 'nope' });
    expect(res.success).toBe(false);
    expect(res.message).toContain('找不到');
  });
  it('AI 批准後再用 REST 批准同一張 → 400（狀態已變）', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    await aiRun(U.supA, 'APPROVE_LEAVE', { leaveId: id });
    expect((await t.api('POST', `/api/leaves/${id}/approve`, U.supA.token, {})).status).toBe(400);
  });
});

// ---------- central/super-ai（總部 BOSS，local 公司）----------
async function superRun(user, action, params) {
  const pid = addPending(user, [{ action, params, description: action }]);
  const r = await t.api('POST', '/api/central/super-ai/confirm', user.token, {
    pendingActionId: pid,
  });
  return { http: r, res: r.body && r.body.results && r.body.results[0] };
}

describe('super-ai /confirm（local）', () => {
  it('非 BOSS（MANAGER）→ 403', async () => {
    const r = await t.api('POST', '/api/central/super-ai/confirm', U.mgr.token, {
      pendingActionId: 'x',
    });
    expect(r.status).toBe(403);
  });
  it('BOSS 建立「特休」→ department_id 是 BOSS 現在的部門、leave_type=ANNUAL、PENDING', async () => {
    const { res } = await superRun(U.boss, 'CREATE_LEAVE_REQUEST', {
      type: '特休',
      startDate: d(10),
      endDate: d(11),
    });
    expect(res.success).toBe(true);
    expect(row(res.data.id)).toMatchObject({
      user_id: U.boss.id,
      department_id: 'Management',
      leave_type: 'ANNUAL',
      status: 'PENDING',
      days: 2,
    });
  });
  it('建立後 MANAGER 走 GET /api/leaves 看得到、也能批准', async () => {
    const { res } = await superRun(U.boss, 'CREATE_LEAVE_REQUEST', {
      type: '特休',
      startDate: d(10),
    });
    expect(ids(await t.api('GET', '/api/leaves', U.mgr.token))).toContain(res.data.id);
    expect(
      (await t.api('POST', `/api/leaves/${res.data.id}/approve`, U.mgr.token, {})).status
    ).toBe(200);
  });
  it('type 不認得 → 拒絕、不建單', async () => {
    const { res } = await superRun(U.boss, 'CREATE_LEAVE_REQUEST', {
      type: '外星假',
      startDate: d(10),
    });
    expect(res.success).toBe(false);
    expect(t.dbAll('SELECT * FROM leave_requests')).toHaveLength(0);
  });
  it('與自己 PENDING 假單重疊 → 拒絕、不建單（validateNewLeave）', async () => {
    const a = await superRun(U.boss, 'CREATE_LEAVE_REQUEST', {
      type: '特休',
      startDate: d(10),
      endDate: d(12),
    });
    expect(a.res.success).toBe(true);
    const { res } = await superRun(U.boss, 'CREATE_LEAVE_REQUEST', {
      type: '特休',
      startDate: d(12),
      endDate: d(13),
    });
    expect(res.success).toBe(false);
    expect(t.dbAll('SELECT * FROM leave_requests')).toHaveLength(1);
  });
  it('申請過去日期 → 拒絕、不建單', async () => {
    const { res } = await superRun(U.boss, 'CREATE_LEAVE_REQUEST', {
      type: '特休',
      startDate: d(-3),
    });
    expect(res.success).toBe(false);
    expect(t.dbAll('SELECT * FROM leave_requests')).toHaveLength(0);
  });
  it('批准 CONFLICT 舊單 → conflict_override=1', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', status: 'CONFLICT', start: d(10) });
    expect((await superRun(U.boss, 'APPROVE_LEAVE', { leaveId: id })).res.success).toBe(true);
    expect(row(id).conflict_override).toBe(1);
  });
  it('批准任一部門 PENDING 單 → success、APPROVED、approver_id=BOSS', async () => {
    const id = await t.insertLeave(U.empB, { dept: 'B', start: d(10) });
    const { res } = await superRun(U.boss, 'APPROVE_LEAVE', { leaveId: id });
    expect(res.success).toBe(true);
    expect(row(id)).toMatchObject({ status: 'APPROVED', approver_id: U.boss.id });
  });
  it('駁回 PENDING 單 → success、REJECTED', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    expect((await superRun(U.boss, 'REJECT_LEAVE', { leaveId: id })).res.success).toBe(true);
    expect(row(id).status).toBe('REJECTED');
  });
  it('CONFLICT 舊單可批准、可駁回', async () => {
    const a = await t.insertLeave(U.empA, { dept: 'A', status: 'CONFLICT', start: d(10) });
    const b = await t.insertLeave(U.empB, { dept: 'B', status: 'CONFLICT', start: d(10) });
    expect((await superRun(U.boss, 'APPROVE_LEAVE', { leaveId: a })).res.success).toBe(true);
    expect((await superRun(U.boss, 'REJECT_LEAVE', { leaveId: b })).res.success).toBe(true);
    expect(row(a).status).toBe('APPROVED');
    expect(row(b).status).toBe('REJECTED');
  });
  for (const st of ['APPROVED', 'REJECTED', 'CANCELLED']) {
    it(`對 ${st} 的單再批准 → success=false、狀態不變`, async () => {
      const id = await t.insertLeave(U.empA, { dept: 'A', status: st, start: d(10) });
      const { res } = await superRun(U.boss, 'APPROVE_LEAVE', { leaveId: id });
      expect(res.success).toBe(false);
      expect(res.message).toContain(st);
      expect(row(id).status).toBe(st);
    });
    it(`對 ${st} 的單再駁回 → success=false、狀態不變`, async () => {
      const id = await t.insertLeave(U.empA, { dept: 'A', status: st, start: d(10) });
      expect((await superRun(U.boss, 'REJECT_LEAVE', { leaveId: id })).res.success).toBe(false);
      expect(row(id).status).toBe(st);
    });
  }
  it('不存在的單 → success=false「找不到」', async () => {
    const { res } = await superRun(U.boss, 'APPROVE_LEAVE', { leaveId: 'nope' });
    expect(res.success).toBe(false);
    expect(res.message).toContain('找不到');
  });
});
