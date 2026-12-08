/**
 * 績效路由（計畫 3.1）：讀寫矩陣、現行前端的送法（帶自編的 rev-… id）、重複列、偽造分數、稽核、
 * 以及數據中心用的 /reviews/range。只用本機暫存資料庫。
 */
const { createTestApp } = require('./helpers/testApp');
const { performanceRoutes } = require('../dist/routes/performance');
const scope = require('../dist/utils/datacenter-scope');

let t;
let U;

beforeAll(async () => {
  t = await createTestApp({
    mount: (app) => {
      app.use('/api/performance', performanceRoutes);
    },
  });
});
afterAll(async () => {
  await t.close();
});

const dept = (id, name, parent = null) =>
  t.db.db
    .prepare(
      'INSERT OR REPLACE INTO departments (id,name,theme,icon,parent_department_id) VALUES (?,?,?,?,?)'
    )
    .run(id, name, 'slate', 'x', parent);

beforeEach(async () => {
  for (const tb of ['performance_reviews', 'system_logs', 'users', 'departments'])
    t.db.db.prepare(`DELETE FROM ${tb}`).run();
  dept('Management', '營運管理部');
  dept('A', 'A 部');
  dept('A1', 'A 部下屬', 'A');
  dept('B', 'B 部');
  U = {
    boss: await t.makeUser({ role: 'BOSS', department: 'Management' }),
    mgr: await t.makeUser({ role: 'MANAGER', department: 'Management' }),
    supA: await t.makeUser({ role: 'SUPERVISOR', department: 'A' }),
    supA2: await t.makeUser({ role: 'SUPERVISOR', department: 'A' }),
    supB: await t.makeUser({ role: 'SUPERVISOR', department: 'B' }),
    empA: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    empA1: await t.makeUser({ role: 'EMPLOYEE', department: 'A1' }),
    empB: await t.makeUser({ role: 'EMPLOYEE', department: 'B' }),
  };
});

let seq = 0;
// 直接塞一列（繞過 API，用來造舊資料）。updated 預設遞增，確保後塞的比較新
function insertReview(target, o = {}) {
  const id = o.id || `seed-${++seq}`;
  const updated = o.updated_at || new Date(Date.UTC(2026, 11, 1, 0, 0, seq)).toISOString();
  t.db.db
    .prepare(
      `INSERT INTO performance_reviews (id,target_user_id,period,reviewer_id,updated_at,
         task_completion_rate,sop_completion_rate,attendance_rate,rating_work_attitude,rating_professionalism,
         rating_teamwork,manager_comment,total_score,grade,status)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      id,
      target.id,
      o.period || '2026-12',
      o.reviewer ? o.reviewer.id : null,
      updated,
      80,
      80,
      80,
      4,
      4,
      4,
      o.comment || 'seed',
      o.total === undefined ? 80 : o.total,
      o.grade || 'B',
      o.status || 'PUBLISHED'
    );
  return id;
}
const rows = () => t.dbAll('SELECT * FROM performance_reviews ORDER BY rowid');
const rowById = (id) => t.dbGet('SELECT * FROM performance_reviews WHERE id = ?', [id]);
const getList = (u, q = '') => t.api('GET', `/api/performance/reviews${q}`, u && u.token);
const post = (u, body) => t.api('POST', '/api/performance/reviews', u && u.token, body);

// 現行前端送的形狀
const frontendBody = (target, over = {}) => ({
  id: 'rev-1733650000000',
  targetUserId: target.id,
  period: '2026-12',
  reviewerId: 'whoever',
  updatedAt: new Date().toISOString(),
  metrics: { taskCompletionRate: 100, sopCompletionRate: 100, attendanceRate: 100 },
  ratingWorkAttitude: 5,
  ratingProfessionalism: 5,
  ratingTeamwork: 5,
  managerComment: '好',
  totalScore: 100,
  grade: 'S',
  status: 'PUBLISHED',
  ...over,
});

describe('GET /reviews 讀取矩陣', () => {
  beforeEach(() => {
    insertReview(U.empA, { reviewer: U.supA, status: 'DRAFT' });
    insertReview(U.empB, { reviewer: U.supB, status: 'PUBLISHED' });
    insertReview(U.supA2, { reviewer: U.boss, status: 'PUBLISHED' });
    insertReview(U.supA, { reviewer: U.boss, status: 'DRAFT', period: '2026-11' });
  });
  const targets = (r) => r.body.map((x) => x.targetUserId).sort();

  test('未登入 401', async () => {
    expect((await getList(null)).status).toBe(401);
  });
  test('BOSS、MANAGER 看全部（含草稿）', async () => {
    for (const u of [U.boss, U.mgr]) {
      const r = await getList(u);
      expect(r.status).toBe(200);
      expect(r.body).toHaveLength(4);
    }
  });
  test('SUPERVISOR：同部門一般員工（含草稿）；看不到同部門主管、他部門；看得到自己已發布的', async () => {
    const r = await getList(U.supA);
    expect(targets(r)).toEqual([U.empA.id]);
    // 自己的考核是草稿 → 看不到；改成已發布就看得到
    t.db.db
      .prepare("UPDATE performance_reviews SET status='PUBLISHED' WHERE target_user_id = ?")
      .run(U.supA.id);
    const r2 = await getList(U.supA);
    expect(targets(r2)).toEqual([U.empA.id, U.supA.id].sort());
  });
  test('EMPLOYEE：只拿到自己已發布的', async () => {
    expect((await getList(U.empA)).body).toEqual([]); // 自己的是草稿
    expect((await getList(U.empB)).body.map((x) => x.targetUserId)).toEqual([U.empB.id]);
    t.db.db
      .prepare("UPDATE performance_reviews SET status='PUBLISHED' WHERE target_user_id = ?")
      .run(U.empA.id);
    expect((await getList(U.empA)).body.map((x) => x.targetUserId)).toEqual([U.empA.id]);
  });
  test('period、userId 參數照舊；回應欄位形狀不變', async () => {
    const r = await getList(U.boss, '?period=2026-11');
    expect(r.body).toHaveLength(1);
    const r2 = await getList(U.boss, `?userId=${U.empB.id}`);
    expect(r2.body).toHaveLength(1);
    expect(Object.keys(r2.body[0]).sort()).toEqual(
      [
        'id',
        'targetUserId',
        'period',
        'reviewerId',
        'updatedAt',
        'metrics',
        'ratingWorkAttitude',
        'ratingProfessionalism',
        'ratingTeamwork',
        'managerComment',
        'totalScore',
        'grade',
        'status',
      ].sort()
    );
  });
  test('同人同月有多列時只回最新一列', async () => {
    insertReview(U.empB, { reviewer: U.boss, comment: '較新', status: 'PUBLISHED' });
    const r = await getList(U.boss, `?userId=${U.empB.id}`);
    expect(r.body).toHaveLength(1);
    expect(r.body[0].managerComment).toBe('較新');
  });
  test('updated_at 相同時取 rowid 較大的', async () => {
    const same = '2026-12-05T00:00:00.000Z';
    insertReview(U.empA1, { updated_at: same, comment: '先', status: 'PUBLISHED' });
    insertReview(U.empA1, { updated_at: same, comment: '後', status: 'PUBLISHED' });
    const r = await getList(U.boss, `?userId=${U.empA1.id}`);
    expect(r.body.map((x) => x.managerComment)).toEqual(['後']);
  });
});

describe('POST /reviews', () => {
  test('用現行前端的送法（帶資料庫沒有的 rev-… id）新增成功；再存一次不產生第二列', async () => {
    const body = frontendBody(U.empA);
    const first = await post(U.supA, body);
    expect(first.status).toBe(200);
    expect(first.body.id).toMatch(/^perf-/);
    expect(first.body.id).not.toBe(body.id);
    expect(rows()).toHaveLength(1);
    // 前端沒採用伺服器 id（舊版），同畫面再存：仍送同一個 rev-… id
    const second = await post(U.supA, { ...body, managerComment: '改過' });
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].manager_comment).toBe('改過');
    expect(rows()[0].reviewer_id).toBe(U.supA.id);
  });

  test('偽造 totalScore／grade 被忽略，由後端重算', async () => {
    const r = await post(
      U.boss,
      frontendBody(U.empA, {
        metrics: { taskCompletionRate: 100, sopCompletionRate: 100, attendanceRate: 100 },
        ratingWorkAttitude: 3,
        ratingProfessionalism: 3,
        ratingTeamwork: 3,
        totalScore: 100,
        grade: 'S',
      })
    );
    expect(r.status).toBe(200);
    expect(r.body.totalScore).toBe(84);
    expect(r.body.grade).toBe('B');
    expect(rows()[0].total_score).toBe(84);
  });

  test('不帶 status：新增是草稿；更新沿用既有狀態（已發布不會被改回草稿）', async () => {
    const noStatus = (target, over = {}) => {
      const b = frontendBody(target, over);
      delete b.status;
      return b;
    };
    const created = await post(U.boss, noStatus(U.empA));
    expect(created.body.status).toBe('DRAFT');
    await post(U.boss, frontendBody(U.empA, { status: 'PUBLISHED' }));
    expect(rows()[0].status).toBe('PUBLISHED');
    const upd = await post(U.boss, noStatus(U.empA, { managerComment: '再改' }));
    expect(upd.status).toBe(200);
    expect(upd.body.status).toBe('PUBLISHED');
    expect(rows()[0].status).toBe('PUBLISHED');
    expect(rows()).toHaveLength(1);
  });

  test('已發布改回草稿：主管 403，老闆與經理可以', async () => {
    await post(U.supA, frontendBody(U.empA, { status: 'PUBLISHED' }));
    const r = await post(U.supA, frontendBody(U.empA, { status: 'DRAFT' }));
    expect(r.status).toBe(403);
    expect(rows()[0].status).toBe('PUBLISHED');
    // 老闆接手後主管不能再動；經理也可以改回草稿
    const m = await post(U.mgr, frontendBody(U.empA, { status: 'DRAFT' }));
    expect(m.status).toBe(200);
    expect(rows()[0].status).toBe('DRAFT');
  });

  test('主管帶舊重複列的 id 送 POST → 403，兩列都沒變（繞不過上級保護）', async () => {
    const oldId = insertReview(U.empA, { reviewer: U.supA, comment: '舊列', status: 'PUBLISHED' });
    const newId = insertReview(U.empA, {
      reviewer: U.boss,
      comment: '老闆寫的',
      status: 'PUBLISHED',
    });
    const before = [rowById(oldId), rowById(newId)];
    const r = await post(U.supA, frontendBody(U.empA, { id: oldId, managerComment: '主管想蓋掉' }));
    expect(r.status).toBe(403);
    expect([rowById(oldId), rowById(newId)]).toEqual(before);
    expect(rows()).toHaveLength(2);
    // 不論帶哪個 id、帶不存在的 id，結果都一樣；也不會回 404
    for (const id of [newId, 'rev-nope']) {
      const r2 = await post(U.supA, frontendBody(U.empA, { id }));
      expect(r2.status).toBe(403);
    }
    expect([rowById(oldId), rowById(newId)]).toEqual(before);
  });

  test('有重複列時 POST 更新最新那一列，舊列不動', async () => {
    const oldId = insertReview(U.empA, { reviewer: U.boss, comment: '舊列' });
    const newId = insertReview(U.empA, { reviewer: U.boss, comment: '新列' });
    const oldBefore = rowById(oldId);
    const r = await post(U.boss, frontendBody(U.empA, { id: oldId, managerComment: '更新' }));
    expect(r.status).toBe(200);
    expect(r.body.id).toBe(newId);
    expect(rowById(newId).manager_comment).toBe('更新');
    expect(rowById(oldId)).toEqual(oldBefore);
    expect(rows()).toHaveLength(2);
  });

  test('拿別人的考核 id 但寫自己評核的對象 → id 被忽略，別人的那列不被動到', async () => {
    const otherId = insertReview(U.empB, { reviewer: U.supB, comment: '別部門' });
    const before = rowById(otherId);
    const r = await post(U.supA, frontendBody(U.empA, { id: otherId }));
    expect(r.status).toBe(200);
    expect(r.body.targetUserId).toBe(U.empA.id);
    expect(rowById(otherId)).toEqual(before);
    expect(rows()).toHaveLength(2);
  });

  test('評核人是 NULL 的舊考核：主管可以改；評核人已被刪除的則不行', async () => {
    const legacy = insertReview(U.empA, { comment: '舊', status: 'PUBLISHED' }); // reviewer_id = NULL
    const r = await post(U.supA, frontendBody(U.empA, { managerComment: '主管改' }));
    expect(r.status).toBe(200);
    expect(rowById(legacy).manager_comment).toBe('主管改');
    t.db.db
      .prepare('UPDATE performance_reviews SET reviewer_id = ? WHERE id = ?')
      .run('gone-user', legacy);
    expect((await post(U.supA, frontendBody(U.empA))).status).toBe(403);
  });

  test('主管不能蓋掉老闆寫的考核（不靠舊 id）', async () => {
    insertReview(U.empA, { reviewer: U.boss, comment: '老闆寫的', status: 'PUBLISHED' });
    const r = await post(U.supA, frontendBody(U.empA));
    expect(r.status).toBe(403);
    expect(r.body.error).toMatch(/上級/);
    expect(rows()[0].manager_comment).toBe('老闆寫的');
  });

  test('寫入權限矩陣', async () => {
    const code = async (u, target) => (await post(u, frontendBody(target))).status;
    expect(await code(U.empA, U.empA)).toBe(403);
    expect(await code(U.empA, U.empB)).toBe(403);
    expect(await code(U.supA, U.empA)).toBe(200);
    expect(await code(U.supA, U.empB)).toBe(403);
    expect(await code(U.supA, U.supA2)).toBe(403);
    expect(await code(U.supA, U.supA)).toBe(403);
    expect(await code(U.supA, U.boss)).toBe(403);
    expect(await code(U.mgr, U.empB)).toBe(200);
    expect(await code(U.mgr, U.supA)).toBe(200);
    expect(await code(U.mgr, U.boss)).toBe(403);
    expect(await code(U.mgr, U.mgr)).toBe(403);
    expect(await code(U.boss, U.supA)).toBe(200);
    expect(await code(U.boss, U.mgr)).toBe(200);
    expect(await code(U.boss, U.boss)).toBe(200);
  });

  test('403 帶中文原因；對象不存在、已停用都是 403', async () => {
    const r = await post(U.supA, frontendBody(U.empB));
    expect(r.body.error).toBe('主管只能評核本部門的一般員工');
    const ghost = await post(U.boss, frontendBody({ id: 'nobody' }));
    expect(ghost.status).toBe(403);
    await t.deactivate(U.empA.id);
    const off = await post(U.boss, frontendBody(U.empA));
    expect(off.status).toBe(403);
    expect(rows()).toHaveLength(0);
  });

  test('欄位驗證 400：月份、狀態、比率、評分、評語、缺對象', async () => {
    const bad = async (over, pattern) => {
      const r = await post(U.boss, frontendBody(U.empA, over));
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(pattern);
    };
    await bad({ period: '2026-13' }, /月份/);
    await bad({ period: '2026-1' }, /月份/);
    await bad({ status: 'DONE' }, /狀態/);
    await bad(
      { metrics: { taskCompletionRate: 101, sopCompletionRate: 0, attendanceRate: 0 } },
      /完成率/
    );
    await bad({ metrics: { taskCompletionRate: -1 } }, /完成率/);
    await bad({ ratingTeamwork: 6 }, /評分/);
    await bad({ ratingWorkAttitude: -1 }, /評分/);
    await bad({ managerComment: 'x'.repeat(2001) }, /評語/);
    await bad({ managerComment: 123 }, /評語/);
    const noTarget = await post(U.boss, { period: '2026-12' });
    expect(noTarget.status).toBe(400);
    // 邊界：0 與 5、2000 字都可以
    const ok = await post(
      U.boss,
      frontendBody(U.empA, {
        ratingTeamwork: 0,
        ratingWorkAttitude: 5,
        managerComment: 'x'.repeat(2000),
      })
    );
    expect(ok.status).toBe(200);
    expect(rows()).toHaveLength(1);
  });

  test('稽核：寫進 system_logs（動作、對象、月份、前後狀態與分數、新增或更新）', async () => {
    await post(U.supA, frontendBody(U.empA, { status: 'DRAFT' }));
    await post(U.supA, frontendBody(U.empA, { status: 'PUBLISHED' }));
    const logs = t.dbAll(
      "SELECT * FROM system_logs WHERE action = 'PERFORMANCE_REVIEW_SAVE' ORDER BY rowid"
    );
    expect(logs).toHaveLength(2);
    expect(logs[0].user_id).toBe(U.supA.id);
    const d0 = JSON.parse(logs[0].details);
    const d1 = JSON.parse(logs[1].details);
    expect(d0).toMatchObject({
      target: U.empA.id,
      period: '2026-12',
      mode: 'create',
      statusBefore: null,
      statusAfter: 'DRAFT',
    });
    expect(d1).toMatchObject({
      mode: 'update',
      statusBefore: 'DRAFT',
      statusAfter: 'PUBLISHED',
      scoreBefore: 100,
      scoreAfter: 100,
    });
  });

  test('被拒絕的請求不留稽核、不寫資料', async () => {
    await post(U.supA, frontendBody(U.empB));
    expect(
      t.dbAll("SELECT * FROM system_logs WHERE action = 'PERFORMANCE_REVIEW_SAVE'")
    ).toHaveLength(0);
    expect(rows()).toHaveLength(0);
  });

  test('未登入 401', async () => {
    expect((await post(null, frontendBody(U.empA))).status).toBe(401);
  });

  test('員工直接 POST 回 403、GET 只拿到自己已發布的', async () => {
    insertReview(U.empA, { reviewer: U.boss, status: 'PUBLISHED' });
    insertReview(U.empB, { reviewer: U.boss, status: 'PUBLISHED' });
    expect((await post(U.empA, frontendBody(U.empA))).status).toBe(403);
    const g = await getList(U.empA);
    expect(g.body.map((x) => x.targetUserId)).toEqual([U.empA.id]);
  });
});

describe('GET /reviews/range', () => {
  const range = (u, q) => t.api('GET', `/api/performance/reviews/range?${q}`, u && u.token);
  const base = 'periodFrom=2026-10&periodTo=2026-12';

  beforeEach(() => {
    insertReview(U.empA, { reviewer: U.supA, period: '2026-12', status: 'PUBLISHED' });
    insertReview(U.empA, { reviewer: U.supA, period: '2026-10', status: 'DRAFT' });
    insertReview(U.empA1, { reviewer: U.boss, period: '2026-11', status: 'PUBLISHED' });
    insertReview(U.empB, { reviewer: U.supB, period: '2026-12', status: 'PUBLISHED' });
    insertReview(U.supA2, { reviewer: U.boss, period: '2026-12', status: 'DRAFT' });
    insertReview(U.empA, { reviewer: U.boss, period: '2026-09', status: 'PUBLISHED' }); // 區間外
  });

  test('未登入 401；格式錯、起>迄、超過 24 個月都是 400 中文訊息', async () => {
    expect((await range(null, base)).status).toBe(401);
    for (const q of [
      'periodFrom=2026-1&periodTo=2026-12',
      'periodFrom=2026-10',
      'periodFrom=2026-12&periodTo=2026-10',
      'periodFrom=2024-12&periodTo=2026-12', // 25 個月
    ]) {
      const r = await range(U.boss, q);
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(/月份/);
    }
    // 剛好 24 個月可以
    expect((await range(U.boss, 'periodFrom=2025-01&periodTo=2026-12')).status).toBe(200);
  });

  test('BOSS 全公司：含草稿、帶姓名與部門；total 為過濾後列數', async () => {
    const r = await range(U.boss, base);
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(['items', 'total', 'truncated']);
    expect(r.body.total).toBe(5);
    expect(r.body.truncated).toBe(false);
    const row = r.body.items.find((x) => x.targetUserId === U.empA.id && x.period === '2026-12');
    expect(row).toMatchObject({
      targetUserName: U.empA.name,
      targetDepartmentId: 'A',
      targetDepartmentName: 'A 部',
      targetIsActive: true,
      reviewerName: U.supA.name,
      grade: 'B',
    });
  });

  test('BOSS 選上層部門含子部門；選子部門只有子部門；不存在的部門是空', async () => {
    const a = await range(U.boss, `${base}&department=A`);
    expect(a.body.items.map((x) => x.targetUserId).sort()).toEqual(
      [U.empA.id, U.empA.id, U.empA1.id, U.supA2.id].sort()
    );
    const a1 = await range(U.mgr, `${base}&department=A1`);
    expect(a1.body.items.map((x) => x.targetUserId)).toEqual([U.empA1.id]);
    const none = await range(U.boss, `${base}&department=ZZZ`);
    expect(none.body).toEqual({ items: [], total: 0, truncated: false });
    const all = await range(U.boss, `${base}&department=ALL`);
    expect(all.body.total).toBe(5);
  });

  test('SUPERVISOR：department 參數被忽略，只有同部門一般員工（不含子部門）', async () => {
    for (const q of [base, `${base}&department=B`, `${base}&department=ALL`]) {
      const r = await range(U.supA, q);
      expect(r.body.items.map((x) => x.targetUserId)).toEqual([U.empA.id, U.empA.id]);
    }
  });

  test('EMPLOYEE：只有自己已發布的，department 被忽略；員工身分也拿得到姓名與部門', async () => {
    const r = await range(U.empA, `${base}&department=B`);
    expect(r.body.items.map((x) => x.period)).toEqual(['2026-12']);
    expect(r.body.items[0]).toMatchObject({
      targetUserName: U.empA.name,
      targetDepartmentName: 'A 部',
    });
  });

  test('已刪除的對象：全公司看得到、targetUserName 是 null；選部門就不含', async () => {
    t.db.db.prepare('DELETE FROM users WHERE id = ?').run(U.empB.id);
    const r = await range(U.boss, base);
    const ghost = r.body.items.find((x) => x.targetUserId === U.empB.id);
    expect(ghost.targetUserName).toBeNull();
    const b = await range(U.boss, `${base}&department=B`);
    expect(b.body.items).toEqual([]);
  });

  test('已停用的對象 targetIsActive 為 false', async () => {
    await t.deactivate(U.empA1.id);
    const r = await range(U.boss, base);
    expect(r.body.items.find((x) => x.targetUserId === U.empA1.id).targetIsActive).toBe(false);
  });

  test('區間內同人同月重複時只算最新一列', async () => {
    insertReview(U.empB, {
      reviewer: U.boss,
      period: '2026-12',
      comment: '新',
      status: 'PUBLISHED',
    });
    const r = await range(U.boss, base);
    expect(r.body.total).toBe(5);
    expect(r.body.items.find((x) => x.targetUserId === U.empB.id).managerComment).toBe('新');
  });

  test('truncated 與 total：上限用 config 注入', async () => {
    scope.config.rangeCap = 2;
    try {
      const r = await range(U.boss, base);
      expect(r.body.items).toHaveLength(2);
      expect(r.body.total).toBe(5);
      expect(r.body.truncated).toBe(true);
    } finally {
      scope.config.rangeCap = 2000;
    }
  });

  test('部門子樹有循環不當機', async () => {
    dept('X', 'X', 'Y');
    dept('Y', 'Y', 'X');
    const u = await t.makeUser({ role: 'EMPLOYEE', department: 'Y' });
    insertReview(u, { reviewer: U.boss, period: '2026-12', status: 'PUBLISHED' });
    const r = await range(U.boss, `${base}&department=X`);
    expect(r.status).toBe(200);
    expect(r.body.items.map((x) => x.targetUserId)).toEqual([u.id]);
  });

  test('/reviews/range 沒有被 /reviews 吃掉（路徑獨立）', async () => {
    const r = await range(U.boss, base);
    expect(Array.isArray(r.body)).toBe(false);
  });
});
