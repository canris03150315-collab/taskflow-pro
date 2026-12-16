/**
 * 遲到設定表：migration（idempotent）、attendance-store 的規則讀寫、
 * GET /shift-rules、PUT /shift-rules/:departmentId 的權限與驗證、稽核。
 * 只用本機暫存資料庫。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const knexLib = require('knex');
const Database = require('better-sqlite3');
const { createTestApp } = require('./helpers/testApp');
const { attendanceRoutes } = require('../dist/routes/attendance');
const store = require('../dist/utils/attendance-store');
const schema = require('../dist/utils/attendance-schema');
const migration = require('../migrations/20261208000000_create_attendance_shift_rules');

const tableInfo = (raw) =>
  raw
    .prepare("PRAGMA table_info('attendance_shift_rules')")
    .all()
    .map((c) => ({ name: c.name, type: c.type, notnull: c.notnull, dflt: c.dflt_value, pk: c.pk }));

describe('migration 20261208000000_create_attendance_shift_rules', () => {
  let dir;
  let knex;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskflow-mig-'));
    knex = knexLib({
      client: 'better-sqlite3',
      connection: { filename: path.join(dir, 'm.db') },
      useNullAsDefault: true,
    });
  });
  afterEach(async () => {
    await knex.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('up 建表；連跑兩次不報錯（idempotent）；已有資料不被動到', async () => {
    await migration.up(knex);
    expect(await knex.schema.hasTable('attendance_shift_rules')).toBe(true);
    await knex('attendance_shift_rules').insert({
      department_id: 'A',
      start_time: '09:00',
      grace_minutes: 5,
    });
    await expect(migration.up(knex)).resolves.not.toThrow();
    const rows = await knex('attendance_shift_rules').select();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ department_id: 'A', start_time: '09:00', grace_minutes: 5 });
  });

  test('欄位定義：department_id 主鍵、start_time 必填、grace_minutes 預設 0', async () => {
    await migration.up(knex);
    const cols = await knex.raw("PRAGMA table_info('attendance_shift_rules')");
    const by = Object.fromEntries(cols.map((c) => [c.name, c]));
    expect(Object.keys(by).sort()).toEqual([
      'department_id',
      'grace_minutes',
      'start_time',
      'updated_at',
      'updated_by',
    ]);
    expect(by.department_id.pk).toBe(1);
    expect(by.start_time.notnull).toBe(1);
    expect(by.grace_minutes.dflt_value).toBe('0');
  });

  test('migration 與 store 的 ensureShiftRulesTable 建出完全相同的表（共用同一份常數）', async () => {
    await migration.up(knex);
    const a = (await knex.raw("PRAGMA table_info('attendance_shift_rules')")).map((c) => ({
      name: c.name,
      type: c.type,
      notnull: c.notnull,
      dflt: c.dflt_value,
      pk: c.pk,
    }));
    const raw = new Database(path.join(dir, 'other.db'));
    try {
      store.ensureShiftRulesTable(raw);
      store.ensureShiftRulesTable(raw); // 重複呼叫不報錯
      expect(tableInfo(raw)).toEqual(a);
    } finally {
      raw.close();
    }
  });

  test('migration 只引用 schema 檔，不引用 store', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '..', 'migrations', '20261208000000_create_attendance_shift_rules.js'),
      'utf8'
    );
    expect(src).toMatch(/attendance-schema/);
    expect(src).not.toMatch(/require\([^)]*attendance-store/);
    expect(schema.CREATE_SHIFT_RULES_SQL).toMatch(
      /CREATE TABLE IF NOT EXISTS attendance_shift_rules/
    );
  });

  test('down 可回復（移除新表）', async () => {
    await migration.up(knex);
    await migration.down(knex);
    expect(await knex.schema.hasTable('attendance_shift_rules')).toBe(false);
  });
});

describe('/api/attendance/shift-rules', () => {
  let t;
  let U;
  beforeAll(async () => {
    t = await createTestApp({
      mount: (app) => {
        app.use('/api/attendance', attendanceRoutes);
      },
    });
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    t.db.db.prepare('DROP TABLE IF EXISTS attendance_shift_rules').run();
    t.db.db.prepare('DELETE FROM system_logs').run();
    t.db.db.prepare('DELETE FROM users').run();
    U = {
      boss: await t.makeUser({ role: 'BOSS', department: 'Management' }),
      mgr: await t.makeUser({ role: 'MANAGER', department: 'Management' }),
      supA: await t.makeUser({ role: 'SUPERVISOR', department: 'A' }),
      supNone: await t.makeUser({ role: 'SUPERVISOR', department: '' }),
      empA: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    };
  });

  const put = (user, dept, body) =>
    t.api('PUT', `/api/attendance/shift-rules/${dept}`, user && user.token, body);
  const get = (user) => t.api('GET', '/api/attendance/shift-rules', user && user.token);

  test('表不存在時 GET 回空陣列（視為沒有規則）', async () => {
    const r = await get(U.boss);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, rules: [], noFixedDepartments: [] });
  });

  test('GET 權限：未登入 401；EMPLOYEE 403；BOSS／MANAGER／SUPERVISOR 200', async () => {
    expect((await get(null)).status).toBe(401);
    expect((await get(U.empA)).status).toBe(403);
    for (const u of [U.boss, U.mgr, U.supA]) expect((await get(u)).status).toBe(200);
  });

  test('PUT 權限：只有 BOSS／MANAGER；SUPERVISOR、EMPLOYEE 403；未登入 401；403 不會寫入', async () => {
    expect((await put(null, 'A', { startTime: '09:00', graceMinutes: 5 })).status).toBe(401);
    expect((await put(U.empA, 'A', { startTime: '09:00', graceMinutes: 5 })).status).toBe(403);
    expect((await put(U.supA, 'A', { startTime: '09:00', graceMinutes: 5 })).status).toBe(403);
    expect((await get(U.boss)).body.rules).toEqual([]);
    expect((await put(U.mgr, 'A', { startTime: '09:00', graceMinutes: 5 })).status).toBe(200);
    expect((await put(U.boss, 'B', { startTime: '08:30', graceMinutes: 0 })).status).toBe(200);
  });

  test('設定後 GET：BOSS 看全部；SUPERVISOR 只看自己部門；沒部門的主管看到空', async () => {
    await put(U.boss, 'A', { startTime: '09:00', graceMinutes: 10 });
    await put(U.boss, 'B', { startTime: '08:00', graceMinutes: 0 });
    const all = (await get(U.boss)).body.rules;
    expect(all.map((r) => r.departmentId)).toEqual(['A', 'B']);
    expect(all[0]).toMatchObject({
      departmentId: 'A',
      startTime: '09:00',
      graceMinutes: 10,
      updatedBy: U.boss.id,
    });
    expect(all[0].updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    const mine = (await get(U.supA)).body.rules;
    expect(mine.map((r) => r.departmentId)).toEqual(['A']);
    expect((await get(U.supNone)).body.rules).toEqual([]);
  });

  test('重複設定同一部門是更新，不是新增；寬限省略視為 0', async () => {
    await put(U.boss, 'A', { startTime: '09:00', graceMinutes: 10 });
    const r = await put(U.mgr, 'A', { startTime: '08:45' });
    expect(r.status).toBe(200);
    expect(r.body.rule).toMatchObject({
      departmentId: 'A',
      startTime: '08:45',
      graceMinutes: 0,
      updatedBy: U.mgr.id,
    });
    expect((await get(U.boss)).body.rules).toHaveLength(1);
  });

  test('startTime=null 取消該部門設定；取消不存在的也成功', async () => {
    await put(U.boss, 'A', { startTime: '09:00', graceMinutes: 10 });
    const r = await put(U.boss, 'A', { startTime: null });
    expect(r.status).toBe(200);
    expect(r.body.rule).toBeNull();
    expect((await get(U.boss)).body.rules).toEqual([]);
    expect((await put(U.boss, 'Z', { startTime: null })).status).toBe(200);
  });

  test.each([
    ['缺少 startTime', {}],
    ['格式錯 9:00', { startTime: '9:00' }],
    ['24:00', { startTime: '24:00' }],
    ['12:60', { startTime: '12:60' }],
    ['非字串', { startTime: 900 }],
    ['寬限 121', { startTime: '09:00', graceMinutes: 121 }],
    ['寬限 -1', { startTime: '09:00', graceMinutes: -1 }],
    ['寬限 1.5', { startTime: '09:00', graceMinutes: 1.5 }],
    ['寬限字串', { startTime: '09:00', graceMinutes: '5' }],
  ])('驗證失敗 400 且不寫入：%s', async (_n, body) => {
    const r = await put(U.boss, 'A', body);
    expect(r.status).toBe(400);
    expect(r.body.success).toBe(false);
    expect((await get(U.boss)).body.rules).toEqual([]);
    expect(t.dbAll("SELECT * FROM system_logs WHERE action='ATTENDANCE_RULE_SET'")).toHaveLength(0);
  });

  test('邊界值可通過：00:00、23:59、寬限 0 與 120', async () => {
    expect((await put(U.boss, 'A', { startTime: '00:00', graceMinutes: 0 })).status).toBe(200);
    expect((await put(U.boss, 'B', { startTime: '23:59', graceMinutes: 120 })).status).toBe(200);
  });

  test('稽核：每次設定／取消都寫一筆 ATTENDANCE_RULE_SET，內容含修改前後', async () => {
    await put(U.boss, 'A', { startTime: '09:00', graceMinutes: 10 });
    await put(U.mgr, 'A', { startTime: '08:30', graceMinutes: 5 });
    await put(U.mgr, 'A', { startTime: null });
    const logs = t.dbAll(
      "SELECT * FROM system_logs WHERE action='ATTENDANCE_RULE_SET' ORDER BY timestamp, rowid"
    );
    expect(logs).toHaveLength(3);
    const d = logs.map((l) => JSON.parse(l.details));
    expect(d[0]).toMatchObject({
      departmentId: 'A',
      before: null,
      after: { startTime: '09:00', graceMinutes: 10 },
    });
    expect(d[1]).toMatchObject({
      before: { startTime: '09:00' },
      after: { startTime: '08:30', graceMinutes: 5 },
    });
    expect(d[2]).toMatchObject({ before: { startTime: '08:30' }, after: null });
    expect(logs[1].user_id).toBe(U.mgr.id);
    expect(logs[0].level).toBe('WARNING');
  });

  test('稽核寫入失敗：主要操作仍成功、程序不退出、錯誤有記錄', async () => {
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    t.db.db.prepare('ALTER TABLE system_logs RENAME TO system_logs_off').run();
    try {
      const r = await put(U.boss, 'A', { startTime: '09:00', graceMinutes: 5 });
      expect(r.status).toBe(200);
      expect(r.body.rule).toMatchObject({ startTime: '09:00' });
      expect((await get(U.boss)).body.rules).toHaveLength(1);
      expect(errSpy.mock.calls.some((c) => String(c[0]).includes('audit write failed'))).toBe(true);
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      t.db.db.prepare('ALTER TABLE system_logs_off RENAME TO system_logs').run();
      process.off('unhandledRejection', unhandled);
      exitSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});

describe('attendance-store 本身', () => {
  let raw;
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskflow-store-'));
    raw = new Database(path.join(dir, 's.db'));
    raw.exec(
      "CREATE TABLE system_logs (id TEXT PRIMARY KEY, timestamp TEXT, user_id TEXT NOT NULL, user_name TEXT NOT NULL, action TEXT NOT NULL, details TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'INFO' CHECK (level IN ('INFO','WARNING','DANGER')))"
    );
  });
  afterEach(() => {
    raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('全部是同步函式：回傳值不是 Promise', () => {
    const results = [
      store.getRawDb(raw),
      store.ensureShiftRulesTable(raw),
      store.audit(raw, { id: 'u', name: 'n' }, 'X', { a: 1 }),
      store.getShiftRules(raw),
      store.setShiftRule(raw, {
        departmentId: 'A',
        startTime: '09:00',
        graceMinutes: 0,
        actor: { id: 'u' },
      }),
    ];
    for (const r of results) expect(r && typeof r.then).not.toBe('function');
  });

  test('getRawDb：SecureDatabase 形狀（.db）與原生連線都能取到原生連線；拿不到就拋錯', () => {
    expect(store.getRawDb({ db: raw })).toBe(raw);
    expect(store.getRawDb(raw)).toBe(raw);
    expect(() => store.getRawDb(null)).toThrow();
    expect(() => store.getRawDb({})).toThrow();
  });

  test('audit：寫入 system_logs；details 物件轉 JSON；失敗回 false 且不拋', () => {
    expect(store.audit(raw, { id: 'u1', name: '甲' }, 'ATTENDANCE_X', { k: 'v' }, 'DANGER')).toBe(
      true
    );
    const row = raw.prepare('SELECT * FROM system_logs').get();
    expect(row).toMatchObject({
      user_id: 'u1',
      user_name: '甲',
      action: 'ATTENDANCE_X',
      level: 'DANGER',
    });
    expect(JSON.parse(row.details)).toEqual({ k: 'v' });
    raw.exec('DROP TABLE system_logs');
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(store.audit(raw, { id: 'u1', name: '甲' }, 'ATTENDANCE_X', {})).toBe(false);
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  test('audit：不合法的 level 退回 WARNING；沒有 actor 也能寫', () => {
    expect(store.audit(raw, null, 'A', {}, 'BOGUS')).toBe(true);
    expect(raw.prepare('SELECT level, user_id FROM system_logs').get()).toEqual({
      level: 'WARNING',
      user_id: 'system',
    });
  });

  test('getShiftRules：表不存在回 []；其他錯誤照拋', () => {
    expect(store.getShiftRules(raw)).toEqual([]);
    expect(() =>
      store.getShiftRules({
        prepare: () => {
          throw new Error('disk I/O error');
        },
      })
    ).toThrow('disk I/O error');
  });

  test('setShiftRule：驗證失敗回 ok:false；部門不可為空', () => {
    expect(store.setShiftRule(raw, { departmentId: '', startTime: '09:00' }).ok).toBe(false);
    expect(store.setShiftRule(raw, { departmentId: 'A', startTime: 'bad' }).ok).toBe(false);
    expect(
      store.setShiftRule(raw, { departmentId: 'A', startTime: '09:00', graceMinutes: 999 }).ok
    ).toBe(false);
    expect(store.getShiftRules(raw)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 「不用設時間」標記：start_time=''（嚴格空字串）、grace 0
// ---------------------------------------------------------------------------
describe('/api/attendance/shift-rules 不用設時間（noFixedHours）', () => {
  let t;
  let U;
  beforeAll(async () => {
    t = await createTestApp({
      mount: (app) => {
        app.use('/api/attendance', attendanceRoutes);
      },
    });
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    t.db.db.prepare('DROP TABLE IF EXISTS attendance_shift_rules').run();
    t.db.db.prepare('DELETE FROM system_logs').run();
    t.db.db.prepare('DELETE FROM users').run();
    store.ensureShiftRulesTable(t.db.db);
    U = {
      boss: await t.makeUser({ role: 'BOSS', department: 'Management' }),
      mgr: await t.makeUser({ role: 'MANAGER', department: 'Management' }),
      supA: await t.makeUser({ role: 'SUPERVISOR', department: 'A' }),
      supNone: await t.makeUser({ role: 'SUPERVISOR', department: '' }),
      empA: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    };
  });

  const put = (user, dept, body) =>
    t.api('PUT', `/api/attendance/shift-rules/${dept}`, user && user.token, body);
  const get = (user) => t.api('GET', '/api/attendance/shift-rules', user && user.token);
  const seed = (dept, startTime, grace = 0) =>
    t.db.db
      .prepare(
        'INSERT INTO attendance_shift_rules (department_id, start_time, grace_minutes, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(dept, startTime, grace, 'seed', '2026-01-01T00:00:00.000Z');
  const rowOf = (dept) =>
    t.db.db.prepare('SELECT * FROM attendance_shift_rules WHERE department_id = ?').get(dept);
  const allRows = () =>
    t.db.db.prepare('SELECT * FROM attendance_shift_rules ORDER BY department_id').all();
  const logs = () =>
    t.dbAll(
      "SELECT * FROM system_logs WHERE action='ATTENDANCE_RULE_SET' ORDER BY timestamp, rowid"
    );

  test('標記後 GET：rules 不含該部門、noFixedDepartments 含它；資料列為 start_time=空字串 與 grace 0', async () => {
    await put(U.boss, 'B', { startTime: '09:00', graceMinutes: 5 });
    const r = await put(U.boss, 'A', { noFixedHours: true });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(r.body.rule).toMatchObject({
      departmentId: 'A',
      startTime: '',
      graceMinutes: 0,
      noFixedHours: true,
      updatedBy: U.boss.id,
    });
    const g = (await get(U.boss)).body;
    expect(g.rules.map((x) => x.departmentId)).toEqual(['B']);
    expect(g.rules[0].noFixedHours).toBe(false);
    expect(g.noFixedDepartments).toEqual(['A']);
    expect(rowOf('A')).toMatchObject({ start_time: '', grace_minutes: 0 });
  });

  // 計畫表：目前資料（4）× 動作（3）＝ 12 格
  const GRID = [
    // [目前, 動作, 預期狀態碼, 預期資料列（undefined＝沒有列）]
    ['沒有列', 'true', 200, { start_time: '', grace_minutes: 0 }],
    ['沒有列', 'true+replaceTime', 200, { start_time: '', grace_minutes: 0 }],
    ['沒有列', 'false', 200, undefined],
    ['標記', 'true', 200, { start_time: '', grace_minutes: 0 }],
    ['標記', 'true+replaceTime', 200, { start_time: '', grace_minutes: 0 }],
    ['標記', 'false', 200, undefined],
    ['時間正確', 'true', 409, { start_time: '14:00', grace_minutes: 5 }],
    ['時間正確', 'true+replaceTime', 200, { start_time: '', grace_minutes: 0 }],
    ['時間正確', 'false', 409, { start_time: '14:00', grace_minutes: 5 }],
    ['壞字串', 'true', 200, { start_time: '', grace_minutes: 0 }],
    ['壞字串', 'true+replaceTime', 200, { start_time: '', grace_minutes: 0 }],
    ['壞字串', 'false', 200, { start_time: 'abc', grace_minutes: 3 }],
  ];
  const SEEDS = {
    沒有列: () => {},
    標記: () => seed('A', ''),
    時間正確: () => seed('A', '14:00', 5),
    壞字串: () => seed('A', 'abc', 3),
  };
  const BODIES = {
    true: { noFixedHours: true },
    'true+replaceTime': { noFixedHours: true, replaceTime: true },
    false: { noFixedHours: false },
  };
  test.each(GRID)('12 格：目前「%s」× 送「%s」→ %i', async (state, action, status, expectRow) => {
    SEEDS[state]();
    const r = await put(U.boss, 'A', BODIES[action]);
    expect(r.status).toBe(status);
    const row = rowOf('A');
    if (expectRow === undefined) expect(row).toBeUndefined();
    else expect(row).toMatchObject(expectRow);
    if (status === 409) {
      expect(r.body.success).toBe(false);
      expect(r.body.error).toBe('這個部門剛才已設定為 14:00');
      expect(r.body.rule).toMatchObject({
        departmentId: 'A',
        startTime: '14:00',
        graceMinutes: 5,
        noFixedHours: false,
      });
    } else {
      expect(r.body.success).toBe(true);
    }
  });

  test.each([
    ['noFixedHours 是字串', { noFixedHours: 'true' }],
    ['noFixedHours 是數字', { noFixedHours: 1 }],
    ['noFixedHours 是 null', { noFixedHours: null }],
    ['同時有 startTime', { noFixedHours: true, startTime: '09:00' }],
    ['同時有 startTime:null', { noFixedHours: false, startTime: null }],
    ['同時有 graceMinutes', { noFixedHours: true, graceMinutes: 0 }],
    ['replaceTime:false', { noFixedHours: true, replaceTime: false }],
    ['replaceTime 是字串', { noFixedHours: true, replaceTime: 'true' }],
    ['replaceTime 是 null', { noFixedHours: true, replaceTime: null }],
    ['noFixedHours:false 搭配 replaceTime:true', { noFixedHours: false, replaceTime: true }],
    ['startTime 搭配 replaceTime', { startTime: '09:00', replaceTime: true }],
    ['startTime:null 搭配 replaceTime', { startTime: null, replaceTime: true }],
    ['只有 replaceTime', { replaceTime: true }],
  ])('400 且資料不變：%s', async (_n, body) => {
    seed('A', '14:00', 5);
    const before = allRows();
    const r = await put(U.boss, 'A', body);
    expect(r.status).toBe(400);
    expect(r.body.success).toBe(false);
    expect(allRows()).toEqual(before);
    expect(logs()).toHaveLength(0);
  });

  test('400：部門 id 不合法（過長）沿用「部門不正確」，不寫入', async () => {
    seed('A', '14:00', 5);
    const before = allRows();
    const r = await put(U.boss, 'x'.repeat(101), { noFixedHours: true });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('部門不正確');
    expect(allRows()).toEqual(before);
  });

  test('重複標記：updated_at 不變、稽核筆數不變', async () => {
    expect((await put(U.boss, 'A', { noFixedHours: true })).status).toBe(200);
    t.db.db
      .prepare(
        "UPDATE attendance_shift_rules SET updated_at = '2026-02-02T00:00:00.000Z' WHERE department_id = 'A'"
      )
      .run();
    expect(logs()).toHaveLength(1);
    const r = await put(U.mgr, 'A', { noFixedHours: true });
    expect(r.status).toBe(200);
    expect(r.body.rule).toMatchObject({ noFixedHours: true });
    expect(rowOf('A').updated_at).toBe('2026-02-02T00:00:00.000Z');
    expect(logs()).toHaveLength(1);
  });

  test('復原沒有列／壞字串：成功但不寫稽核', async () => {
    expect((await put(U.boss, 'Z', { noFixedHours: false })).status).toBe(200);
    seed('A', 'abc', 3);
    expect((await put(U.boss, 'A', { noFixedHours: false })).status).toBe(200);
    expect(logs()).toHaveLength(0);
  });

  test('權限：SUPERVISOR、EMPLOYEE 403、未登入 401，都不寫入', async () => {
    seed('B', '', 0);
    const before = allRows();
    for (const body of [
      { noFixedHours: true },
      { noFixedHours: false },
      { noFixedHours: true, replaceTime: true },
    ]) {
      expect((await put(null, 'A', body)).status).toBe(401);
      expect((await put(U.empA, 'A', body)).status).toBe(403);
      expect((await put(U.supA, 'A', body)).status).toBe(403);
      expect((await put(U.supA, 'B', body)).status).toBe(403);
    }
    expect(allRows()).toEqual(before);
    expect(logs()).toHaveLength(0);
    expect((await put(U.mgr, 'A', { noFixedHours: true })).status).toBe(200);
  });

  test('範圍：SUPERVISOR 的 GET 只有自己部門；沒有部門的 SUPERVISOR 得 []；BOSS 看全部', async () => {
    seed('A', '');
    seed('B', '');
    seed('C', '09:00');
    expect((await get(U.boss)).body.noFixedDepartments).toEqual(['A', 'B']);
    expect((await get(U.mgr)).body.noFixedDepartments).toEqual(['A', 'B']);
    const mine = (await get(U.supA)).body;
    expect(mine.noFixedDepartments).toEqual(['A']);
    expect(mine.rules).toEqual([]);
    expect((await get(U.supNone)).body).toMatchObject({ rules: [], noFixedDepartments: [] });
  });

  test('壞字串 abc：GET 200、rules 不含該部門；PUT startTime 09:00 成功', async () => {
    seed('A', 'abc', 3);
    const g = await get(U.boss);
    expect(g.status).toBe(200);
    expect(g.body.rules).toEqual([]);
    expect(g.body.noFixedDepartments).toEqual([]);
    const r = await put(U.boss, 'A', { startTime: '09:00', graceMinutes: 0 });
    expect(r.status).toBe(200);
    expect(r.body.rule).toMatchObject({ startTime: '09:00', noFixedHours: false });
    expect((await get(U.boss)).body.rules.map((x) => x.departmentId)).toEqual(['A']);
  });

  test('稽核：標記後 after.noFixedHours=true；復原後 before.noFixedHours=true、after=null；各一筆', async () => {
    await put(U.boss, 'A', { noFixedHours: true });
    let l = logs();
    expect(l).toHaveLength(1);
    expect(JSON.parse(l[0].details)).toMatchObject({
      departmentId: 'A',
      before: null,
      after: { startTime: '', graceMinutes: 0, noFixedHours: true },
    });
    await put(U.mgr, 'A', { noFixedHours: false });
    l = logs();
    expect(l).toHaveLength(2);
    const d = JSON.parse(l[1].details);
    expect(d.before).toMatchObject({ noFixedHours: true });
    expect(d.after).toBeNull();
    expect(l[1].user_id).toBe(U.mgr.id);
  });

  test('既有 PUT { startTime, graceMinutes } 可蓋掉標記，且回傳 noFixedHours:false', async () => {
    seed('A', '');
    const r = await put(U.boss, 'A', { startTime: '10:00', graceMinutes: 2 });
    expect(r.status).toBe(200);
    expect(r.body.rule).toMatchObject({ startTime: '10:00', graceMinutes: 2, noFixedHours: false });
  });
});

describe('attendance-store：不用設時間', () => {
  let raw;
  let dir;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskflow-store-nf-'));
    raw = new Database(path.join(dir, 's.db'));
  });
  afterEach(() => {
    raw.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const seed = (dept, st) =>
    raw
      .prepare(
        'INSERT INTO attendance_shift_rules (department_id, start_time, grace_minutes) VALUES (?, ?, 0)'
      )
      .run(dept, st);

  test('getNoFixedDepts：表不存在回 []；其他錯誤照拋；空字串回 []；依 id 排序', () => {
    expect(store.getNoFixedDepts(raw)).toEqual([]);
    expect(store.getNoFixedDepts(raw, 'A')).toEqual([]);
    expect(() =>
      store.getNoFixedDepts({
        prepare: () => {
          throw new Error('disk I/O error');
        },
      })
    ).toThrow('disk I/O error');
    store.ensureShiftRulesTable(raw);
    seed('B', '');
    seed('A', '');
    seed('C', '09:00');
    seed('D', 'abc');
    expect(store.getNoFixedDepts(raw)).toEqual(['A', 'B']);
    expect(store.getNoFixedDepts(raw, 'A')).toEqual(['A']);
    expect(store.getNoFixedDepts(raw, 'C')).toEqual([]);
    expect(store.getNoFixedDepts(raw, '')).toEqual([]);
  });

  test('getShiftRules 只回時間正確的列（標記、壞字串都當沒設）；toRule 帶 noFixedHours', () => {
    store.ensureShiftRulesTable(raw);
    seed('A', '');
    seed('B', '09:00');
    seed('C', 'abc');
    const rules = store.getShiftRules(raw);
    expect(rules.map((r) => r.departmentId)).toEqual(['B']);
    expect(rules[0].noFixedHours).toBe(false);
    expect(store.getShiftRules(raw, 'A')).toEqual([]);
    expect(store.getShiftRules(raw, 'C')).toEqual([]);
  });

  test('setNoFixedHours 是同步函式，回傳值不是 Promise', () => {
    const r = store.setNoFixedHours(raw, {
      departmentId: 'A',
      noFixedHours: true,
      actor: { id: 'u' },
    });
    expect(r && typeof r.then).not.toBe('function');
    expect(r).toMatchObject({ ok: true, changed: true });
  });
});
