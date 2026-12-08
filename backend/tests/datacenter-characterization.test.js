/**
 * 特性測試（計畫第 5 節、第 6 節步驟 1）：把舊端點 GET /api/work-logs、GET /api/tasks、GET /api/finance
 * 現在的回應釘住。之後抽共用函式（任務可見範圍）時，這些斷言必須維持全綠。
 * 只用本機暫存資料庫。
 */
const { createTestApp } = require('./helpers/testApp');
const { taskRoutes } = require('../dist/routes/tasks');
const workLogsRoutes = require('../dist/routes/work-logs'); // 與 server.js 相同：整個模組就是 router
const { financeRoutes } = require('../dist/routes/finance');

let t;
let U;

beforeAll(async () => {
  t = await createTestApp({
    mount: (app) => {
      app.use('/api/tasks', taskRoutes);
      app.use('/api/work-logs', workLogsRoutes);
      app.use('/api/finance', financeRoutes);
    },
  });
});
beforeAll(() => {
  // images 欄位只存在於正式站的 knex migration；測試環境補上
  try {
    t.db.db.prepare('ALTER TABLE work_logs ADD COLUMN images TEXT').run();
  } catch (e) {
    /* 已存在 */
  }
});
afterAll(async () => {
  await t.close();
});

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
      o.created_at,
      o.status || '待接取',
      o.target_department || null,
      o.assigned_to_user_id || null,
      o.assigned_to_department || null,
      o.accepted_by_user_id || null,
      o.progress || 0,
      o.created_by,
      o.is_archived ? 1 : 0
    );
}
function insLog(id, user, date, deptId, created) {
  t.db.db
    .prepare(
      'INSERT INTO work_logs (id,user_id,department_id,date,today_tasks,tomorrow_tasks,notes,created_at,updated_at,images) VALUES (?,?,?,?,?,?,?,?,?,?)'
    )
    .run(id, user.id, deptId, date, '今天', '明天', null, created, created, null);
}
function insFin(o) {
  t.db.db
    .prepare(
      `INSERT INTO finance_records (id,date,amount,type,status,category,description,scope,department_id,user_id,owner_id,recorded_by,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      o.id,
      o.date,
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
      o.created_at || `${o.date}T00:00:00.000Z`,
      `${o.date}T00:00:00.000Z`
    );
}

beforeEach(async () => {
  for (const tb of ['tasks', 'task_timeline', 'work_logs', 'finance_records', 'users'])
    t.db.db.prepare(`DELETE FROM ${tb}`).run();
  U = {
    boss: await t.makeUser({ role: 'BOSS', department: 'Management' }),
    mgr: await t.makeUser({ role: 'MANAGER', department: 'Management' }),
    supA: await t.makeUser({ role: 'SUPERVISOR', department: 'A' }),
    empA: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    empB: await t.makeUser({ role: 'EMPLOYEE', department: 'B' }),
  };
});

const ids = (list) => list.map((x) => x.id);

describe('GET /api/tasks 特性', () => {
  beforeEach(() => {
    const c = U.boss.id;
    insTask({
      id: 't1',
      created_at: '2026-12-01T00:00:00.000Z',
      target_department: 'A',
      created_by: c,
    });
    insTask({
      id: 't2',
      created_at: '2026-12-02T00:00:00.000Z',
      target_department: 'B',
      created_by: c,
    });
    insTask({ id: 't3', created_at: '2026-12-03T00:00:00.000Z', created_by: c }); // 公開（全 NULL）
    insTask({
      id: 't4',
      created_at: '2026-12-04T00:00:00.000Z',
      target_department: 'B',
      assigned_to_user_id: U.empA.id,
      created_by: c,
    });
    insTask({
      id: 't5',
      created_at: '2026-12-05T00:00:00.000Z',
      assigned_to_department: 'A',
      created_by: c,
    });
    insTask({
      id: 't6',
      created_at: '2026-12-06T00:00:00.000Z',
      target_department: 'B',
      created_by: U.supA.id,
    }); // 主管自己建
    insTask({
      id: 't7',
      created_at: '2026-12-07T00:00:00.000Z',
      target_department: 'A',
      created_by: c,
      is_archived: true,
    });
    insTask({
      id: 't8',
      created_at: '2026-12-08 01:00:00',
      assigned_to_department: 'B',
      created_by: c,
    });
    t.db.db
      .prepare('INSERT INTO task_timeline (id,task_id,user_id,content,progress) VALUES (?,?,?,?,?)')
      .run('tl1', 't1', c, '建立', 0);
  });

  test('BOSS 與 MANAGER：看全部未封存，依 created_at 由新到舊', async () => {
    for (const u of [U.boss, U.mgr]) {
      const r = await t.api('GET', '/api/tasks', u.token);
      expect(r.status).toBe(200);
      expect(ids(r.body.tasks)).toEqual(['t8', 't6', 't5', 't4', 't3', 't2', 't1']);
    }
  });

  test('SUPERVISOR：本部門目標、自己建立、全空的公開任務', async () => {
    const r = await t.api('GET', '/api/tasks', U.supA.token);
    expect(ids(r.body.tasks)).toEqual(['t6', 't3', 't1']);
  });

  test('EMPLOYEE：指派給自己、指派給自己部門、沒指派人也沒指派部門的任務（只設目標部門也算）', async () => {
    const a = await t.api('GET', '/api/tasks', U.empA.token);
    expect(ids(a.body.tasks)).toEqual(['t6', 't5', 't4', 't3', 't2', 't1']);
    const b = await t.api('GET', '/api/tasks', U.empB.token);
    expect(ids(b.body.tasks)).toEqual(['t8', 't6', 't3', 't2', 't1']);
  });

  test('回應形狀：tasks＋pagination、每筆帶 timeline／部門名等欄位', async () => {
    const r = await t.api('GET', '/api/tasks', U.boss.token);
    expect(Object.keys(r.body).sort()).toEqual(['pagination', 'tasks']);
    expect(r.body.pagination).toEqual({ page: 1, limit: 50, total: 7, pages: 1 });
    const t1 = r.body.tasks.find((x) => x.id === 't1');
    expect(Object.keys(t1).sort()).toEqual(
      [
        'accepted_by_user_id',
        'assigned_to_department',
        'assigned_to_user_id',
        'assigned_user_name',
        'completion_notes',
        'created_at',
        'created_by',
        'created_by_name',
        'deadline',
        'department_name',
        'description',
        'id',
        'is_archived',
        'last_synced_at',
        'offline_pending',
        'progress',
        'status',
        'target_department',
        'timeline',
        'title',
        'urgency',
        'version',
      ].sort()
    );
    expect(t1.timeline).toHaveLength(1);
    expect(t1.timeline[0].images).toEqual([]);
    expect(t1.created_by_name).toBe(U.boss.name);
  });

  test('is_archived=true 只回封存的；limit 與 page 照舊', async () => {
    const r = await t.api('GET', '/api/tasks?is_archived=true', U.boss.token);
    expect(ids(r.body.tasks)).toEqual(['t7']);
    const p = await t.api('GET', '/api/tasks?limit=2&page=2', U.boss.token);
    expect(ids(p.body.tasks)).toEqual(['t5', 't4']);
    expect(p.body.pagination).toEqual({ page: 2, limit: 2, total: 7, pages: 4 });
  });

  test('未登入 401', async () => {
    const r = await t.api('GET', '/api/tasks', null);
    expect(r.status).toBe(401);
  });
});

describe('GET /api/finance 特性', () => {
  beforeEach(() => {
    insFin({
      id: 'f1',
      date: '2026-12-01',
      department_id: 'A',
      scope: 'DEPARTMENT',
      user_id: U.supA.id,
    });
    insFin({
      id: 'f2',
      date: '2026-12-02',
      department_id: 'B',
      scope: 'DEPARTMENT',
      user_id: U.boss.id,
    });
    insFin({
      id: 'f3',
      date: '2026-12-03',
      department_id: 'A',
      scope: 'PERSONAL',
      owner_id: U.empA.id,
      user_id: U.boss.id,
    });
    insFin({
      id: 'f4',
      date: '2026-12-04',
      department_id: 'B',
      scope: 'PERSONAL',
      owner_id: U.empB.id,
      user_id: U.empB.id,
      status: 'CONFIRMED',
    });
    insFin({
      id: 'f5',
      date: '2026-12-04',
      department_id: 'A',
      scope: 'PERSONAL',
      owner_id: U.supA.id,
      user_id: U.supA.id,
      created_at: '2026-12-04T05:00:00.000Z',
    });
  });

  test('BOSS／MANAGER 全部，依 date、created_at 由新到舊', async () => {
    for (const u of [U.boss, U.mgr]) {
      const r = await t.api('GET', '/api/finance', u.token);
      expect(r.status).toBe(200);
      expect(ids(r.body.records)).toEqual(['f5', 'f4', 'f3', 'f2', 'f1']);
    }
  });

  test('SUPERVISOR：department_id 等於自己部門（部門公費與個人記錄都算）', async () => {
    const r = await t.api('GET', '/api/finance', U.supA.token);
    expect(ids(r.body.records)).toEqual(['f5', 'f3', 'f1']);
  });

  test('EMPLOYEE：本部門的部門公費＋自己的個人記錄', async () => {
    const a = await t.api('GET', '/api/finance', U.empA.token);
    expect(ids(a.body.records)).toEqual(['f3', 'f1']);
    const b = await t.api('GET', '/api/finance', U.empB.token);
    expect(ids(b.body.records)).toEqual(['f4', 'f2']);
  });

  test('欄位映射不變', async () => {
    const r = await t.api('GET', '/api/finance', U.boss.token);
    const f4 = r.body.records.find((x) => x.id === 'f4');
    expect(Object.keys(f4).sort()).toEqual(
      [
        'amount',
        'attachment',
        'category',
        'confirmedAt',
        'confirmedBy',
        'createdAt',
        'date',
        'departmentId',
        'description',
        'id',
        'ownerId',
        'recordedBy',
        'scope',
        'status',
        'type',
        'updatedAt',
        'userId',
      ].sort()
    );
    expect(f4).toMatchObject({
      status: 'CONFIRMED',
      scope: 'PERSONAL',
      ownerId: U.empB.id,
      departmentId: 'B',
    });
  });
});

// 數據中心加 /range 之後，既有 GET /api/work-logs 的行為不得改變
describe('GET /api/work-logs 特性', () => {
  const list = async (u, q = '') => (await t.api('GET', `/api/work-logs${q}`, u.token)).body.logs;

  test('BOSS／MANAGER 看全部（可用 departmentId 篩，不含子部門）；SUPERVISOR 只有自己部門；EMPLOYEE 只有自己；日期由新到舊', async () => {
    insLog('a', U.empA, '2026-12-01', 'A', '2026-12-01T01:00:00.000Z');
    insLog('sA', U.supA, '2026-12-03', 'A', '2026-12-03T01:00:00.000Z');
    insLog('b', U.empB, '2026-12-02', 'B', '2026-12-02T01:00:00.000Z');
    expect(ids(await list(U.boss))).toEqual(['sA', 'b', 'a']);
    expect(ids(await list(U.mgr, '?departmentId=B'))).toEqual(['b']);
    expect(ids(await list(U.supA, '?departmentId=B'))).toEqual(['sA', 'a']);
    expect(ids(await list(U.empA))).toEqual(['a']);
    expect(ids(await list(U.boss, '?startDate=2026-12-02&endDate=2026-12-03'))).toEqual([
      'sA',
      'b',
    ]);
  });

  test('回應形狀：logs＋pagination（沒帶 pageSize 時為 null）；每筆帶 images 與駝峰欄位', async () => {
    insLog('a', U.empA, '2026-12-01', 'A', '2026-12-01T01:00:00.000Z');
    const r = await t.api('GET', '/api/work-logs', U.boss.token);
    expect(Object.keys(r.body).sort()).toEqual(['logs', 'pagination']);
    expect(r.body.pagination).toBeNull();
    expect(Object.keys(r.body.logs[0]).sort()).toEqual(
      [
        'createdAt',
        'date',
        'departmentId',
        'departmentName',
        'id',
        'images',
        'notes',
        'todayTasks',
        'tomorrowTasks',
        'updatedAt',
        'userId',
        'userName',
      ].sort()
    );
    expect(r.body.logs[0].images).toEqual({ today: [], tomorrow: [], notes: [] });
  });
});
