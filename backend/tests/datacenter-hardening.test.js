/**
 * 評審二輪補強：員工寫入的通用 403、空部門不當同部門、評分型別驗證、舊 GET /reviews 對象已刪除、
 * 稽核寫入失敗時的現況、主管與員工視角的 unparsedCount、最新一列的排序（NULL 排最後）、
 * 以及用真的 server.js app（不 listen 到固定埠）打四支 range 路徑：未登入要 401，不是 404。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { createTestApp } = require('./helpers/testApp');
const { performanceRoutes } = require('../dist/routes/performance');
const { taskRoutes } = require('../dist/routes/tasks');
const { financeRoutes } = require('../dist/routes/finance');
const workLogsRoutes = require('../dist/routes/work-logs');
const policy = require('../dist/utils/performance-policy');
const scope = require('../dist/utils/datacenter-scope');

let t;
let U;

beforeAll(async () => {
  t = await createTestApp({
    mount: (app) => {
      app.use('/api/performance', performanceRoutes);
      app.use('/api/tasks', taskRoutes);
      app.use('/api/finance', financeRoutes);
      app.use('/api/work-logs', workLogsRoutes);
    },
  });
  try {
    t.db.db.prepare('ALTER TABLE work_logs ADD COLUMN images TEXT').run();
  } catch (e) {
    /* 已存在 */
  }
});
afterAll(async () => {
  await t.close();
});

const dept = (id, name) =>
  t.db.db
    .prepare('INSERT OR REPLACE INTO departments (id,name,theme,icon) VALUES (?,?,?,?)')
    .run(id, name, 'slate', 'x');

beforeEach(async () => {
  for (const tb of [
    'performance_reviews',
    'system_logs',
    'work_logs',
    'finance_records',
    'tasks',
    'users',
    'departments',
  ])
    t.db.db.prepare(`DELETE FROM ${tb}`).run();
  dept('Management', '營運管理部');
  dept('A', 'A 部');
  U = {
    boss: await t.makeUser({ role: 'BOSS', department: 'Management' }),
    supA: await t.makeUser({ role: 'SUPERVISOR', department: 'A' }),
    empA: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    empA2: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
  };
});

const post = (u, body) => t.api('POST', '/api/performance/reviews', u.token, body);
const body = (target, over = {}) => ({
  targetUserId: target.id,
  period: '2026-12',
  metrics: { taskCompletionRate: 80, sopCompletionRate: 80, attendanceRate: 80 },
  ratingWorkAttitude: 4,
  ratingProfessionalism: 4,
  ratingTeamwork: 4,
  managerComment: '好',
  ...over,
});
const reviewRows = () => t.dbAll('SELECT * FROM performance_reviews ORDER BY rowid');

function insReview(target, reviewer, o = {}) {
  const id = o.id || `r-${Math.random().toString(36).slice(2, 8)}`;
  t.db.db
    .prepare(
      `INSERT INTO performance_reviews (id,target_user_id,period,reviewer_id,updated_at,task_completion_rate,sop_completion_rate,
         attendance_rate,rating_work_attitude,rating_professionalism,rating_teamwork,manager_comment,total_score,grade,status)
       VALUES (?,?,?,?,?,80,80,80,4,4,4,?,80,'B',?)`
    )
    .run(
      id,
      target.id,
      o.period || '2026-12',
      reviewer ? reviewer.id : null,
      o.updated_at,
      o.comment || 'c',
      o.status || 'PUBLISHED'
    );
  return id;
}

describe('B1 員工寫入：任何 target 檢查之前就是同一句 403', () => {
  test('對象存在、不存在、已停用、自己，回應完全相同；不寫資料', async () => {
    await t.deactivate(U.empA2.id);
    const targets = [U.empA, { id: 'nobody' }, U.empA2, U.empA /* self 下面另測 */];
    const res = [];
    for (const tg of targets) res.push(await post(U.empA, body(tg)));
    for (const r of res) {
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('你沒有評核權限');
    }
    expect(reviewRows()).toHaveLength(0);
  });
  test('policy 單元：EMPLOYEE 對 null 對象也是通用原因', () => {
    expect(
      policy.canWriteReview({ id: 'e', role: 'EMPLOYEE', department: 'A' }, null, null).reason
    ).toBe('你沒有評核權限');
  });
});

describe('B2 部門為空字串或 null：不當成同部門', () => {
  test('policy：空部門主管不能評核空部門員工，也看不到', () => {
    const sup = { id: 's', role: 'SUPERVISOR', department: '' };
    const emp = { id: 'e', role: 'EMPLOYEE', department: '' };
    expect(policy.canWriteReview(sup, emp, null).ok).toBe(false);
    expect(policy.canViewReview(sup, emp, { status: 'PUBLISHED' })).toBe(false);
    const supNull = { id: 's', role: 'SUPERVISOR', department: null };
    expect(
      policy.canWriteReview(supNull, { id: 'e', role: 'EMPLOYEE', department: null }, null).ok
    ).toBe(false);
    // 有部門時照舊
    expect(
      policy.canWriteReview({ ...sup, department: 'A' }, { ...emp, department: 'A' }, null).ok
    ).toBe(true);
  });
  test('scope：空部門主管可見範圍是空集合；userInScope 不把空值當同部門', () => {
    const sc = scope.resolveScope({ role: 'SUPERVISOR', department: '' }, 'ALL', []);
    expect([...sc.deptIds]).toEqual([]);
    expect(scope.userInScope(sc, { id: 's', department: '' }, { id: 'e', department: '' })).toBe(
      false
    );
    expect(scope.userCondition(sc, { id: 's' }, 'x.user_id').sql).toBe('0');
  });
  test('路由：空部門的主管寫不了、績效／工作日誌／公費範圍都是空的', async () => {
    const supE = await t.makeUser({ role: 'SUPERVISOR', department: '' });
    const empE = await t.makeUser({ role: 'EMPLOYEE', department: '' });
    const r = await post(supE, body(empE));
    expect(r.status).toBe(403);
    insReview(empE, U.boss, { updated_at: '2026-12-01T00:00:00.000Z' });
    const range = await t.api(
      'GET',
      '/api/performance/reviews/range?periodFrom=2026-12&periodTo=2026-12',
      supE.token
    );
    expect(range.body.items).toEqual([]);
    t.db.db
      .prepare(
        'INSERT INTO work_logs (id,user_id,department_id,date,today_tasks,tomorrow_tasks,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)'
      )
      .run(
        'wl',
        empE.id,
        '',
        '2026-12-08',
        'a',
        'b',
        '2026-12-08T01:00:00.000Z',
        '2026-12-08T01:00:00.000Z'
      );
    const wl = await t.api('GET', '/api/work-logs/range?from=2026-12-08&to=2026-12-08', supE.token);
    expect(wl.body.items).toEqual([]);
    t.db.db
      .prepare(
        "INSERT INTO finance_records (id,date,amount,type,status,category,description,scope,department_id,created_at,updated_at) VALUES ('f','2026-12-08',1,'INCOME','CONFIRMED','c','d','DEPARTMENT','','2026-12-08T00:00:00.000Z','2026-12-08T00:00:00.000Z')"
      )
      .run();
    const fin = await t.api('GET', '/api/finance/range?from=2026-12-08&to=2026-12-08', supE.token);
    expect(fin.body.items).toEqual([]);
  });
});

describe('B6 補測試缺口', () => {
  test('評分與比率：字串、超過 5、負數、超過 100 都是 400，不寫資料', async () => {
    for (const over of [
      { ratingTeamwork: '4' },
      { ratingTeamwork: 5.1 },
      { ratingWorkAttitude: -0.5 },
      { ratingProfessionalism: 'abc' },
      { metrics: { taskCompletionRate: '80', sopCompletionRate: 0, attendanceRate: 0 } },
      { metrics: { taskCompletionRate: 100.5 } },
    ]) {
      const r = await post(U.boss, body(U.empA, over));
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(/[一-鿿]/);
    }
    expect(reviewRows()).toHaveLength(0);
  });

  test('舊 GET /reviews：對象已刪除的考核，老闆看得到、主管與該員工本人看不到', async () => {
    const ghost = await t.makeUser({ role: 'EMPLOYEE', department: 'A' });
    insReview(ghost, U.boss, { updated_at: '2026-12-01T00:00:00.000Z' });
    t.db.db.prepare('DELETE FROM users WHERE id = ?').run(ghost.id);
    const boss = await t.api('GET', '/api/performance/reviews', U.boss.token);
    expect(boss.body.map((x) => x.targetUserId)).toEqual([ghost.id]);
    const sup = await t.api('GET', '/api/performance/reviews', U.supA.token);
    expect(sup.body).toEqual([]);
  });

  test('稽核寫入失敗：只記 log，儲存仍成功（釘住現況）', async () => {
    t.db.db.prepare('ALTER TABLE system_logs RENAME TO system_logs_x').run();
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = await post(U.boss, body(U.empA));
      expect(r.status).toBe(200);
      expect(reviewRows()).toHaveLength(1);
    } finally {
      spy.mockRestore();
      t.db.db.prepare('ALTER TABLE system_logs_x RENAME TO system_logs').run();
    }
  });

  test('unparsedCount：主管只算自己可見範圍、員工只算自己看得到的，老闆全部', async () => {
    const ins = (id, o) =>
      t.db.db
        .prepare(
          `INSERT INTO tasks (id,title,description,urgency,created_at,status,target_department,assigned_to_user_id,assigned_to_department,created_by)
           VALUES (?,?,?,?,?,?,?,?,?,?)`
        )
        .run(
          id,
          id,
          'd',
          'low',
          '2026/12/08 10:00',
          '待接取',
          o.td || null,
          o.au || null,
          o.ad || null,
          U.boss.id
        );
    dept('B', 'B 部');
    ins('badA', { td: 'A', ad: 'A' });
    ins('badB', { td: 'B', ad: 'B' });
    ins('badEmp', { td: 'A', au: U.empA.id });
    const q = 'from=2026-12-01&to=2026-12-31';
    expect((await t.api('GET', `/api/tasks/range?${q}`, U.boss.token)).body.unparsedCount).toBe(3);
    // 主管：目標部門 A 的兩筆（badA、badEmp）
    expect((await t.api('GET', `/api/tasks/range?${q}`, U.supA.token)).body.unparsedCount).toBe(2);
    // 員工 empA：指派給自己（badEmp）＋指派給自己部門（badA）
    expect((await t.api('GET', `/api/tasks/range?${q}`, U.empA.token)).body.unparsedCount).toBe(2);
    expect((await t.api('GET', `/api/tasks/range?${q}`, U.empA2.token)).body.unparsedCount).toBe(1);
  });
});

describe('B7 「最新一列」的排序：解析不出時間的排最後，再以 rowid 決勝', () => {
  test('格式怪的 updated_at 即使 rowid 較大也不會蓋過正常的最新一列', async () => {
    const good = insReview(U.empA, U.boss, {
      updated_at: '2026-12-01T00:00:00.000Z',
      comment: 'good',
    });
    insReview(U.empA, U.boss, { updated_at: '亂碼', comment: 'bad1' });
    insReview(U.empA, U.boss, { updated_at: '', comment: 'bad2' });
    const r = await t.api('GET', '/api/performance/reviews?userId=' + U.empA.id, U.boss.token);
    expect(r.body).toHaveLength(1);
    expect(r.body[0].id).toBe(good);
    // 全部都解析不出來：rowid 較大的在前（確定的次序）
    t.db.db.prepare('DELETE FROM performance_reviews').run();
    insReview(U.empA, U.boss, { updated_at: '亂碼', comment: 'first' });
    const last = insReview(U.empA, U.boss, { updated_at: '亂碼2', comment: 'second' });
    const r2 = await t.api('GET', '/api/performance/reviews?userId=' + U.empA.id, U.boss.token);
    expect(r2.body[0].id).toBe(last);
  });
});

describe('B5 真的 server.js app：四支 range 路徑未登入是 401 不是 404', () => {
  test('/api/work-logs、/api/tasks、/api/finance、/api/performance 的 range 都有掛、順序正確', async () => {
    const { TaskFlowServer } = require('../dist/server');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskflow-mount-'));
    const server = new TaskFlowServer({ port: 0, dataPath: dir, httpsEnabled: false }); // 只建立 app，不 listen
    const httpServer = http.createServer(server.app);
    await new Promise((res) => httpServer.listen(0, '127.0.0.1', res));
    const port = httpServer.address().port;
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    try {
      for (const u of [
        '/api/work-logs/range?from=2026-12-01&to=2026-12-08',
        '/api/tasks/range?from=2026-12-01&to=2026-12-08',
        '/api/finance/range?from=2026-12-01&to=2026-12-08',
        '/api/performance/reviews/range?periodFrom=2026-12&periodTo=2026-12',
      ]) {
        const r = await fetch(`http://127.0.0.1:${port}${u}`);
        expect({ u, status: r.status }).toEqual({ u, status: 401 });
      }
      const gone = await fetch(
        `http://127.0.0.1:${port}/api/reports/range?from=2026-12-01&to=2026-12-08`
      );
      expect(gone.status).toBe(404);
    } finally {
      log.mockRestore();
      await new Promise((res) => httpServer.close(res));
      try {
        server.db.close && server.db.close();
      } catch (e) {
        /* ignore */
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
