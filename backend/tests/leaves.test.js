const { createTestApp, addDays, taipeiToday } = require('./helpers/testApp');

let t;
let U; // 每個測試前重建的角色班底
const T = taipeiToday();
const d = (n) => addDays(T, n);

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  // 每個測試從乾淨狀態開始：清假單／規則／使用者後重建
  t.db.db.prepare('DELETE FROM leave_requests').run();
  t.db.db.prepare('DELETE FROM department_leave_rules').run();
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
    empA2: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    empPermA: await t.makeUser({
      role: 'EMPLOYEE',
      department: 'A',
      permissions: ['APPROVE_LEAVES'],
    }),
    empB: await t.makeUser({ role: 'EMPLOYEE', department: 'B' }),
  };
});

const row = (id) => t.dbGet('SELECT * FROM leave_requests WHERE id = ?', [id]);
const ids = (res) => (res.body || []).map((x) => x.id);

describe('認證', () => {
  it('沒帶 token 打 GET /api/leaves → 401', async () => {
    const r = await t.api('GET', '/api/leaves', null);
    expect(r.status).toBe(401);
  });
  it('帶亂寫的 token → 401', async () => {
    const r = await t.api('GET', '/api/leaves', 'garbage');
    expect(r.status).toBe(401);
  });
  it('已停用帳號（is_active=0）帶舊 token → 403', async () => {
    await t.deactivate(U.empA.id);
    const r = await t.api('GET', '/api/leaves', U.empA.token);
    expect(r.status).toBe(403);
  });
});

describe('GET /api/leaves 可見範圍', () => {
  it('BOSS（ALL）：各部門的單都看得到', async () => {
    const a = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const b = await t.insertLeave(U.empB, { dept: 'B', start: d(10) });
    const r = await t.api('GET', '/api/leaves', U.boss.token);
    expect(r.status).toBe(200);
    expect(ids(r)).toEqual(expect.arrayContaining([a, b]));
  });
  it('MANAGER（ALL）：各部門的單都看得到', async () => {
    const a = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const b = await t.insertLeave(U.empB, { dept: 'B', start: d(10) });
    const r = await t.api('GET', '/api/leaves', U.mgr.token);
    expect(ids(r)).toEqual(expect.arrayContaining([a, b]));
  });
  it('SUPERVISOR+APPROVE_LEAVES（ALL）：跨部門都看得到', async () => {
    const b = await t.insertLeave(U.empB, { dept: 'B', start: d(10) });
    const r = await t.api('GET', '/api/leaves', U.supAperm.token);
    expect(ids(r)).toContain(b);
  });
  it('SUPERVISOR（DEPT）：看得到本部門與自己的單，看不到他部門', async () => {
    const a = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const own = await t.insertLeave(U.supA, { dept: 'A', start: d(11) });
    const b = await t.insertLeave(U.empB, { dept: 'B', start: d(10) });
    const r = await t.api('GET', '/api/leaves', U.supA.token);
    expect(r.status).toBe(200);
    expect(ids(r)).toEqual(expect.arrayContaining([a, own]));
    expect(ids(r)).not.toContain(b);
  });
  it('EMPLOYEE+APPROVE_LEAVES（DEPT）：看得到本部門單，看不到他部門單', async () => {
    const a = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const b = await t.insertLeave(U.empB, { dept: 'B', start: d(10) });
    const r = await t.api('GET', '/api/leaves', U.empPermA.token);
    expect(ids(r)).toContain(a);
    expect(ids(r)).not.toContain(b);
  });
  it('一般員工（NONE）：只看得到自己的單', async () => {
    const mine = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    await t.insertLeave(U.empA2, { dept: 'A', start: d(10) });
    const r = await t.api('GET', '/api/leaves', U.empA.token);
    expect(ids(r)).toEqual([mine]);
    expect(r.body.every((x) => x.user_id === U.empA.id)).toBe(true);
  });
  it('單上 department_id 為空字串：現任部門主管看得到，他部門主管看不到', async () => {
    const e = await t.insertLeave(U.empA, { dept: '', start: d(10) });
    const ra = await t.api('GET', '/api/leaves', U.supA.token);
    const rb = await t.api('GET', '/api/leaves', U.supB.token);
    expect(ids(ra)).toContain(e);
    expect(ids(rb)).not.toContain(e);
  });
  it('員工調部門 A→B（舊單掛 A）：B 主管看得到、A 主管看不到，且回傳 department_id 是 B', async () => {
    const mv = await t.makeUser({ role: 'EMPLOYEE', department: 'A' });
    const id = await t.insertLeave(mv, { dept: 'A', start: d(10) });
    await t.setDepartment(mv.id, 'B');
    const ra = await t.api('GET', '/api/leaves', U.supA.token);
    const rb = await t.api('GET', '/api/leaves', U.supB.token);
    expect(ids(ra)).not.toContain(id);
    const hit = rb.body.find((x) => x.id === id);
    expect(hit).toBeDefined();
    expect(hit.department_id).toBe('B');
  });
  it('舊單 leave_type 是中文「特休」→ 回傳為 ANNUAL（DB 原值不變）', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', type: '特休', start: d(10) });
    const r = await t.api('GET', '/api/leaves', U.supA.token);
    expect(r.body.find((x) => x.id === id).leave_type).toBe('ANNUAL');
    expect(row(id).leave_type).toBe('特休');
  });
  it('舊單 leave_type 不認得（外星假）→ 回傳保留原值', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', type: '外星假', start: d(10) });
    const r = await t.api('GET', '/api/leaves', U.supA.token);
    expect(r.body.find((x) => x.id === id).leave_type).toBe('外星假');
  });
  it('清單依 created_at 由新到舊', async () => {
    const first = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const second = await t.insertLeave(U.empA, { dept: 'A', start: d(20) });
    const r = await t.api('GET', '/api/leaves', U.empA.token);
    expect(ids(r)).toEqual([second, first]);
  });
});

describe('GET /api/leaves/:id', () => {
  it('本人看自己的單 → 200 且內容正確', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10), type: '病假' });
    const r = await t.api('GET', `/api/leaves/${id}`, U.empA.token);
    expect(r.status).toBe(200);
    expect(r.body.id).toBe(id);
    expect(r.body.leave_type).toBe('SICK');
  });
  it('本部門主管看員工的單 → 200', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    expect((await t.api('GET', `/api/leaves/${id}`, U.supA.token)).status).toBe(200);
  });
  it('他部門主管看 → 403', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    expect((await t.api('GET', `/api/leaves/${id}`, U.supB.token)).status).toBe(403);
  });
  it('同部門一般員工看別人的單 → 403', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    expect((await t.api('GET', `/api/leaves/${id}`, U.empA2.token)).status).toBe(403);
  });
  it('BOSS／MANAGER／有權限主管（跨部門）看 → 200', async () => {
    const id = await t.insertLeave(U.empB, { dept: 'B', start: d(10) });
    expect((await t.api('GET', `/api/leaves/${id}`, U.boss.token)).status).toBe(200);
    expect((await t.api('GET', `/api/leaves/${id}`, U.mgr.token)).status).toBe(200);
    expect((await t.api('GET', `/api/leaves/${id}`, U.supAperm.token)).status).toBe(200);
  });
  it('EMPLOYEE+APPROVE_LEAVES 看同部門單 → 200、看他部門單 → 403', async () => {
    const a = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const b = await t.insertLeave(U.empB, { dept: 'B', start: d(10) });
    expect((await t.api('GET', `/api/leaves/${a}`, U.empPermA.token)).status).toBe(200);
    expect((await t.api('GET', `/api/leaves/${b}`, U.empPermA.token)).status).toBe(403);
  });
  it('主管看自己的單（不套自審限制）→ 200', async () => {
    const id = await t.insertLeave(U.supA, { dept: 'A', start: d(10) });
    expect((await t.api('GET', `/api/leaves/${id}`, U.supA.token)).status).toBe(200);
  });
  it('不存在的 id → 404', async () => {
    expect((await t.api('GET', '/api/leaves/nope', U.boss.token)).status).toBe(404);
  });
});

describe('POST /api/leaves 建立', () => {
  const post = (who, body) => t.api('POST', '/api/leaves', who.token, body);

  it('員工送中文「特休」、days 亂填 99 → 200，leave_type=ANNUAL、days 重算為 3、狀態 PENDING、部門為申請人部門', async () => {
    const r = await post(U.empA, {
      leave_type: '特休',
      start_date: d(10),
      end_date: d(12),
      days: 99,
      reason: '旅遊',
    });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      leave_type: 'ANNUAL',
      days: 3,
      status: 'PENDING',
      department_id: 'A',
      user_id: U.empA.id,
    });
    const db = row(r.body.id);
    expect(db).toMatchObject({
      leave_type: 'ANNUAL',
      days: 3,
      department_id: 'A',
      reason: '旅遊',
      status: 'PENDING',
      has_conflict: 0,
    });
  });
  it('單日假（start=end）→ days=1', async () => {
    const r = await post(U.empA, { leave_type: 'SICK', start_date: d(10), end_date: d(10) });
    expect(r.status).toBe(200);
    expect(r.body.days).toBe(1);
  });
  it('跨月日曆天數含頭尾（含週末）：28→次月 3 日', async () => {
    const start = d(40);
    const r = await post(U.empA, {
      leave_type: 'SICK',
      start_date: start,
      end_date: addDays(start, 6),
    });
    expect(r.body.days).toBe(7);
  });
  it('開始日＝今天（台北）→ 200（不算過去）', async () => {
    const r = await post(U.empA, { leave_type: 'SICK', start_date: T, end_date: T });
    expect(r.status).toBe(200);
  });
  it('開始日＝昨天 → 400 且未寫入', async () => {
    const r = await post(U.empA, { leave_type: 'SICK', start_date: d(-1), end_date: d(0) });
    expect(r.status).toBe(400);
    expect(t.dbAll('SELECT id FROM leave_requests')).toHaveLength(0);
  });
  it('每一種假別代碼都接受（七種）', async () => {
    const codes = [
      'SICK',
      'PERSONAL',
      'ANNUAL',
      'MARRIAGE',
      'BEREAVEMENT',
      'MATERNITY',
      'MENSTRUAL',
    ];
    for (let i = 0; i < codes.length; i++) {
      const r = await post(U.empA, {
        leave_type: codes[i],
        start_date: d(10 + i * 3),
        end_date: d(10 + i * 3),
      });
      expect(r.status).toBe(200);
      expect(r.body.leave_type).toBe(codes[i]);
    }
  });
  it('各中文假別正規化成代碼（病假／事假／年假／婚假／喪假／產假／生理假）', async () => {
    const map = {
      病假: 'SICK',
      事假: 'PERSONAL',
      年假: 'ANNUAL',
      婚假: 'MARRIAGE',
      喪假: 'BEREAVEMENT',
      產假: 'MATERNITY',
      生理假: 'MENSTRUAL',
    };
    let i = 0;
    for (const [zh, code] of Object.entries(map)) {
      const r = await post(U.empA, {
        leave_type: zh,
        start_date: d(10 + i * 3),
        end_date: d(10 + i * 3),
      });
      expect(r.status).toBe(200);
      expect(r.body.leave_type).toBe(code);
      i++;
    }
  });
  it('未知假別 → 400', async () => {
    expect(
      (await post(U.empA, { leave_type: 'XXX', start_date: d(10), end_date: d(10) })).status
    ).toBe(400);
  });
  it('缺 leave_type／start_date／end_date → 400（各缺一個）', async () => {
    expect((await post(U.empA, { start_date: d(10), end_date: d(10) })).status).toBe(400);
    expect((await post(U.empA, { leave_type: 'SICK', end_date: d(10) })).status).toBe(400);
    expect((await post(U.empA, { leave_type: 'SICK', start_date: d(10) })).status).toBe(400);
  });
  it('日期格式 2026/12/30 → 400', async () => {
    expect(
      (await post(U.empA, { leave_type: 'SICK', start_date: '2026/12/30', end_date: d(20) })).status
    ).toBe(400);
  });
  it('不存在的日期 2027-02-30 → 400', async () => {
    expect(
      (await post(U.empA, { leave_type: 'SICK', start_date: '2027-02-30', end_date: '2027-03-01' }))
        .status
    ).toBe(400);
  });
  it('日期為非字串（數字）→ 400', async () => {
    expect(
      (await post(U.empA, { leave_type: 'SICK', start_date: 20270101, end_date: 20270102 })).status
    ).toBe(400);
  });
  it('結束日早於開始日 → 400', async () => {
    expect(
      (await post(U.empA, { leave_type: 'SICK', start_date: d(22), end_date: d(21) })).status
    ).toBe(400);
  });
  it('員工現在的部門為 B（JWT 無部門資訊、以 DB 為準）→ 單的 department_id 是 B', async () => {
    const mv = await t.makeUser({ role: 'EMPLOYEE', department: 'A' });
    await t.setDepartment(mv.id, 'B');
    const r = await post(mv, { leave_type: 'SICK', start_date: d(10), end_date: d(10) });
    expect(r.body.department_id).toBe('B');
    expect(row(r.body.id).department_id).toBe('B');
  });
  it('建立後主管 GET 清單看得到這張新單', async () => {
    const r = await post(U.empA, { leave_type: '特休', start_date: d(10), end_date: d(10) });
    const list = await t.api('GET', '/api/leaves', U.supA.token);
    expect(ids(list)).toContain(r.body.id);
  });
  it('start_period／end_period 預設 FULL', async () => {
    const r = await post(U.empA, { leave_type: 'SICK', start_date: d(10), end_date: d(10) });
    expect(row(r.body.id)).toMatchObject({ start_period: 'FULL', end_period: 'FULL' });
  });

  describe('重疊檢查', () => {
    it('與自己 PENDING 單完全相同日期 → 409 且訊息含起迄、不新增', async () => {
      await t.insertLeave(U.empA, { dept: 'A', status: 'PENDING', start: d(10), end: d(12) });
      const r = await post(U.empA, { leave_type: 'SICK', start_date: d(10), end_date: d(12) });
      expect(r.status).toBe(409);
      expect(r.body.error).toContain('已有假單');
      expect(r.body.error).toContain(d(10));
      expect(t.dbAll('SELECT id FROM leave_requests')).toHaveLength(1);
    });
    it('與自己 APPROVED 單重疊 → 409', async () => {
      await t.insertLeave(U.empA, { dept: 'A', status: 'APPROVED', start: d(10), end: d(12) });
      expect(
        (await post(U.empA, { leave_type: 'SICK', start_date: d(11), end_date: d(11) })).status
      ).toBe(409);
    });
    it('新單的結束日＝舊單的開始日（頭尾共用一天）→ 409', async () => {
      await t.insertLeave(U.empA, { dept: 'A', start: d(10), end: d(12) });
      expect(
        (await post(U.empA, { leave_type: 'SICK', start_date: d(8), end_date: d(10) })).status
      ).toBe(409);
    });
    it('新單的開始日＝舊單的結束日（頭尾共用一天）→ 409', async () => {
      await t.insertLeave(U.empA, { dept: 'A', start: d(10), end: d(12) });
      expect(
        (await post(U.empA, { leave_type: 'SICK', start_date: d(12), end_date: d(14) })).status
      ).toBe(409);
    });
    it('新單完全包住舊單 → 409', async () => {
      await t.insertLeave(U.empA, { dept: 'A', start: d(10), end: d(11) });
      expect(
        (await post(U.empA, { leave_type: 'SICK', start_date: d(9), end_date: d(13) })).status
      ).toBe(409);
    });
    it('新單緊接在舊單隔天（日期不共用）→ 200', async () => {
      await t.insertLeave(U.empA, { dept: 'A', start: d(10), end: d(12) });
      expect(
        (await post(U.empA, { leave_type: 'SICK', start_date: d(13), end_date: d(14) })).status
      ).toBe(200);
    });
    it('新單結束在舊單前一天 → 200', async () => {
      await t.insertLeave(U.empA, { dept: 'A', start: d(10), end: d(12) });
      expect(
        (await post(U.empA, { leave_type: 'SICK', start_date: d(8), end_date: d(9) })).status
      ).toBe(200);
    });
    for (const st of ['REJECTED', 'CANCELLED', 'CONFLICT']) {
      it(`與自己 ${st} 單同日期 → 不擋（200）`, async () => {
        await t.insertLeave(U.empA, { dept: 'A', status: st, start: d(10), end: d(12) });
        const r = await post(U.empA, { leave_type: 'SICK', start_date: d(10), end_date: d(12) });
        expect(r.status).toBe(200);
      });
    }
    it('別人的 PENDING 單同日期 → 不擋（只比對本人）', async () => {
      await t.insertLeave(U.empA2, { dept: 'A', start: d(10), end: d(12) });
      expect(
        (await post(U.empA, { leave_type: 'SICK', start_date: d(10), end_date: d(12) })).status
      ).toBe(200);
    });
    it('重疊被擋後不會產生 CONFLICT 單', async () => {
      await t.insertLeave(U.empA, { dept: 'A', status: 'APPROVED', start: d(10), end: d(10) });
      await post(U.empA, { leave_type: 'SICK', start_date: d(10), end_date: d(10) });
      expect(t.dbAll("SELECT id FROM leave_requests WHERE status = 'CONFLICT'")).toHaveLength(0);
    });
    it('取消既有單之後同日期可以再申請', async () => {
      const first = await post(U.empA, { leave_type: 'SICK', start_date: d(10), end_date: d(10) });
      expect((await t.api('DELETE', `/api/leaves/${first.body.id}`, U.empA.token)).status).toBe(
        200
      );
      expect(
        (await post(U.empA, { leave_type: 'SICK', start_date: d(10), end_date: d(10) })).status
      ).toBe(200);
    });
  });
});

describe('POST /:id/approve', () => {
  const approve = (who, id, body = {}) =>
    t.api('POST', `/api/leaves/${id}/approve`, who.token, body);

  it('本部門主管批 PENDING → 200，status=APPROVED、approver_id=主管、備註已存、conflict_override=0', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const r = await approve(U.supA, id, { approval_notes: 'ok' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      status: 'APPROVED',
      approver_id: U.supA.id,
      approval_notes: 'ok',
      conflict_override: 0,
    });
    expect(row(id)).toMatchObject({
      status: 'APPROVED',
      approver_id: U.supA.id,
      approval_notes: 'ok',
      conflict_override: 0,
    });
    expect(row(id).approved_at).toBeTruthy();
  });
  it('批准後再 GET 單 → 狀態確實是 APPROVED', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    await approve(U.supA, id);
    const g = await t.api('GET', `/api/leaves/${id}`, U.empA.token);
    expect(g.body.status).toBe('APPROVED');
  });
  it('不帶 approval_notes → 200，備註為 null', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const r = await approve(U.supA, id);
    expect(r.status).toBe(200);
    expect(row(id).approval_notes).toBeNull();
  });
  it('body 帶 conflict_override:true（單為 PENDING）→ conflict_override 仍為 0（只有原狀態 CONFLICT 才記 1）', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const r = await approve(U.supA, id, { conflict_override: true });
    expect(r.status).toBe(200);
    expect(row(id).conflict_override).toBe(0);
  });
  it('他部門主管批 → 403，單維持 PENDING', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const r = await approve(U.supB, id);
    expect(r.status).toBe(403);
    expect(row(id).status).toBe('PENDING');
  });
  it('一般員工批 → 403', async () => {
    const id = await t.insertLeave(U.empA2, { dept: 'A', start: d(10) });
    expect((await approve(U.empA, id)).status).toBe(403);
    expect(row(id).status).toBe('PENDING');
  });
  it('EMPLOYEE+APPROVE_LEAVES 批同部門 → 200；批他部門 → 403', async () => {
    const a = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const b = await t.insertLeave(U.empB, { dept: 'B', start: d(10) });
    expect((await approve(U.empPermA, a)).status).toBe(200);
    expect((await approve(U.empPermA, b)).status).toBe(403);
  });
  it('SUPERVISOR+APPROVE_LEAVES 跨部門批 → 200', async () => {
    const b = await t.insertLeave(U.empB, { dept: 'B', start: d(10) });
    expect((await approve(U.supAperm, b)).status).toBe(200);
  });
  it('MANAGER 批任何部門 → 200；BOSS 批任何部門 → 200', async () => {
    const a = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const b = await t.insertLeave(U.empB, { dept: 'B', start: d(10) });
    expect((await approve(U.mgr, a)).status).toBe(200);
    expect((await approve(U.boss, b)).status).toBe(200);
  });
  it('主管批自己的單 → 400，單維持 PENDING', async () => {
    const id = await t.insertLeave(U.supA, { dept: 'A', start: d(10) });
    const r = await approve(U.supA, id);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/自己/);
    expect(row(id).status).toBe('PENDING');
  });
  it('同部門有權限主管批另一位主管的單 → 200', async () => {
    const id = await t.insertLeave(U.supA, { dept: 'A', start: d(10) });
    expect((await approve(U.supAperm, id)).status).toBe(200);
  });
  it('MANAGER 批主管的單 → 200；MANAGER 批自己的 → 400；BOSS 批 MANAGER 的 → 200', async () => {
    const s = await t.insertLeave(U.supA, { dept: 'A', start: d(10) });
    const m = await t.insertLeave(U.mgr, { dept: 'Management', start: d(11) });
    expect((await approve(U.mgr, s)).status).toBe(200);
    expect((await approve(U.mgr, m)).status).toBe(400);
    expect((await approve(U.boss, m)).status).toBe(200);
  });
  it('BOSS 批自己的單 → 200（上面沒人）', async () => {
    const id = await t.insertLeave(U.boss, { dept: 'Management', start: d(10) });
    const r = await approve(U.boss, id);
    expect(r.status).toBe(200);
    expect(row(id).approver_id).toBe(U.boss.id);
  });
  it('單上 department_id 為空字串 → 現任部門主管批得了', async () => {
    const id = await t.insertLeave(U.empA, { dept: '', start: d(10) });
    expect((await approve(U.supA, id)).status).toBe(200);
  });
  it('員工已調 A→B（單掛 A）：A 主管批 → 403；B 主管批 → 200 且回傳 department_id=B', async () => {
    const mv = await t.makeUser({ role: 'EMPLOYEE', department: 'A' });
    const id = await t.insertLeave(mv, { dept: 'A', start: d(10) });
    await t.setDepartment(mv.id, 'B');
    expect((await approve(U.supA, id)).status).toBe(403);
    const r = await approve(U.supB, id);
    expect(r.status).toBe(200);
    expect(r.body.department_id).toBe('B');
  });
  it('申請人已不存在於 users → 退回單上 department_id 判斷（同部門主管可批）', async () => {
    const ghost = await t.makeUser({ role: 'EMPLOYEE', department: 'A' });
    const id = await t.insertLeave(ghost, { dept: 'A', start: d(10) });
    t.db.db.prepare('DELETE FROM users WHERE id = ?').run(ghost.id);
    expect((await approve(U.supA, id)).status).toBe(200);
    expect(
      (await approve(U.supB, await t.insertLeave(ghost, { dept: 'A', start: d(20) }))).status
    ).toBe(403);
  });
  it('CONFLICT 舊單：主管批准 → 200、APPROVED、conflict_override=1', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', status: 'CONFLICT', start: d(10) });
    const r = await approve(U.supA, id);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'APPROVED', conflict_override: 1 });
    expect(row(id)).toMatchObject({ status: 'APPROVED', conflict_override: 1 });
  });
  for (const st of ['APPROVED', 'REJECTED', 'CANCELLED']) {
    it(`已處理（${st}）的單再批准 → 400，狀態不變`, async () => {
      const id = await t.insertLeave(U.empA, { dept: 'A', status: st, start: d(10) });
      const r = await approve(U.supA, id);
      expect(r.status).toBe(400);
      expect(row(id).status).toBe(st);
    });
  }
  it('批准同一張單兩次：第二次 400，approver_id 仍是第一次的人', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    expect((await approve(U.supA, id)).status).toBe(200);
    expect((await approve(U.supAperm, id)).status).toBe(400);
    expect(row(id).approver_id).toBe(U.supA.id);
  });
  it('同時批准與駁回：恰一個成功、另一個 400/409，最終狀態與成功者一致', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const [a, b] = await Promise.all([
      approve(U.supA, id),
      t.api('POST', `/api/leaves/${id}/reject`, U.supAperm.token, { approval_notes: 'x' }),
    ]);
    const codes = [a.status, b.status].sort();
    expect(codes[0]).toBe(200);
    expect([400, 409]).toContain(codes[1]);
    expect(row(id).status).toBe(a.status === 200 ? 'APPROVED' : 'REJECTED');
  });
  it('不存在的單 → 404', async () => {
    expect((await approve(U.supA, 'nope')).status).toBe(404);
  });
});

describe('POST /:id/reject', () => {
  const reject = (who, id, body) => t.api('POST', `/api/leaves/${id}/reject`, who.token, body);

  it('本部門主管駁回 PENDING 並附原因 → 200，REJECTED、approver_id、備註已存', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const r = await reject(U.supA, id, { approval_notes: '人力不足' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      status: 'REJECTED',
      approver_id: U.supA.id,
      approval_notes: '人力不足',
    });
    expect(row(id)).toMatchObject({
      status: 'REJECTED',
      approver_id: U.supA.id,
      approval_notes: '人力不足',
    });
  });
  it('備註是空白字串 → 400，單維持 PENDING', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    expect((await reject(U.supA, id, { approval_notes: '   ' })).status).toBe(400);
    expect(row(id).status).toBe('PENDING');
  });
  it('備註是空字串 → 400', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    expect((await reject(U.supA, id, { approval_notes: '' })).status).toBe(400);
  });
  it('不帶備註 → 400', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    expect((await reject(U.supA, id, {})).status).toBe(400);
  });
  it('備註不是字串（數字）→ 400', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    expect((await reject(U.supA, id, { approval_notes: 123 })).status).toBe(400);
  });
  it('他部門主管駁回 → 403', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    expect((await reject(U.supB, id, { approval_notes: 'x' })).status).toBe(403);
    expect(row(id).status).toBe('PENDING');
  });
  it('一般員工駁回 → 403', async () => {
    const id = await t.insertLeave(U.empA2, { dept: 'A', start: d(10) });
    expect((await reject(U.empA, id, { approval_notes: 'x' })).status).toBe(403);
  });
  it('主管駁回自己的單 → 400', async () => {
    const id = await t.insertLeave(U.supA, { dept: 'A', start: d(10) });
    expect((await reject(U.supA, id, { approval_notes: 'x' })).status).toBe(400);
  });
  it('BOSS 駁回自己的單 → 200', async () => {
    const id = await t.insertLeave(U.boss, { dept: 'Management', start: d(10) });
    expect((await reject(U.boss, id, { approval_notes: 'x' })).status).toBe(200);
  });
  it('CONFLICT 舊單：主管駁回 → 200、REJECTED', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', status: 'CONFLICT', start: d(10) });
    const r = await reject(U.supA, id, { approval_notes: '重疊' });
    expect(r.status).toBe(200);
    expect(row(id).status).toBe('REJECTED');
  });
  for (const st of ['APPROVED', 'REJECTED', 'CANCELLED']) {
    it(`已處理（${st}）的單再駁回 → 400，狀態不變`, async () => {
      const id = await t.insertLeave(U.empA, { dept: 'A', status: st, start: d(10) });
      expect((await reject(U.supA, id, { approval_notes: 'x' })).status).toBe(400);
      expect(row(id).status).toBe(st);
    });
  }
  it('員工已調 A→B：A 主管駁回 → 403；B 主管駁回 → 200', async () => {
    const mv = await t.makeUser({ role: 'EMPLOYEE', department: 'A' });
    const id = await t.insertLeave(mv, { dept: 'A', start: d(10) });
    await t.setDepartment(mv.id, 'B');
    expect((await reject(U.supA, id, { approval_notes: 'x' })).status).toBe(403);
    expect((await reject(U.supB, id, { approval_notes: 'x' })).status).toBe(200);
  });
  it('不存在的單 → 404', async () => {
    expect((await reject(U.supA, 'nope', { approval_notes: 'x' })).status).toBe(404);
  });
  it('駁回之後申請人再申請同日期 → 200（REJECTED 不擋）', async () => {
    const created = await t.api('POST', '/api/leaves', U.empA.token, {
      leave_type: 'SICK',
      start_date: d(10),
      end_date: d(10),
    });
    await reject(U.supA, created.body.id, { approval_notes: 'x' });
    const again = await t.api('POST', '/api/leaves', U.empA.token, {
      leave_type: 'SICK',
      start_date: d(10),
      end_date: d(10),
    });
    expect(again.status).toBe(200);
  });
});

describe('DELETE /api/leaves/:id（取消）', () => {
  const del = (who, id) => t.api('DELETE', `/api/leaves/${id}`, who.token);

  for (const st of ['PENDING', 'CONFLICT', 'APPROVED']) {
    it(`本人取消自己 ${st} 的單 → 200，狀態 CANCELLED`, async () => {
      const id = await t.insertLeave(U.empA, { dept: 'A', status: st, start: d(10) });
      const r = await del(U.empA, id);
      expect(r.status).toBe(200);
      expect(r.body).toEqual({ success: true });
      expect(row(id).status).toBe('CANCELLED');
    });
  }
  for (const st of ['REJECTED', 'CANCELLED']) {
    it(`本人取消 ${st} 的單 → 400，狀態不被覆蓋`, async () => {
      const id = await t.insertLeave(U.empA, { dept: 'A', status: st, start: d(10) });
      expect((await del(U.empA, id)).status).toBe(400);
      expect(row(id).status).toBe(st);
    });
  }
  it('本部門主管取消員工 PENDING 單 → 200', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    expect((await del(U.supA, id)).status).toBe(200);
    expect(row(id).status).toBe('CANCELLED');
  });
  it('本部門主管取消員工 APPROVED 單 → 200', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', status: 'APPROVED', start: d(10) });
    expect((await del(U.supA, id)).status).toBe(200);
  });
  it('他部門主管取消 → 403，狀態不變', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    expect((await del(U.supB, id)).status).toBe(403);
    expect(row(id).status).toBe('PENDING');
  });
  it('同部門其他一般員工取消 → 403', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    expect((await del(U.empA2, id)).status).toBe(403);
    expect(row(id).status).toBe('PENDING');
  });
  it('MANAGER／BOSS 取消任一部門的單 → 200', async () => {
    const a = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    const b = await t.insertLeave(U.empB, { dept: 'B', start: d(10) });
    expect((await del(U.mgr, a)).status).toBe(200);
    expect((await del(U.boss, b)).status).toBe(200);
  });
  it('主管取消自己的單（走本人路徑）→ 200', async () => {
    const id = await t.insertLeave(U.supA, { dept: 'A', start: d(10) });
    expect((await del(U.supA, id)).status).toBe(200);
  });
  it('員工調走後舊部門主管取消 → 403', async () => {
    const mv = await t.makeUser({ role: 'EMPLOYEE', department: 'A' });
    const id = await t.insertLeave(mv, { dept: 'A', start: d(10) });
    await t.setDepartment(mv.id, 'B');
    expect((await del(U.supA, id)).status).toBe(403);
    expect((await del(U.supB, id)).status).toBe(200);
  });
  it('不存在的單 → 404', async () => {
    expect((await del(U.empA, 'nope')).status).toBe(404);
  });
  it('取消同一張單兩次：第二次 400', async () => {
    const id = await t.insertLeave(U.empA, { dept: 'A', start: d(10) });
    expect((await del(U.empA, id)).status).toBe(200);
    expect((await del(U.empA, id)).status).toBe(400);
  });
});

describe('請假規則 /rules/:departmentId', () => {
  const put = (who, dept, body) => t.api('PUT', `/api/leaves/rules/${dept}`, who.token, body);

  it('GET 沒有規則列 → 回預設值 2/3/3', async () => {
    const r = await t.api('GET', '/api/leaves/rules/A', U.empA.token);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      department_id: 'A',
      max_concurrent_leaves: 2,
      min_on_duty_staff: 3,
      min_advance_days: 3,
    });
  });
  it('GET 沒有規則列不會寫入資料庫', async () => {
    await t.api('GET', '/api/leaves/rules/Z', U.empA.token);
    expect(t.dbAll('SELECT * FROM department_leave_rules')).toHaveLength(0);
  });
  it('PUT 只給一欄（無既有列）→ 建立，其餘欄位用預設', async () => {
    const r = await put(U.supA, 'A', { max_concurrent_leaves: 5 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      max_concurrent_leaves: 5,
      min_on_duty_staff: 3,
      min_advance_days: 3,
    });
  });
  it('PUT 先改一欄再改另一欄 → 先前的值保留不被覆蓋', async () => {
    await put(U.supA, 'A', { max_concurrent_leaves: 5 });
    const r = await put(U.supA, 'A', { min_advance_days: 1 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      max_concurrent_leaves: 5,
      min_advance_days: 1,
      min_on_duty_staff: 3,
    });
    expect(
      t.dbAll('SELECT * FROM department_leave_rules WHERE department_id = ?', ['A'])
    ).toHaveLength(1);
  });
  it('PUT 空 body → 200，值不變', async () => {
    await put(U.supA, 'A', { max_concurrent_leaves: 5 });
    const r = await put(U.supA, 'A', {});
    expect(r.status).toBe(200);
    expect(r.body.max_concurrent_leaves).toBe(5);
  });
  it('PUT 數字字串 "4" → 接受並存成 4', async () => {
    const r = await put(U.supA, 'A', { max_concurrent_leaves: '4' });
    expect(r.status).toBe(200);
    expect(r.body.max_concurrent_leaves).toBe(4);
  });
  it('PUT 0 → 接受（≥0）', async () => {
    const r = await put(U.supA, 'A', { min_advance_days: 0 });
    expect(r.status).toBe(200);
    expect(r.body.min_advance_days).toBe(0);
  });
  for (const [label, val] of [
    ['負數 -1', -1],
    ['小數 1.5', 1.5],
    ['字串 abc', 'abc'],
    ['空字串', ''],
    ['null', null],
    ['布林 true', true],
  ]) {
    it(`PUT 值為 ${label} → 400，不寫入`, async () => {
      const r = await put(U.supA, 'A', { min_advance_days: val });
      expect(r.status).toBe(400);
      expect(t.dbAll('SELECT * FROM department_leave_rules')).toHaveLength(0);
    });
  }
  it('PUT 一欄合法一欄不合法 → 400 且整筆不套用', async () => {
    await put(U.supA, 'A', { max_concurrent_leaves: 5 });
    const r = await put(U.supA, 'A', { max_concurrent_leaves: 9, min_advance_days: -1 });
    expect(r.status).toBe(400);
    expect(
      t.dbGet(
        'SELECT max_concurrent_leaves m FROM department_leave_rules WHERE department_id = ?',
        ['A']
      ).m
    ).toBe(5);
  });
  it('他部門主管改 → 403', async () => {
    expect((await put(U.supB, 'A', { min_advance_days: 1 })).status).toBe(403);
  });
  it('一般員工改 → 403', async () => {
    expect((await put(U.empA, 'A', { min_advance_days: 1 })).status).toBe(403);
  });
  it('EMPLOYEE 只有 APPROVE_LEAVES（沒有 MANAGE_LEAVE_RULES）改 → 403', async () => {
    expect((await put(U.empPermA, 'A', { min_advance_days: 1 })).status).toBe(403);
  });
  it('EMPLOYEE+MANAGE_LEAVE_RULES 改本部門 → 200；改他部門 → 403', async () => {
    const e = await t.makeUser({
      role: 'EMPLOYEE',
      department: 'A',
      permissions: ['MANAGE_LEAVE_RULES'],
    });
    expect((await put(e, 'A', { min_advance_days: 1 })).status).toBe(200);
    expect((await put(e, 'B', { min_advance_days: 1 })).status).toBe(403);
  });
  it('MANAGER／BOSS 可改任何部門', async () => {
    expect((await put(U.mgr, 'A', { min_advance_days: 1 })).status).toBe(200);
    expect((await put(U.boss, 'B', { min_advance_days: 1 })).status).toBe(200);
  });
  it('SUPERVISOR+APPROVE_LEAVES（跨部門審核）不代表可改他部門規則 → 403', async () => {
    expect((await put(U.supAperm, 'B', { min_advance_days: 1 })).status).toBe(403);
  });
});
