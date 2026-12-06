const { createTestApp, taipeiToday } = require('./helpers/testApp');

let t;
let U;
// 下個月（相對今天算）；排假 DELETE 不能動過去月份，所以測試一律用下個月
const T = taipeiToday();
const ty = parseInt(T.slice(0, 4), 10);
const tm = parseInt(T.slice(5, 7), 10);
const NY = tm === 12 ? ty + 1 : ty;
const NM = tm === 12 ? 1 : tm + 1;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  t.db.db.prepare('DELETE FROM schedules').run();
  t.db.db.prepare('DELETE FROM schedule_rules').run();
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

const row = (id) => t.dbGet('SELECT * FROM schedules WHERE id = ?', [id]);
const ids = (res) => (res.body || []).map((x) => x.id);
const post = (who, body) => t.api('POST', '/api/schedules', who.token, body);
const approve = (who, id, body = {}) =>
  t.api('POST', `/api/schedules/${id}/approve`, who.token, body);
const reject = (who, id, body) => t.api('POST', `/api/schedules/${id}/reject`, who.token, body);
const put = (who, id, body) => t.api('PUT', `/api/schedules/${id}`, who.token, body);
const del = (who, id) => t.api('DELETE', `/api/schedules/${id}`, who.token);
const mk = (user, over = {}) =>
  t.insertSchedule(user, { year: NY, month: NM, days: [3, 4], ...over });

describe('認證', () => {
  it('沒帶 token → 401', async () => {
    expect((await t.api('GET', '/api/schedules', null)).status).toBe(401);
  });
});

describe('GET /api/schedules 可見範圍', () => {
  it('BOSS／MANAGER／有權限主管（ALL）→ 看得到所有部門所有狀態', async () => {
    const a = await mk(U.empA, { status: 'PENDING' });
    const b = await mk(U.empB, { status: 'REJECTED' });
    for (const who of [U.boss, U.mgr, U.supAperm]) {
      const r = await t.api('GET', '/api/schedules', who.token);
      expect(r.status).toBe(200);
      expect(ids(r)).toEqual(expect.arrayContaining([a, b]));
    }
  });
  it('SUPERVISOR（DEPT）→ 本部門全部狀態＋自己的；看不到他部門', async () => {
    const pend = await mk(U.empA, { status: 'PENDING' });
    const rej = await mk(U.empA2, { status: 'REJECTED' });
    const own = await mk(U.supA, { status: 'PENDING' });
    const other = await mk(U.empB, { status: 'APPROVED' });
    const r = await t.api('GET', '/api/schedules', U.supA.token);
    expect(ids(r)).toEqual(expect.arrayContaining([pend, rej, own]));
    expect(ids(r)).not.toContain(other);
  });
  it('EMPLOYEE+APPROVE_LEAVES（DEPT）→ 本部門的待審單看得到', async () => {
    const pend = await mk(U.empA, { status: 'PENDING' });
    const r = await t.api('GET', '/api/schedules', U.empPermA.token);
    expect(ids(r)).toContain(pend);
  });
  it('一般員工（NONE）→ 自己的各狀態＋本部門他人「已批准」的；看不到他人待審／已駁回、他部門', async () => {
    const mine = await mk(U.empA, { status: 'PENDING' });
    const peerApproved = await mk(U.empA2, { status: 'APPROVED' });
    const peerPending = await mk(U.empPermA, { status: 'PENDING' });
    const peerRejected = await mk(U.supA, { status: 'REJECTED' });
    const otherDeptApproved = await mk(U.empB, { status: 'APPROVED' });
    const r = await t.api('GET', '/api/schedules', U.empA.token);
    expect(ids(r)).toEqual(expect.arrayContaining([mine, peerApproved]));
    expect(ids(r)).not.toContain(peerPending);
    expect(ids(r)).not.toContain(peerRejected);
    expect(ids(r)).not.toContain(otherDeptApproved);
  });
  it('排假單 department_id 為空字串：現任部門主管看得到、他部門主管看不到', async () => {
    const id = await mk(U.empA, { dept: '' });
    expect(ids(await t.api('GET', '/api/schedules', U.supA.token))).toContain(id);
    expect(ids(await t.api('GET', '/api/schedules', U.supB.token))).not.toContain(id);
  });
  it('員工調部門 A→B（舊單掛 A）：回傳 department_id=B、B 主管看得到、A 主管看不到', async () => {
    const mv = await t.makeUser({ role: 'EMPLOYEE', department: 'A' });
    const id = await mk(mv, { dept: 'A' });
    await t.setDepartment(mv.id, 'B');
    const rb = await t.api('GET', '/api/schedules', U.supB.token);
    expect(rb.body.find((x) => x.id === id).department_id).toBe('B');
    expect(ids(await t.api('GET', '/api/schedules', U.supA.token))).not.toContain(id);
  });
  it('依 年、月 由新到舊排序', async () => {
    const older = await t.insertSchedule(U.empA, {
      year: NY,
      month: NM,
      days: [1],
      status: 'REJECTED',
    });
    const newer = await t.insertSchedule(U.empA, {
      year: NY + 1,
      month: NM,
      days: [1],
      status: 'REJECTED',
    });
    const r = await t.api('GET', '/api/schedules', U.empA.token);
    expect(ids(r)).toEqual([newer, older]);
  });
});

describe('POST /api/schedules 送出', () => {
  it('員工送 [3,4] → 200，total_days=2、PENDING、department_id＝申請人部門，DB 一致', async () => {
    const r = await post(U.empA, { year: NY, month: NM, selectedDays: [3, 4] });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(r.body.schedule).toMatchObject({
      total_days: 2,
      status: 'PENDING',
      department_id: 'A',
      user_id: U.empA.id,
      year: NY,
      month: NM,
    });
    expect(row(r.body.schedule.id)).toMatchObject({
      total_days: 2,
      status: 'PENDING',
      department_id: 'A',
    });
    expect(JSON.parse(row(r.body.schedule.id).selected_days)).toEqual([3, 4]);
  });
  it('前端亂傳 total_days:99 → 後端忽略、以 selectedDays 長度算', async () => {
    const r = await post(U.empA, { year: NY, month: NM, selectedDays: [3, 4], total_days: 99 });
    expect(r.body.schedule.total_days).toBe(2);
  });
  it('員工已調到 B → 單的 department_id 是 B', async () => {
    const mv = await t.makeUser({ role: 'EMPLOYEE', department: 'A' });
    await t.setDepartment(mv.id, 'B');
    const r = await post(mv, { year: NY, month: NM, selectedDays: [3] });
    expect(r.body.schedule.department_id).toBe('B');
  });
  for (const [label, body] of [
    ['year 為字串', { year: '2030', month: 5, selectedDays: [1] }],
    ['year 小於 2020', { year: 1999, month: 5, selectedDays: [1] }],
    ['year 大於 2100', { year: 2101, month: 5, selectedDays: [1] }],
    ['month 為 0', { year: 2030, month: 0, selectedDays: [1] }],
    ['month 為 13', { year: 2030, month: 13, selectedDays: [1] }],
    ['month 為小數', { year: 2030, month: 5.5, selectedDays: [1] }],
    ['缺 year', { month: 5, selectedDays: [1] }],
    ['缺 selectedDays', { year: 2030, month: 5 }],
    ['selectedDays 為空陣列', { year: 2030, month: 5, selectedDays: [] }],
    ['selectedDays 不是陣列', { year: 2030, month: 5, selectedDays: '1,2' }],
    ['selectedDays 含字串', { year: 2030, month: 5, selectedDays: ['a', 2] }],
    ['selectedDays 含數字字串 "3"', { year: 2030, month: 5, selectedDays: ['3'] }],
    ['selectedDays 含小數', { year: 2030, month: 5, selectedDays: [1.5] }],
    ['selectedDays 含 0', { year: 2030, month: 5, selectedDays: [0] }],
    ['selectedDays 含負數', { year: 2030, month: 5, selectedDays: [-1] }],
    ['selectedDays 超出當月天數（5 月 32）', { year: 2030, month: 5, selectedDays: [32] }],
    ['selectedDays 重複', { year: 2030, month: 5, selectedDays: [1, 1] }],
    ['selectedDays 含 null', { year: 2030, month: 5, selectedDays: [null] }],
  ]) {
    it(`${label} → 400 且不寫入`, async () => {
      const r = await post(U.empA, body);
      expect(r.status).toBe(400);
      expect(t.dbAll('SELECT id FROM schedules')).toHaveLength(0);
    });
  }
  it('2 月只有 28 天：2030-02 選 29 → 400；選 28 → 200', async () => {
    expect((await post(U.empA, { year: 2030, month: 2, selectedDays: [29] })).status).toBe(400);
    expect((await post(U.empA, { year: 2030, month: 2, selectedDays: [28] })).status).toBe(200);
  });
  it('閏年 2032-02 選 29 → 200', async () => {
    expect((await post(U.empA, { year: 2032, month: 2, selectedDays: [29] })).status).toBe(200);
  });
  it('30 天的月份（2030-04）選 31 → 400', async () => {
    expect((await post(U.empA, { year: 2030, month: 4, selectedDays: [31] })).status).toBe(400);
  });
  it('year 邊界：2100 → 200；2020（過去月份）→ 400；2019 → 400', async () => {
    expect((await post(U.empA, { year: 2020, month: 1, selectedDays: [1] })).status).toBe(400);
    expect((await post(U.empA, { year: 2019, month: 12, selectedDays: [1] })).status).toBe(400);
    expect((await post(U.empA, { year: 2100, month: 12, selectedDays: [1] })).status).toBe(200);
  });
  it('沒有規則列時上限預設 8：選 8 天 → 200；選 9 天 → 400', async () => {
    const eight = [1, 2, 3, 4, 5, 6, 7, 8];
    expect((await post(U.empA, { year: NY, month: NM, selectedDays: eight })).status).toBe(200);
    const r = await post(U.empA2, { year: NY, month: NM, selectedDays: [...eight, 9] });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain('8');
  });
  it('部門規則 max_days_per_month=2：選 3 天 → 400；選 2 天 → 200', async () => {
    await t.api('PUT', '/api/schedules/rules/A', U.supA.token, { max_days_per_month: 2 });
    expect((await post(U.empA, { year: NY, month: NM, selectedDays: [1, 2, 3] })).status).toBe(400);
    expect((await post(U.empA, { year: NY, month: NM, selectedDays: [1, 2] })).status).toBe(200);
  });
  it('規則套用的是申請人「現在」的部門（A→B，B 規則上限 1）', async () => {
    await t.api('PUT', '/api/schedules/rules/B', U.supB.token, { max_days_per_month: 1 });
    const mv = await t.makeUser({ role: 'EMPLOYEE', department: 'A' });
    await t.setDepartment(mv.id, 'B');
    expect((await post(mv, { year: NY, month: NM, selectedDays: [1, 2] })).status).toBe(400);
  });
  it('規則列 max_days_per_month 為 NULL → 退回預設 8', async () => {
    t.db.db
      .prepare(
        "INSERT INTO schedule_rules (id, department_id, max_days_per_month) VALUES ('r1', 'A', NULL)"
      )
      .run();
    expect(
      (await post(U.empA, { year: NY, month: NM, selectedDays: [1, 2, 3, 4, 5, 6, 7, 8] })).status
    ).toBe(200);
  });
  it('同人同年月已有 PENDING → 409「這個月已送過假表」', async () => {
    await post(U.empA, { year: NY, month: NM, selectedDays: [3] });
    const r = await post(U.empA, { year: NY, month: NM, selectedDays: [5] });
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('已送過');
    expect(t.dbAll('SELECT id FROM schedules')).toHaveLength(1);
  });
  it('同人同年月已有 APPROVED → 409', async () => {
    await mk(U.empA, { status: 'APPROVED' });
    expect((await post(U.empA, { year: NY, month: NM, selectedDays: [5] })).status).toBe(409);
  });
  for (const st of ['REJECTED', 'CANCELLED']) {
    it(`同人同年月只有 ${st} 的舊單 → 可再送（200）`, async () => {
      await mk(U.empA, { status: st });
      expect((await post(U.empA, { year: NY, month: NM, selectedDays: [5] })).status).toBe(200);
    });
  }
  it('別人同年月已送 → 不影響我（200）', async () => {
    await mk(U.empA2, { status: 'PENDING' });
    expect((await post(U.empA, { year: NY, month: NM, selectedDays: [5] })).status).toBe(200);
  });
  it('同人不同月 → 200', async () => {
    await mk(U.empA, { status: 'PENDING' });
    const m2 = NM === 12 ? 1 : NM + 1;
    expect(
      (await post(U.empA, { year: NM === 12 ? NY + 1 : NY, month: m2, selectedDays: [5] })).status
    ).toBe(200);
  });
  it('撤回（刪除）後同年月可以重送', async () => {
    const first = await post(U.empA, { year: NY, month: NM, selectedDays: [3] });
    expect((await del(U.empA, first.body.schedule.id)).status).toBe(200);
    expect((await post(U.empA, { year: NY, month: NM, selectedDays: [4] })).status).toBe(200);
  });
});

describe('POST /:id/approve', () => {
  it('本部門主管批 PENDING → 200，APPROVED、reviewed_by、review_notes 預設空字串', async () => {
    const id = await mk(U.empA);
    const r = await approve(U.supA, id);
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(r.body.schedule).toMatchObject({ status: 'APPROVED', reviewed_by: U.supA.id });
    expect(row(id)).toMatchObject({ status: 'APPROVED', reviewed_by: U.supA.id, review_notes: '' });
    expect(row(id).reviewed_at).toBeTruthy();
  });
  it('批准時附備註 → 備註存入', async () => {
    const id = await mk(U.empA);
    await approve(U.supA, id, { review_notes: '好' });
    expect(row(id).review_notes).toBe('好');
  });
  it('他部門主管批 → 403，單維持 PENDING', async () => {
    const id = await mk(U.empA);
    expect((await approve(U.supB, id)).status).toBe(403);
    expect(row(id).status).toBe('PENDING');
  });
  it('一般員工批 → 403', async () => {
    const id = await mk(U.empA2);
    expect((await approve(U.empA, id)).status).toBe(403);
  });
  it('EMPLOYEE+APPROVE_LEAVES 批同部門 → 200；批他部門 → 403', async () => {
    const a = await mk(U.empA);
    const b = await mk(U.empB);
    expect((await approve(U.empPermA, a)).status).toBe(200);
    expect((await approve(U.empPermA, b)).status).toBe(403);
  });
  it('SUPERVISOR+APPROVE_LEAVES 跨部門批 → 200', async () => {
    expect((await approve(U.supAperm, await mk(U.empB))).status).toBe(200);
  });
  it('MANAGER／BOSS 批任何部門 → 200', async () => {
    expect((await approve(U.mgr, await mk(U.empA))).status).toBe(200);
    expect((await approve(U.boss, await mk(U.empB))).status).toBe(200);
  });
  it('主管批自己的排假 → 400', async () => {
    const id = await mk(U.supA);
    const r = await approve(U.supA, id);
    expect(r.status).toBe(400);
    expect(row(id).status).toBe('PENDING');
  });
  it('MANAGER 批主管的 → 200；MANAGER 批自己的 → 400；BOSS 批自己的 → 200', async () => {
    expect((await approve(U.mgr, await mk(U.supA))).status).toBe(200);
    expect((await approve(U.mgr, await mk(U.mgr))).status).toBe(400);
    expect((await approve(U.boss, await mk(U.boss))).status).toBe(200);
  });
  for (const st of ['APPROVED', 'REJECTED', 'CANCELLED']) {
    it(`已處理（${st}）再批准 → 400，狀態不變`, async () => {
      const id = await mk(U.empA, { status: st });
      expect((await approve(U.supA, id)).status).toBe(400);
      expect(row(id).status).toBe(st);
    });
  }
  it('員工調走 A→B：A 主管批 → 403；B 主管批 → 200', async () => {
    const mv = await t.makeUser({ role: 'EMPLOYEE', department: 'A' });
    const id = await mk(mv, { dept: 'A' });
    await t.setDepartment(mv.id, 'B');
    expect((await approve(U.supA, id)).status).toBe(403);
    expect((await approve(U.supB, id)).status).toBe(200);
  });
  it('不存在的 id → 404', async () => {
    expect((await approve(U.supA, 'nope')).status).toBe(404);
  });
  it('同時批准與駁回：恰一個成功，最終狀態與成功者一致', async () => {
    const id = await mk(U.empA);
    const [a, b] = await Promise.all([
      approve(U.supA, id),
      reject(U.supAperm, id, { review_notes: 'x' }),
    ]);
    const codes = [a.status, b.status].sort();
    expect(codes[0]).toBe(200);
    expect([400, 409]).toContain(codes[1]);
    expect(row(id).status).toBe(a.status === 200 ? 'APPROVED' : 'REJECTED');
  });
});

describe('POST /:id/reject', () => {
  it('主管駁回附原因 → 200，REJECTED、reviewed_by、備註存入', async () => {
    const id = await mk(U.empA);
    const r = await reject(U.supA, id, { review_notes: '人力不足' });
    expect(r.status).toBe(200);
    expect(r.body.schedule.status).toBe('REJECTED');
    expect(row(id)).toMatchObject({
      status: 'REJECTED',
      reviewed_by: U.supA.id,
      review_notes: '人力不足',
    });
  });
  for (const [label, body] of [
    ['不帶備註', {}],
    ['空字串', { review_notes: '' }],
    ['全空白', { review_notes: '  ' }],
    ['非字串', { review_notes: 5 }],
  ]) {
    it(`${label} → 400，單維持 PENDING`, async () => {
      const id = await mk(U.empA);
      expect((await reject(U.supA, id, body)).status).toBe(400);
      expect(row(id).status).toBe('PENDING');
    });
  }
  it('review_notes 為物件／陣列／超過 1000 字 → 400（reject 與 approve），單維持 PENDING', async () => {
    for (const bad of [{ a: 1 }, ['x'], 'x'.repeat(1001)]) {
      const id = await mk(U.empA);
      expect((await reject(U.supA, id, { review_notes: bad })).status).toBe(400);
      expect((await approve(U.supA, id, { review_notes: bad })).status).toBe(400);
      expect(row(id).status).toBe('PENDING');
    }
  });
  it('他部門主管駁回 → 403', async () => {
    expect((await reject(U.supB, await mk(U.empA), { review_notes: 'x' })).status).toBe(403);
  });
  it('一般員工駁回 → 403', async () => {
    expect((await reject(U.empA, await mk(U.empA2), { review_notes: 'x' })).status).toBe(403);
  });
  it('主管駁回自己的排假 → 400', async () => {
    expect((await reject(U.supA, await mk(U.supA), { review_notes: 'x' })).status).toBe(400);
  });
  it('BOSS 駁回自己的 → 200', async () => {
    expect((await reject(U.boss, await mk(U.boss), { review_notes: 'x' })).status).toBe(200);
  });
  for (const st of ['APPROVED', 'REJECTED', 'CANCELLED']) {
    it(`已處理（${st}）再駁回 → 400，狀態不變`, async () => {
      const id = await mk(U.empA, { status: st });
      expect((await reject(U.supA, id, { review_notes: 'x' })).status).toBe(400);
      expect(row(id).status).toBe(st);
    });
  }
  it('不存在的 id → 404', async () => {
    expect((await reject(U.supA, 'nope', { review_notes: 'x' })).status).toBe(404);
  });
});

describe('PUT /:id 主管調整', () => {
  it('本部門主管調整 PENDING → 200，selected_days 與 total_days 更新', async () => {
    const id = await mk(U.empA, { days: [3, 4] });
    const r = await put(U.supA, id, { selectedDays: [5, 6, 7] });
    expect(r.status).toBe(200);
    expect(r.body.schedule.total_days).toBe(3);
    expect(JSON.parse(row(id).selected_days)).toEqual([5, 6, 7]);
    expect(row(id).total_days).toBe(3);
    expect(row(id).status).toBe('PENDING');
  });
  it('調整 APPROVED 的單 → 200，狀態仍是 APPROVED', async () => {
    const id = await mk(U.empA, { status: 'APPROVED' });
    expect((await put(U.supA, id, { selectedDays: [9] })).status).toBe(200);
    expect(row(id).status).toBe('APPROVED');
  });
  for (const st of ['REJECTED', 'CANCELLED']) {
    it(`調整 ${st} 的單 → 400，內容不變`, async () => {
      const id = await mk(U.empA, { status: st, days: [3, 4] });
      expect((await put(U.supA, id, { selectedDays: [9] })).status).toBe(400);
      expect(JSON.parse(row(id).selected_days)).toEqual([3, 4]);
    });
  }
  it('缺 selectedDays → 400（不是 500）', async () => {
    const id = await mk(U.empA);
    expect((await put(U.supA, id, {})).status).toBe(400);
  });
  for (const [label, days] of [
    ['空陣列', []],
    ['重複', [3, 3]],
    ['含字串', ['a']],
    ['超出當月', [0, 32]],
    ['非陣列', 'x'],
  ]) {
    it(`selectedDays ${label} → 400，內容不變`, async () => {
      const id = await mk(U.empA, { days: [3, 4] });
      expect((await put(U.supA, id, { selectedDays: days })).status).toBe(400);
      expect(JSON.parse(row(id).selected_days)).toEqual([3, 4]);
    });
  }
  it('依該單的年月驗證天數：2 月單選 29 → 400', async () => {
    const id = await t.insertSchedule(U.empA, { year: 2030, month: 2, days: [1] });
    expect((await put(U.supA, id, { selectedDays: [29] })).status).toBe(400);
  });
  it('他部門主管調整 → 403', async () => {
    expect((await put(U.supB, await mk(U.empA), { selectedDays: [9] })).status).toBe(403);
  });
  it('一般員工調整自己的單 → 403', async () => {
    expect((await put(U.empA, await mk(U.empA), { selectedDays: [9] })).status).toBe(403);
  });
  it('主管調整自己的單 → 400；BOSS 調整自己的單 → 200', async () => {
    expect((await put(U.supA, await mk(U.supA), { selectedDays: [9] })).status).toBe(400);
    expect((await put(U.boss, await mk(U.boss), { selectedDays: [9] })).status).toBe(200);
  });
  it('MANAGER 調整他部門員工 → 200', async () => {
    expect((await put(U.mgr, await mk(U.empB), { selectedDays: [9] })).status).toBe(200);
  });
  it('不存在的 id → 404', async () => {
    expect((await put(U.supA, 'nope', { selectedDays: [1] })).status).toBe(404);
  });

  describe('人力衝突計算', () => {
    let C;
    beforeEach(async () => {
      // 部門 C：1 主管＋3 員工＝4 人在職，另有 1 位停用帳號
      C = {
        sup: await t.makeUser({ role: 'SUPERVISOR', department: 'C' }),
        e1: await t.makeUser({ role: 'EMPLOYEE', department: 'C' }),
        e2: await t.makeUser({ role: 'EMPLOYEE', department: 'C' }),
        e3: await t.makeUser({ role: 'EMPLOYEE', department: 'C' }),
        gone: await t.makeUser({ role: 'EMPLOYEE', department: 'C' }),
      };
      await t.deactivate(C.gone.id);
    });
    it('在職 4 人、已批准 1 人休、再排 1 人同日 → 在職 2 < 3：has_conflict=1，details 只含該日', async () => {
      await t.insertSchedule(C.e1, { year: NY, month: NM, days: [5], status: 'APPROVED' });
      const id = await t.insertSchedule(C.e2, { year: NY, month: NM, days: [6] });
      const r = await put(C.sup, id, { selectedDays: [5] });
      expect(r.status).toBe(200);
      expect(row(id).has_conflict).toBe(1);
      expect(JSON.parse(row(id).conflict_details)).toEqual([{ day: 5, onDuty: 2, required: 3 }]);
    });
    it('停用帳號不算在人力內（算進去的話在職會是 3 而不報衝突）', async () => {
      await t.insertSchedule(C.e1, { year: NY, month: NM, days: [5], status: 'APPROVED' });
      const id = await t.insertSchedule(C.e2, { year: NY, month: NM, days: [6] });
      await put(C.sup, id, { selectedDays: [5] });
      expect(row(id).has_conflict).toBe(1);
    });
    it('只有自己休、在職 3 → 剛好滿足下限 → has_conflict=0 且 conflict_details 為 null', async () => {
      const id = await t.insertSchedule(C.e2, { year: NY, month: NM, days: [6] });
      await put(C.sup, id, { selectedDays: [5] });
      expect(row(id).has_conflict).toBe(0);
      expect(row(id).conflict_details).toBeNull();
    });
    it('只有「已批准」的他人單計入人力；他人 PENDING 單不計', async () => {
      await t.insertSchedule(C.e1, { year: NY, month: NM, days: [5], status: 'PENDING' });
      const id = await t.insertSchedule(C.e2, { year: NY, month: NM, days: [6] });
      await put(C.sup, id, { selectedDays: [5] });
      expect(row(id).has_conflict).toBe(0);
    });
    it('規則 min_on_duty_staff 為 NULL → 用預設 3', async () => {
      t.db.db
        .prepare(
          "INSERT INTO schedule_rules (id, department_id, min_on_duty_staff) VALUES ('rn', 'C', NULL)"
        )
        .run();
      await t.insertSchedule(C.e1, { year: NY, month: NM, days: [5], status: 'APPROVED' });
      const id = await t.insertSchedule(C.e2, { year: NY, month: NM, days: [6] });
      await put(C.sup, id, { selectedDays: [5] });
      expect(JSON.parse(row(id).conflict_details)).toEqual([{ day: 5, onDuty: 2, required: 3 }]);
    });
    it('規則 min_on_duty_staff=1 → 同樣情境不再衝突', async () => {
      await t.api('PUT', '/api/schedules/rules/C', C.sup.token, { min_on_duty_staff: 1 });
      await t.insertSchedule(C.e1, { year: NY, month: NM, days: [5], status: 'APPROVED' });
      const id = await t.insertSchedule(C.e2, { year: NY, month: NM, days: [6] });
      await put(C.sup, id, { selectedDays: [5] });
      expect(row(id).has_conflict).toBe(0);
    });
  });
});

describe('DELETE /:id 撤回／取消', () => {
  it('本人撤回自己 PENDING → 200，該列被刪除', async () => {
    const id = await mk(U.empA);
    const r = await del(U.empA, id);
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(row(id)).toBeUndefined();
  });
  it('主管撤回自己 PENDING → 200，刪除', async () => {
    const id = await mk(U.supA);
    expect((await del(U.supA, id)).status).toBe(200);
    expect(row(id)).toBeUndefined();
  });
  it('他人（同部門一般員工）刪別人的 PENDING → 403，單仍在', async () => {
    const id = await mk(U.empA);
    expect((await del(U.empA2, id)).status).toBe(403);
    expect(row(id).status).toBe('PENDING');
  });
  it('主管對員工 PENDING 單按取消 → 400（只能取消已批准）、不被刪除', async () => {
    const id = await mk(U.empA);
    expect((await del(U.supA, id)).status).toBe(400);
    expect(row(id).status).toBe('PENDING');
  });
  it('員工取消自己已批准的單 → 403，仍是 APPROVED', async () => {
    const id = await mk(U.empA, { status: 'APPROVED' });
    expect((await del(U.empA, id)).status).toBe(403);
    expect(row(id).status).toBe('APPROVED');
  });
  it('主管取消自己已批准的單 → 403（需上一層）', async () => {
    const id = await mk(U.supA, { status: 'APPROVED' });
    expect((await del(U.supA, id)).status).toBe(403);
  });
  it('本部門主管取消員工已批准的單 → 200，CANCELLED（軟刪除，列仍在）', async () => {
    const id = await mk(U.empA, { status: 'APPROVED' });
    expect((await del(U.supA, id)).status).toBe(200);
    expect(row(id).status).toBe('CANCELLED');
  });
  it('他部門主管取消 → 403', async () => {
    const id = await mk(U.empA, { status: 'APPROVED' });
    expect((await del(U.supB, id)).status).toBe(403);
    expect(row(id).status).toBe('APPROVED');
  });
  it('MANAGER 取消他部門員工已批准單 → 200（MANAGER 全域）', async () => {
    const id = await mk(U.empB, { status: 'APPROVED' });
    expect((await del(U.mgr, id)).status).toBe(200);
  });
  it('BOSS 取消自己已批准的單 → 200', async () => {
    const id = await mk(U.boss, { status: 'APPROVED' });
    expect((await del(U.boss, id)).status).toBe(200);
    expect(row(id).status).toBe('CANCELLED');
  });
  for (const st of ['REJECTED', 'CANCELLED']) {
    it(`主管取消 ${st} 的單 → 400，不覆蓋`, async () => {
      const id = await mk(U.empA, { status: st });
      expect((await del(U.supA, id)).status).toBe(400);
      expect(row(id).status).toBe(st);
    });
  }
  it('取消過去月份已批准的單 → 400', async () => {
    const id = await t.insertSchedule(U.empA, {
      year: NY - 1,
      month: NM,
      days: [3],
      status: 'APPROVED',
    });
    const r = await del(U.supA, id);
    expect(r.status).toBe(400);
    expect(row(id).status).toBe('APPROVED');
  });
  it('取消當月已批准的單 → 200（當月不算過去）', async () => {
    const id = await t.insertSchedule(U.empA, {
      year: ty,
      month: tm,
      days: [28],
      status: 'APPROVED',
    });
    expect((await del(U.supA, id)).status).toBe(200);
  });
  it('不存在的 id → 404', async () => {
    expect((await del(U.empA, 'nope')).status).toBe(404);
  });
  it('員工調走後舊部門主管取消 → 403；新部門主管 → 200', async () => {
    const mv = await t.makeUser({ role: 'EMPLOYEE', department: 'A' });
    const id = await mk(mv, { dept: 'A', status: 'APPROVED' });
    await t.setDepartment(mv.id, 'B');
    expect((await del(U.supA, id)).status).toBe(403);
    expect((await del(U.supB, id)).status).toBe(200);
  });
});

describe('排假規則 /rules/:departmentId', () => {
  const putRules = (who, dept, body) =>
    t.api('PUT', `/api/schedules/rules/${dept}`, who.token, body);

  it('GET 沒有規則列 → 回預設 8／25／3', async () => {
    const r = await t.api('GET', '/api/schedules/rules/Z', U.empA.token);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      department_id: 'Z',
      max_days_per_month: 8,
      submission_deadline: 25,
      min_on_duty_staff: 3,
    });
  });
  it('GET 沒有規則列不寫入資料庫', async () => {
    await t.api('GET', '/api/schedules/rules/Z', U.empA.token);
    expect(t.dbAll('SELECT * FROM schedule_rules')).toHaveLength(0);
  });
  it('PUT 只給一欄（無既有列）→ 建立，其餘用預設', async () => {
    const r = await putRules(U.supA, 'A', { max_days_per_month: 3 });
    expect(r.status).toBe(200);
    expect(r.body.rules).toMatchObject({
      max_days_per_month: 3,
      submission_deadline: 25,
      min_on_duty_staff: 3,
    });
  });
  it('PUT 先改一欄再改別欄 → 前一欄的值保留，且只有一列', async () => {
    await putRules(U.supA, 'A', { max_days_per_month: 3 });
    const r = await putRules(U.supA, 'A', { submission_deadline: 10 });
    expect(r.body.rules).toMatchObject({ max_days_per_month: 3, submission_deadline: 10 });
    expect(t.dbAll('SELECT id FROM schedule_rules WHERE department_id = ?', ['A'])).toHaveLength(1);
  });
  it('PUT 空 body → 200，值不變', async () => {
    await putRules(U.supA, 'A', { max_days_per_month: 3 });
    expect((await putRules(U.supA, 'A', {})).body.rules.max_days_per_month).toBe(3);
  });
  it('PUT 數字字串 "4" → 存成 4；0 → 接受', async () => {
    expect(
      (await putRules(U.supA, 'A', { max_days_per_month: '4' })).body.rules.max_days_per_month
    ).toBe(4);
    expect(
      (await putRules(U.supA, 'A', { min_on_duty_staff: 0 })).body.rules.min_on_duty_staff
    ).toBe(0);
  });
  for (const [label, val] of [
    ['負數', -2],
    ['小數', 1.5],
    ['字串 abc', 'abc'],
    ['空字串', ''],
    ['null', null],
  ]) {
    it(`PUT 值為${label} → 400，不寫入`, async () => {
      const r = await putRules(U.supA, 'A', { submission_deadline: val });
      expect(r.status).toBe(400);
      expect(t.dbAll('SELECT * FROM schedule_rules')).toHaveLength(0);
    });
  }
  it('他部門主管改 → 403', async () => {
    expect((await putRules(U.supB, 'A', { max_days_per_month: 3 })).status).toBe(403);
  });
  it('一般員工改 → 403', async () => {
    expect((await putRules(U.empA, 'A', { max_days_per_month: 3 })).status).toBe(403);
  });
  it('EMPLOYEE+MANAGE_LEAVE_RULES 改本部門 → 200；改他部門 → 403', async () => {
    const e = await t.makeUser({
      role: 'EMPLOYEE',
      department: 'A',
      permissions: ['MANAGE_LEAVE_RULES'],
    });
    expect((await putRules(e, 'A', { max_days_per_month: 3 })).status).toBe(200);
    expect((await putRules(e, 'B', { max_days_per_month: 3 })).status).toBe(403);
  });
  it('EMPLOYEE 只有 APPROVE_LEAVES → 403', async () => {
    expect((await putRules(U.empPermA, 'A', { max_days_per_month: 3 })).status).toBe(403);
  });
  it('MANAGER／BOSS 可改任何部門', async () => {
    expect((await putRules(U.mgr, 'A', { max_days_per_month: 3 })).status).toBe(200);
    expect((await putRules(U.boss, 'B', { max_days_per_month: 3 })).status).toBe(200);
  });
  it('改完規則後 GET 回傳新值', async () => {
    await putRules(U.supA, 'A', { max_days_per_month: 6 });
    const r = await t.api('GET', '/api/schedules/rules/A', U.empA.token);
    expect(r.body.max_days_per_month).toBe(6);
  });
});
