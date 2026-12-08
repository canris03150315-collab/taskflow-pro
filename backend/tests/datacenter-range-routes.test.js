/**
 * 數據中心三支區間端點（計畫 3.0、3.2）：GET /api/reports/range、/api/tasks/range、/api/finance/range。
 * 角色與部門矩陣、部門子樹（含循環）、營業日邊界（Z／+08:00／空格三種格式）、
 * truncated／total／unparsedCount、/tasks/range 不被 /:id 接走、公費歸屬與 settled。
 * 只用本機暫存資料庫。
 */
const { createTestApp } = require('./helpers/testApp');
const { taskRoutes } = require('../dist/routes/tasks');
const { reportRoutes } = require('../dist/routes/reports');
const { financeRoutes } = require('../dist/routes/finance');
const scope = require('../dist/utils/datacenter-scope');
const { todayTaipei } = require('../dist/utils/biz-range');

let t;
let U;

beforeAll(async () => {
  t = await createTestApp({
    mount: (app) => {
      app.use('/api/tasks', taskRoutes);
      app.use('/api/reports', reportRoutes);
      app.use('/api/finance', financeRoutes);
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
  for (const tb of ['tasks', 'task_timeline', 'reports', 'finance_records', 'users', 'departments'])
    t.db.db.prepare(`DELETE FROM ${tb}`).run();
  dept('Management', '營運管理部');
  dept('A', 'A 部');
  dept('A1', 'A 部下屬', 'A');
  dept('B', 'B 部');
  dept('D', 'D 部');
  U = {
    boss: await t.makeUser({ role: 'BOSS', department: 'Management' }),
    mgr: await t.makeUser({ role: 'MANAGER', department: 'Management' }),
    supA: await t.makeUser({ role: 'SUPERVISOR', department: 'A' }),
    supD: await t.makeUser({ role: 'SUPERVISOR', department: 'D' }),
    empA: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    empA1: await t.makeUser({ role: 'EMPLOYEE', department: 'A1' }),
    empB: await t.makeUser({ role: 'EMPLOYEE', department: 'B' }),
    empD: await t.makeUser({ role: 'EMPLOYEE', department: 'D' }),
  };
});

const insReport = (id, user, createdAt, content = { revenue: 1 }) =>
  t.db.db
    .prepare('INSERT INTO reports (id,type,user_id,created_at,content) VALUES (?,?,?,?,?)')
    .run(id, 'DAILY', user ? user.id : 'ghost', createdAt, JSON.stringify(content));

function insTask(o) {
  t.db.db
    .prepare(
      `INSERT INTO tasks (id,title,description,urgency,deadline,created_at,status,target_department,
         assigned_to_user_id,assigned_to_department,accepted_by_user_id,progress,created_by,is_archived)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      o.id,
      o.title || o.id,
      'd',
      o.urgency || 'low',
      o.deadline || null,
      o.created_at || '2026-12-08T04:00:00.000Z',
      o.status || '待接取',
      o.target_department || null,
      o.assigned_to_user_id || null,
      o.assigned_to_department || null,
      o.accepted_by_user_id || null,
      o.progress || 0,
      o.created_by || U.boss.id,
      o.is_archived ? 1 : 0
    );
}

function insFin(o) {
  t.db.db
    .prepare(
      `INSERT INTO finance_records (id,date,amount,type,status,category,description,scope,department_id,user_id,owner_id,recorded_by,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      o.id,
      o.date || '2026-12-08',
      o.amount || 100,
      o.type || 'INCOME',
      o.status || 'PENDING',
      'c',
      'd',
      o.scope || 'DEPARTMENT',
      o.department_id || null,
      o.user_id || null,
      o.owner_id || null,
      null,
      o.created_at || '2026-12-08T00:00:00.000Z',
      '2026-12-08T00:00:00.000Z'
    );
}

const ids = (r) => r.body.items.map((x) => x.id).sort();
const get = (path, u, q) => t.api('GET', `/api/${path}/range?${q}`, u && u.token);
const D8 = 'from=2026-12-08&to=2026-12-08';

describe.each(['reports', 'tasks', 'finance'])('%s/range 共通', (path) => {
  test('未登入 401', async () => {
    expect((await get(path, null, D8)).status).toBe(401);
  });
  test('參數錯誤 400 中文訊息：缺少、格式、不存在的日期、起>迄、超過 366 天', async () => {
    for (const q of [
      '',
      'from=2026-12-08',
      'from=2026-02-30&to=2026-03-01',
      'from=12/08&to=12/09',
      'from=2026-12-09&to=2026-12-08',
      'from=2026-01-01&to=2027-01-02',
    ]) {
      const r = await get(path, U.boss, q);
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(/[一-鿿]/);
    }
    expect((await get(path, U.boss, 'from=2026-01-01&to=2027-01-01')).status).toBe(200);
  });
  test('回應形狀 { items, total, truncated }', async () => {
    const r = await get(path, U.boss, D8);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ items: [], total: 0, truncated: false });
  });
});

describe('GET /api/reports/range', () => {
  test('營業日邊界：台灣 00:30 與 23:30 在 Z、+08:00、空格三種格式下都落在 12-08；前後一分鐘不算', async () => {
    const u = U.empA;
    insReport('z-0030', u, '2026-12-07T16:30:00.000Z');
    insReport('z-2330', u, '2026-12-08T15:30:00.000Z');
    insReport('tz-0030', u, '2026-12-08T00:30:00+08:00');
    insReport('tz-2330', u, '2026-12-08T23:30:00+08:00');
    insReport('sp-0030', u, '2026-12-07 16:30:00');
    insReport('sp-2330', u, '2026-12-08 15:30:00');
    insReport('before', u, '2026-12-07T15:59:59.000Z'); // 台灣 12-07 23:59:59
    insReport('after', u, '2026-12-08T16:00:00.000Z'); // 台灣 12-09 00:00:00
    insReport('sp-after', u, '2026-12-08 16:00:00');
    insReport('sp-before', u, '2026-12-07 15:59:59');
    const r = await get('reports', U.boss, D8);
    expect(ids(r)).toEqual(['sp-0030', 'sp-2330', 'tz-0030', 'tz-2330', 'z-0030', 'z-2330']);
    expect(r.body.total).toBe(6);
    for (const it of r.body.items) expect(it.bizDate).toBe('2026-12-08');
    const next = await get('reports', U.boss, 'from=2026-12-09&to=2026-12-09');
    expect(ids(next)).toEqual(['after', 'sp-after']);
    expect(next.body.items.map((x) => x.bizDate)).toEqual(['2026-12-09', '2026-12-09']);
  });

  test('超過 50 筆全部看得到（舊端點只有 50）；依時間新到舊；欄位與姓名部門', async () => {
    for (let i = 0; i < 60; i++) {
      insReport(
        `r${String(i).padStart(2, '0')}`,
        U.empA,
        `2026-12-08T${String(i % 24).padStart(2, '0')}:00:00.000Z`
      );
    }
    const r = await get('reports', U.boss, 'from=2026-12-08&to=2026-12-09');
    expect(r.body.total).toBe(60);
    expect(r.body.items.length).toBe(60);
    expect(r.body.truncated).toBe(false);
    const it = r.body.items[0];
    expect(it).toMatchObject({
      type: 'DAILY',
      userId: U.empA.id,
      userName: U.empA.name,
      departmentId: 'A',
      departmentName: 'A 部',
      userIsActive: true,
      content: { revenue: 1 },
    });
    expect(typeof it.bizDate).toBe('string');
  });

  test('truncated 與 total（上限用 config 注入）', async () => {
    for (let i = 0; i < 5; i++) insReport(`r${i}`, U.empA, `2026-12-08T0${i}:00:00.000Z`);
    scope.config.rangeCap = 2;
    try {
      const r = await get('reports', U.boss, D8);
      expect(r.body.items).toHaveLength(2);
      expect(r.body.total).toBe(5);
      expect(r.body.truncated).toBe(true);
      expect(r.body.items.map((x) => x.id)).toEqual(['r4', 'r3']); // 最新的在前
    } finally {
      scope.config.rangeCap = 2000;
    }
  });

  test('角色與部門矩陣', async () => {
    insReport('a', U.empA, '2026-12-08T01:00:00.000Z');
    insReport('a1', U.empA1, '2026-12-08T01:00:00.000Z');
    insReport('sA', U.supA, '2026-12-08T01:00:00.000Z');
    insReport('b', U.empB, '2026-12-08T01:00:00.000Z');
    insReport('d', U.empD, '2026-12-08T01:00:00.000Z');
    expect(ids(await get('reports', U.boss, D8))).toEqual(['a', 'a1', 'b', 'd', 'sA']);
    expect(ids(await get('reports', U.mgr, `${D8}&department=ALL`))).toEqual([
      'a',
      'a1',
      'b',
      'd',
      'sA',
    ]);
    // 選上層部門含子部門
    expect(ids(await get('reports', U.boss, `${D8}&department=A`))).toEqual(['a', 'a1', 'sA']);
    expect(ids(await get('reports', U.mgr, `${D8}&department=A1`))).toEqual(['a1']);
    expect(ids(await get('reports', U.boss, `${D8}&department=NOPE`))).toEqual([]);
    // 主管：只有自己部門（精確，不含子部門 A1），department 參數被忽略
    for (const q of [D8, `${D8}&department=B`, `${D8}&department=ALL`, `${D8}&department=A1`]) {
      expect(ids(await get('reports', U.supA, q))).toEqual(['a', 'sA']);
    }
    // 員工：只有自己，員工身分也拿得到自己的姓名與部門
    const e = await get('reports', U.empA, `${D8}&department=B`);
    expect(ids(e)).toEqual(['a']);
    expect(e.body.items[0]).toMatchObject({ userName: U.empA.name, departmentName: 'A 部' });
  });

  test('全公司不加人員條件：已刪除使用者的報表也在，userName 是 null；選部門則不含', async () => {
    insReport('ghost', null, '2026-12-08T01:00:00.000Z');
    insReport('a', U.empA, '2026-12-08T01:00:00.000Z');
    const all = await get('reports', U.boss, D8);
    expect(ids(all)).toEqual(['a', 'ghost']);
    expect(all.body.items.find((x) => x.id === 'ghost')).toMatchObject({
      userName: null,
      departmentId: null,
      userIsActive: false,
    });
    expect(ids(await get('reports', U.boss, `${D8}&department=A`))).toEqual(['a']);
  });

  test('已停用的使用者 userIsActive 為 false', async () => {
    insReport('a', U.empA, '2026-12-08T01:00:00.000Z');
    await t.deactivate(U.empA.id);
    const r = await get('reports', U.boss, D8);
    expect(r.body.items[0].userIsActive).toBe(false);
  });

  test('content 壞掉給 {}；null 給 {}', async () => {
    insReport('bad', U.empA, '2026-12-08T01:00:00.000Z', null);
    t.db.db.prepare("UPDATE reports SET content = '{壞' WHERE id = 'bad'").run();
    insReport('nul', U.empA, '2026-12-08T02:00:00.000Z', null);
    t.db.db.prepare('UPDATE reports SET content = NULL WHERE id = ?').run('nul');
    const r = await get('reports', U.boss, D8);
    expect(r.body.items.map((x) => x.content)).toEqual([{}, {}]);
  });

  test('unparsedCount：julianday 認不得的時間不列入、另外計數（同樣的可見範圍下）', async () => {
    insReport('ok', U.empA, '2026-12-08T01:00:00.000Z');
    insReport('bad1', U.empA, '2026-12-08T10:00:00+0800');
    insReport('bad2', U.empB, '2026/12/08 10:00');
    insReport('bad3', U.empA, '');
    const boss = await get('reports', U.boss, D8);
    expect(ids(boss)).toEqual(['ok']);
    expect(boss.body.total).toBe(1);
    expect(boss.body.unparsedCount).toBe(3);
    const sup = await get('reports', U.supA, D8);
    expect(sup.body.unparsedCount).toBe(2); // 只算 A 部的人
    const emp = await get('reports', U.empB, D8);
    expect(emp.body.unparsedCount).toBe(1);
    expect((await get('reports', U.boss, `${D8}&department=B`)).body.unparsedCount).toBe(1);
  });

  test('部門子樹有循環不當機', async () => {
    dept('X', 'X', 'Y');
    dept('Y', 'Y', 'X');
    const u = await t.makeUser({ role: 'EMPLOYEE', department: 'Y' });
    insReport('loop', u, '2026-12-08T01:00:00.000Z');
    const r = await get('reports', U.boss, `${D8}&department=X`);
    expect(r.status).toBe(200);
    expect(ids(r)).toEqual(['loop']);
  });

  test('唯讀：查詢不改資料', async () => {
    insReport('a', U.empA, '2026-12-08T01:00:00.000Z');
    const before = t.dbAll('SELECT * FROM reports');
    await get('reports', U.boss, D8);
    expect(t.dbAll('SELECT * FROM reports')).toEqual(before);
  });
});

describe('GET /api/tasks/range', () => {
  test('回 200 且形狀正確，沒被 /:id 接走（不是 404 任務不存在）', async () => {
    insTask({ id: 't1' });
    const r = await get('tasks', U.boss, D8);
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(['items', 'total', 'truncated', 'unparsedCount']);
    expect(ids(r)).toEqual(['t1']);
    // 舊的單筆端點照舊
    const one = await t.api('GET', '/api/tasks/t1', U.boss.token);
    expect(one.status).toBe(200);
    const none = await t.api('GET', '/api/tasks/nope', U.boss.token);
    expect(none.status).toBe(404);
  });

  test('營業日邊界：Z、+08:00、空格三種格式', async () => {
    insTask({ id: 'z0030', created_at: '2026-12-07T16:30:00.000Z' });
    insTask({ id: 'z2330', created_at: '2026-12-08T15:30:00.000Z' });
    insTask({ id: 'tz0030', created_at: '2026-12-08T00:30:00+08:00' });
    insTask({ id: 'tz2330', created_at: '2026-12-08T23:30:00+08:00' });
    insTask({ id: 'sp0030', created_at: '2026-12-07 16:30:00' });
    insTask({ id: 'sp2330', created_at: '2026-12-08 15:30:00' });
    insTask({ id: 'beforeSp', created_at: '2026-12-07 15:59:59' });
    insTask({ id: 'afterSp', created_at: '2026-12-08 16:00:00' });
    insTask({ id: 'afterZ', created_at: '2026-12-08T16:00:00.000Z' });
    const r = await get('tasks', U.boss, D8);
    expect(ids(r)).toEqual(['sp0030', 'sp2330', 'tz0030', 'tz2330', 'z0030', 'z2330']);
    for (const it of r.body.items) expect(it.bizDate).toBe('2026-12-08');
  });

  test('超過 50 筆全部看得到；不載入 timeline；欄位名對齊前端駝峰', async () => {
    for (let i = 0; i < 60; i++)
      insTask({ id: `t${i}`, created_at: `2026-12-08T0${i % 9}:00:00.000Z` });
    t.db.db
      .prepare('INSERT INTO task_timeline (id,task_id,user_id,content,progress) VALUES (?,?,?,?,?)')
      .run('tl', 't1', U.boss.id, 'x', 0);
    const r = await get('tasks', U.boss, D8);
    expect(r.body.total).toBe(60);
    expect(r.body.items).toHaveLength(60);
    const it = r.body.items[0];
    expect(it.timeline).toBeUndefined();
    for (const k of [
      'id',
      'title',
      'description',
      'urgency',
      'deadline',
      'createdAt',
      'status',
      'targetDepartment',
      'assignedToUserId',
      'assignedToDepartment',
      'acceptedByUserId',
      'completionNotes',
      'progress',
      'createdBy',
      'isArchived',
      'bizDate',
      'deadlineBizDate',
      'isOverdue',
      'ownerName',
      'departmentId',
      'departmentName',
    ]) {
      expect(it).toHaveProperty(k);
    }
  });

  test('truncated 與 total', async () => {
    for (let i = 0; i < 4; i++) insTask({ id: `t${i}`, created_at: `2026-12-08T0${i}:00:00.000Z` });
    scope.config.rangeCap = 3;
    try {
      const r = await get('tasks', U.boss, D8);
      expect(r.body.items).toHaveLength(3);
      expect(r.body.total).toBe(4);
      expect(r.body.truncated).toBe(true);
    } finally {
      scope.config.rangeCap = 2000;
    }
  });

  test('BOSS／MANAGER 全公司：包含已封存、完全沒指派的任務、已刪除使用者的任務；只指派給部門的任務', async () => {
    insTask({ id: 'archived', is_archived: true, target_department: 'A' });
    insTask({ id: 'nobody' });
    insTask({ id: 'ghostOwner', assigned_to_user_id: 'ghost-user' });
    insTask({ id: 'deptOnly', assigned_to_department: 'D' });
    for (const u of [U.boss, U.mgr]) {
      const r = await get('tasks', u, `${D8}&department=ALL`);
      expect(ids(r)).toEqual(['archived', 'deptOnly', 'ghostOwner', 'nobody']);
    }
    expect(
      (await get('tasks', U.boss, D8)).body.items.find((x) => x.id === 'archived').isArchived
    ).toBe(true);
    // 只指派給部門的任務：選該部門時也出現
    expect(ids(await get('tasks', U.boss, `${D8}&department=D`))).toEqual(['deptOnly']);
  });

  test('BOSS 選部門：負責人、接手人、目標部門、指派部門任一屬於子樹；含子部門', async () => {
    insTask({ id: 'byAssignee', assigned_to_user_id: U.empA.id });
    insTask({ id: 'byAcceptor', accepted_by_user_id: U.empA1.id });
    insTask({ id: 'byTarget', target_department: 'A' });
    insTask({ id: 'byAssignedDept', assigned_to_department: 'A1' });
    insTask({ id: 'other', assigned_to_user_id: U.empB.id, target_department: 'B' });
    insTask({ id: 'unassigned' });
    expect(ids(await get('tasks', U.boss, `${D8}&department=A`))).toEqual([
      'byAcceptor',
      'byAssignedDept',
      'byAssignee',
      'byTarget',
    ]);
    expect(ids(await get('tasks', U.mgr, `${D8}&department=A1`))).toEqual([
      'byAcceptor',
      'byAssignedDept',
    ]);
    expect(ids(await get('tasks', U.boss, `${D8}&department=B`))).toEqual(['other']);
  });

  test('SUPERVISOR／EMPLOYEE 的可見範圍與舊任務列表一致，再加日期（department 被忽略）', async () => {
    insTask({ id: 'tA', target_department: 'A', assigned_to_user_id: U.empB.id }); // 目標部門 A（主管看得到）
    insTask({ id: 'tB', target_department: 'B', assigned_to_user_id: U.empB.id });
    insTask({
      id: 'mine',
      target_department: 'B',
      assigned_to_user_id: U.empB.id,
      created_by: U.supA.id,
    });
    insTask({ id: 'public' }); // 全 NULL
    insTask({ id: 'deptAssigned', assigned_to_department: 'A' });
    insTask({ id: 'toEmpA', assigned_to_user_id: U.empA.id, target_department: 'B' });
    insTask({ id: 'old', target_department: 'A', created_at: '2026-12-01T00:00:00.000Z' });
    const oldApi = async (u) =>
      (await t.api('GET', '/api/tasks', u.token)).body.tasks
        .map((x) => x.id)
        .filter((i) => i !== 'old');
    for (const u of [U.supA, U.empA, U.empB]) {
      const r = await get('tasks', u, `${D8}&department=D`);
      expect(ids(r)).toEqual((await oldApi(u)).sort());
    }
    expect(ids(await get('tasks', U.supA, D8))).toEqual(['mine', 'public', 'tA']);
    expect(ids(await get('tasks', U.empA, D8))).toEqual(['deptAssigned', 'public', 'toEmpA']);
  });

  test('已完成／已取消不算逾期；逾期用營業日（deadline 有時區就換算）', async () => {
    const today = todayTaipei();
    const yest = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    insTask({ id: 'late', deadline: `${yest}T10:00`, status: '進行中' });
    insTask({ id: 'lateZ', deadline: `${yest}T20:00:00.000Z`, status: '待接取' }); // 台灣是 today
    insTask({ id: 'done', deadline: `${yest}T10:00`, status: '已完成' });
    insTask({ id: 'cancelled', deadline: `${yest}T10:00`, status: '已取消' });
    insTask({ id: 'doneEn', deadline: `${yest}T10:00`, status: 'Completed' });
    insTask({ id: 'future', deadline: `${today}T23:59`, status: '進行中' });
    insTask({ id: 'none', status: '進行中' });
    insTask({ id: 'dateOnlyLate', deadline: yest, status: '進行中' });
    // 任務建立時間預設在 2026-12-08（營業日），用該日查；逾期以「真實今天」為準
    const r = await get('tasks', U.boss, D8);
    const src = Object.fromEntries(r.body.items.map((x) => [x.id, x]));
    expect(src.late.isOverdue).toBe(true);
    expect(src.late.deadlineBizDate).toBe(yest);
    expect(src.lateZ.deadlineBizDate).toBe(today);
    expect(src.lateZ.isOverdue).toBe(false);
    expect(src.done.isOverdue).toBe(false);
    expect(src.cancelled.isOverdue).toBe(false);
    expect(src.doneEn.isOverdue).toBe(false);
    expect(src.future.isOverdue).toBe(false);
    expect(src.none.isOverdue).toBe(false);
    expect(src.none.deadlineBizDate).toBeNull();
    expect(src.dateOnlyLate.isOverdue).toBe(true);
  });

  test('ownerName 與部門：負責人優先、其次接手人、再沒有就用目標部門、再用指派部門', async () => {
    insTask({
      id: 'a',
      assigned_to_user_id: U.empA.id,
      accepted_by_user_id: U.empB.id,
      target_department: 'D',
    });
    insTask({ id: 'b', accepted_by_user_id: U.empB.id, target_department: 'D' });
    insTask({ id: 'c', target_department: 'D', assigned_to_department: 'B' });
    insTask({ id: 'd', assigned_to_department: 'B' });
    insTask({ id: 'e' });
    insTask({ id: 'f', assigned_to_user_id: 'ghost-user', target_department: 'D' });
    const r = await get('tasks', U.boss, D8);
    const by = Object.fromEntries(r.body.items.map((x) => [x.id, x]));
    expect(by.a).toMatchObject({
      ownerName: U.empA.name,
      departmentId: 'A',
      departmentName: 'A 部',
    });
    expect(by.b).toMatchObject({ ownerName: U.empB.name, departmentId: 'B' });
    expect(by.c).toMatchObject({ ownerName: null, departmentId: 'D', departmentName: 'D 部' });
    expect(by.d).toMatchObject({ ownerName: null, departmentId: 'B' });
    expect(by.e).toMatchObject({ ownerName: null, departmentId: null, departmentName: null });
    expect(by.f).toMatchObject({ ownerName: null, departmentId: 'D' });
  });

  test('unparsedCount 與子樹循環不當機', async () => {
    insTask({ id: 'ok' });
    insTask({ id: 'bad', created_at: '2026/12/08 10:00' });
    const r = await get('tasks', U.boss, D8);
    expect(ids(r)).toEqual(['ok']);
    expect(r.body.unparsedCount).toBe(1);
    dept('X', 'X', 'Y');
    dept('Y', 'Y', 'X');
    insTask({ id: 'loop', target_department: 'Y' });
    const l = await get('tasks', U.boss, `${D8}&department=X`);
    expect(l.status).toBe(200);
    expect(ids(l)).toEqual(['loop']);
  });
});

describe('GET /api/finance/range', () => {
  test('日期用營業日字串比較，含頭尾', async () => {
    for (const d of ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'])
      insFin({ id: `f-${d}`, date: d, department_id: 'A' });
    const r = await get('finance', U.boss, 'from=2026-12-08&to=2026-12-09');
    expect(ids(r)).toEqual(['f-2026-12-08', 'f-2026-12-09']);
  });

  test('CONFIRMED 與 COMPLETED 都是 settled；PENDING 與未知值不是；金額是數字', async () => {
    insFin({ id: 'c', status: 'CONFIRMED', department_id: 'A', amount: 500 });
    insFin({ id: 'k', status: 'COMPLETED', department_id: 'A' });
    insFin({ id: 'p', status: 'PENDING', department_id: 'A' });
    insFin({ id: 'x', status: 'WEIRD', department_id: 'A' });
    const r = await get('finance', U.boss, D8);
    const by = Object.fromEntries(r.body.items.map((x) => [x.id, x]));
    expect(by.c.settled).toBe(true);
    expect(by.k.settled).toBe(true);
    expect(by.p.settled).toBe(false);
    expect(by.x.settled).toBe(false);
    expect(by.c.amount).toBe(500);
  });

  test('全公司含部門公費（不加任何條件）；選部門含子部門', async () => {
    insFin({ id: 'deptA', scope: 'DEPARTMENT', department_id: 'A', user_id: U.supA.id });
    insFin({ id: 'deptA1', scope: 'DEPARTMENT', department_id: 'A1', user_id: U.supA.id });
    insFin({ id: 'deptB', scope: 'DEPARTMENT', department_id: 'B', user_id: U.boss.id });
    insFin({ id: 'noDept', scope: 'DEPARTMENT', department_id: null, user_id: U.boss.id });
    expect(ids(await get('finance', U.boss, D8))).toEqual(['deptA', 'deptA1', 'deptB', 'noDept']);
    expect(ids(await get('finance', U.mgr, `${D8}&department=ALL`))).toEqual([
      'deptA',
      'deptA1',
      'deptB',
      'noDept',
    ]);
    expect(ids(await get('finance', U.boss, `${D8}&department=A`))).toEqual(['deptA', 'deptA1']);
    expect(ids(await get('finance', U.boss, `${D8}&department=A1`))).toEqual(['deptA1']);
  });

  test('老闆替別部門員工記的個人公費歸到擁有者的部門，不是記帳的人（老闆）的部門', async () => {
    // 現行寫入：user_id＝記帳的人（老闆）、owner_id＝擁有者（D 部員工）、department_id＝擁有者部門
    insFin({
      id: 'forEmpD',
      scope: 'PERSONAL',
      department_id: 'D',
      user_id: U.boss.id,
      owner_id: U.empD.id,
    });
    // 舊資料沒有 department_id，只靠 owner_id 歸屬
    insFin({
      id: 'noDeptRow',
      scope: 'PERSONAL',
      department_id: null,
      user_id: U.boss.id,
      owner_id: U.empD.id,
    });
    // 老闆自己的個人款
    insFin({
      id: 'bossOwn',
      scope: 'PERSONAL',
      department_id: 'Management',
      user_id: U.boss.id,
      owner_id: U.boss.id,
    });
    // D 部主管（沿用舊 /finance：department_id＝自己部門）
    const sup = await get('finance', U.supD, D8);
    expect(ids(sup)).toEqual(['forEmpD']);
    // 老闆選 D：兩筆都在；選自己的部門（Management）：看不到擁有者是 D 的那筆
    expect(ids(await get('finance', U.boss, `${D8}&department=D`))).toEqual([
      'forEmpD',
      'noDeptRow',
    ]);
    expect(ids(await get('finance', U.boss, `${D8}&department=Management`))).toEqual(['bossOwn']);
    // 回應帶擁有者姓名（不是記帳的人）、記帳的人另帶、部門名
    const row = (await get('finance', U.boss, D8)).body.items.find((x) => x.id === 'forEmpD');
    expect(row).toMatchObject({
      userName: U.empD.name,
      recordedByName: U.boss.name,
      departmentName: 'D 部',
      scope: 'PERSONAL',
      ownerId: U.empD.id,
    });
  });

  test('擁有者沒有 owner_id 時退回 user_id；部門公費的 userName 是 null', async () => {
    insFin({
      id: 'legacy',
      scope: 'PERSONAL',
      department_id: 'A',
      user_id: U.empA.id,
      owner_id: null,
    });
    insFin({ id: 'dept', scope: 'DEPARTMENT', department_id: 'A', user_id: U.supA.id });
    const r = await get('finance', U.boss, `${D8}&department=A`);
    const by = Object.fromEntries(r.body.items.map((x) => [x.id, x]));
    expect(by.legacy.userName).toBe(U.empA.name);
    expect(by.dept.userName).toBeNull();
    expect(by.dept.recordedByName).toBe(U.supA.name);
  });

  test('SUPERVISOR：department_id 等於自己部門（不含子部門），department 參數被忽略', async () => {
    insFin({ id: 'a', department_id: 'A' });
    insFin({ id: 'a1', department_id: 'A1' });
    insFin({ id: 'b', department_id: 'B' });
    insFin({
      id: 'pA',
      scope: 'PERSONAL',
      department_id: 'A',
      owner_id: U.empA.id,
      user_id: U.empA.id,
    });
    for (const q of [D8, `${D8}&department=B`, `${D8}&department=ALL`]) {
      expect(ids(await get('finance', U.supA, q))).toEqual(['a', 'pA']);
    }
  });

  test('EMPLOYEE：自己部門的部門公費＋自己的個人記錄；員工身分也拿得到姓名', async () => {
    insFin({ id: 'a', department_id: 'A', scope: 'DEPARTMENT', user_id: U.supA.id });
    insFin({ id: 'b', department_id: 'B', scope: 'DEPARTMENT', user_id: U.boss.id });
    insFin({
      id: 'mine',
      scope: 'PERSONAL',
      department_id: 'A',
      owner_id: U.empA.id,
      user_id: U.boss.id,
    });
    insFin({
      id: 'other',
      scope: 'PERSONAL',
      department_id: 'A',
      owner_id: U.supA.id,
      user_id: U.supA.id,
    });
    const r = await get('finance', U.empA, `${D8}&department=B`);
    expect(ids(r)).toEqual(['a', 'mine']);
    const mine = r.body.items.find((x) => x.id === 'mine');
    expect(mine).toMatchObject({
      userName: U.empA.name,
      recordedByName: U.boss.name,
      departmentName: 'A 部',
    });
  });

  test('truncated 與 total；部門子樹循環不當機', async () => {
    for (let i = 0; i < 4; i++)
      insFin({ id: `f${i}`, department_id: 'A', created_at: `2026-12-08T0${i}:00:00.000Z` });
    scope.config.rangeCap = 3;
    try {
      const r = await get('finance', U.boss, D8);
      expect(r.body.items).toHaveLength(3);
      expect(r.body.total).toBe(4);
      expect(r.body.truncated).toBe(true);
    } finally {
      scope.config.rangeCap = 2000;
    }
    dept('X', 'X', 'Y');
    dept('Y', 'Y', 'X');
    insFin({ id: 'loop', department_id: 'Y' });
    const l = await get('finance', U.boss, `${D8}&department=X`);
    expect(l.status).toBe(200);
    expect(ids(l)).toEqual(['loop']);
  });
});
