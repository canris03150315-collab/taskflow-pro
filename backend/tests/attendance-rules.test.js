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
    expect(r.body).toEqual({ success: true, rules: [] });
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
