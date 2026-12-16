/**
 * GET /today（今日出勤總覽）與 GET /days（一人一天一列）：權限、範圍、唯讀、形狀、判定。
 * 時間用 jest.spyOn(Date,'now') 固定在「今天 10:00（+8）」，只在請求期間生效。
 * 只用本機暫存資料庫。
 */
const { createTestApp, addDays, taipeiToday } = require('./helpers/testApp');
const { attendanceRoutes } = require('../dist/routes/attendance');
const schema = require('../dist/utils/attendance-schema');

let t;
let U;
const T = taipeiToday();
const NOW = Date.parse(`${T}T10:00:00+08:00`);
const at = (hhmm, date = T) => new Date(Date.parse(`${date}T${hhmm}:00+08:00`)).toISOString();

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

async function withNow(fn) {
  const spy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
  try {
    return await fn();
  } finally {
    spy.mockRestore();
  }
}

beforeEach(async () => {
  for (const tbl of ['attendance_records', 'system_logs', 'leave_requests', 'schedules', 'users']) {
    t.db.db.prepare(`DELETE FROM ${tbl}`).run();
  }
  t.db.db.prepare('DROP TABLE IF EXISTS attendance_shift_rules').run();
  U = {
    boss: await t.makeUser({ role: 'BOSS', department: 'Management', name: '老闆' }),
    mgr: await t.makeUser({ role: 'MANAGER', department: 'Management', name: '經理' }),
    supA: await t.makeUser({ role: 'SUPERVISOR', department: 'A', name: '主管A' }),
    supB: await t.makeUser({ role: 'SUPERVISOR', department: 'B', name: '主管B' }),
    supNone: await t.makeUser({ role: 'SUPERVISOR', department: '', name: '無部門主管' }),
    a1: await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: 'A一' }),
    a2: await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: 'A二' }),
    a3: await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: 'A三' }),
    b1: await t.makeUser({ role: 'EMPLOYEE', department: 'B', name: 'B一' }),
  };
});

let seq = 0;
function insertRecord(user, o = {}) {
  const id = `rec-${++seq}-${Math.random().toString(36).slice(2, 6)}`;
  t.db.db
    .prepare(
      `INSERT INTO attendance_records (id,user_id,date,clock_in,clock_out,duration_minutes,status,is_manual,clockout_missing)
       VALUES (?,?,?,?,?,?,?,?,?)`
    )
    .run(
      id,
      user.id,
      o.date || T,
      o.clock_in,
      o.clock_out === undefined ? null : o.clock_out,
      o.duration_minutes === undefined ? null : o.duration_minutes,
      o.clock_out ? 'OFFLINE' : 'ONLINE',
      o.is_manual ? 1 : 0,
      o.clockout_missing ? 1 : 0
    );
  return id;
}
const setRule = (dept, startTime, graceMinutes = 0) =>
  t.api('PUT', `/api/attendance/shift-rules/${dept}`, U.boss.token, { startTime, graceMinutes });
const today = (user, qs = '') =>
  withNow(() => t.api('GET', `/api/attendance/today${qs}`, user && user.token));
const days = (user, qs = '') =>
  withNow(() => t.api('GET', `/api/attendance/days${qs}`, user && user.token));
const rowOf = (body, user) => body.rows.find((r) => r.userId === user.id);

describe('GET /today 權限與範圍', () => {
  test('未登入 401；EMPLOYEE 403', async () => {
    expect((await today(null)).status).toBe(401);
    expect((await today(U.a1)).status).toBe(403);
  });

  test('BOSS／MANAGER 看全部；可帶 ?department= 限縮', async () => {
    for (const u of [U.boss, U.mgr]) {
      const r = await today(u);
      expect(r.status).toBe(200);
      expect(r.body.rows).toHaveLength(9);
    }
    const r = await today(U.boss, '?department=A');
    expect(r.body.rows.map((x) => x.name).sort()).toEqual(['A一', 'A二', 'A三', '主管A'].sort());
  });

  test('SUPERVISOR 只回自己部門；帶別的 ?department= 也無效；沒有部門的主管回空', async () => {
    const r = await today(U.supA);
    expect(r.body.rows.every((x) => x.department === 'A')).toBe(true);
    expect(r.body.rows).toHaveLength(4);
    const forged = await today(U.supA, '?department=B');
    expect(forged.body.rows.every((x) => x.department === 'A')).toBe(true);
    const none = await today(U.supNone);
    expect(none.status).toBe(200);
    expect(none.body.rows).toEqual([]);
    expect(none.body.summary.expected).toBe(0);
  });

  test('SUPERVISOR 回應的 rules 只含自己部門', async () => {
    await setRule('A', '09:00', 5);
    await setRule('B', '08:00', 0);
    expect(Object.keys((await today(U.supA)).body.rules)).toEqual(['A']);
    expect(Object.keys((await today(U.boss)).body.rules).sort()).toEqual(['A', 'B']);
    expect(Object.keys((await today(U.boss, '?department=B')).body.rules)).toEqual(['B']);
  });
});

describe('GET /today 內容', () => {
  test('回應形狀', async () => {
    const r = await today(U.boss);
    expect(Object.keys(r.body).sort()).toEqual([
      'absentDays',
      'bossSelfCount',
      'date',
      'fixReview',
      'noFixedDepartments',
      'nowIso',
      'pendingFixes',
      'rows',
      'rules',
      'success',
      'summary',
    ]);
    expect(r.body.date).toBe(T);
    expect(r.body.nowIso).toBe(new Date(NOW).toISOString());
    expect(Object.keys(r.body.summary).sort()).toEqual(
      [
        'done',
        'expected',
        'late',
        'missing',
        'missingToday',
        'notDue',
        'notYet',
        'offDuty',
        'onLeave',
        'overdue',
        'working',
      ].sort()
    );
    expect(Object.keys(r.body.rows[0]).sort()).toEqual(
      [
        'canManage',
        'department',
        'firstClockInAt',
        'fromPrevDay',
        'halfLeave',
        'hasRule',
        'lastClockOutAt',
        'late',
        'lateMinutes',
        'leave',
        'minutes',
        'missingRecordId',
        'name',
        'notDue',
        'offDuty',
        'openRecordId',
        'overdue',
        'state',
        'userId',
      ].sort()
    );
  });

  test('各種狀態、遲到、沒到（部門規則 09:00 寬限 10；部門 B 沒設定）', async () => {
    await setRule('A', '09:00', 10);
    insertRecord(U.a1, { clock_in: at('09:30') }); // 上班中、遲到 30
    insertRecord(U.supA, { clock_in: at('08:50'), clock_out: at('09:40'), duration_minutes: 50 }); // 已下班、不遲到
    // a2：沒打卡、10:00 已超過 09:10 → 沒到
    // a3：請假
    await t.insertLeave(U.a3, { status: 'APPROVED', start: T, end: T });
    // b1：沒設定部門 → 尚未打卡、不判沒到
    const r = await today(U.boss);
    const a1 = rowOf(r.body, U.a1);
    expect(a1).toMatchObject({ state: 'WORKING', late: true, lateMinutes: 30, hasRule: true });
    expect(rowOf(r.body, U.supA)).toMatchObject({ state: 'DONE', late: false, minutes: 50 });
    expect(rowOf(r.body, U.a2)).toMatchObject({ state: 'NOT_YET', overdue: true, notDue: false });
    expect(rowOf(r.body, U.a3)).toMatchObject({ state: 'ON_LEAVE', overdue: false });
    expect(rowOf(r.body, U.b1)).toMatchObject({
      state: 'NOT_YET',
      overdue: false,
      hasRule: false,
      late: null,
    });
    expect(r.body.summary).toMatchObject({ working: 1, done: 1, onLeave: 1, overdue: 1, late: 1 });
  });

  test('部門規則 11:00：現在 10:00 還沒到上班時間 → notDue，不算沒到', async () => {
    await setRule('A', '11:00', 0);
    const r = await today(U.boss);
    expect(rowOf(r.body, U.a2)).toMatchObject({ state: 'NOT_YET', notDue: true, overdue: false });
    expect(r.body.summary.overdue).toBe(0);
  });

  test('排休（已批准）→ OFF_DUTY；半天假不判沒到', async () => {
    await setRule('A', '09:00', 0);
    await t.insertSchedule(U.a2, {
      dept: 'A',
      year: Number(T.slice(0, 4)),
      month: Number(T.slice(5, 7)),
      days: [Number(T.slice(8, 10))],
      status: 'APPROVED',
    });
    const half = await t.insertLeave(U.a3, { status: 'APPROVED', start: T, end: T });
    t.db.db.prepare("UPDATE leave_requests SET start_period = 'PM' WHERE id = ?").run(half);
    const r = await today(U.boss);
    expect(rowOf(r.body, U.a2).state).toBe('OFF_DUTY');
    expect(rowOf(r.body, U.a3)).toMatchObject({
      state: 'NOT_YET',
      overdue: false,
      halfLeave: true,
    });
  });

  test('停用與免打卡的人不在名單', async () => {
    await t.deactivate(U.a2.id);
    t.db.db.prepare('UPDATE users SET exclude_from_attendance = 1 WHERE id = ?').run(U.a3.id);
    const r = await today(U.boss);
    expect(rowOf(r.body, U.a2)).toBeUndefined();
    expect(rowOf(r.body, U.a3)).toBeUndefined();
    expect(r.body.summary.expected).toBe(7);
  });

  test('待補登清單：近 30 天、不依賴當事人開 app（資料庫還沒被標記的 14 小時未簽退也列出）；計數與清單一致', async () => {
    const open = insertRecord(U.a1, {
      clock_in: at('06:00', addDays(T, -2)),
      date: addDays(T, -2),
    }); // 未簽退、早已超過 13 小時
    const flagged = insertRecord(U.a2, {
      clock_in: at('08:00', addDays(T, -10)),
      clock_out: at('08:00', addDays(T, -10)),
      duration_minutes: 0,
      clockout_missing: 1,
      date: addDays(T, -10),
    });
    insertRecord(U.a3, {
      clock_in: at('08:00', addDays(T, -40)),
      clock_out: at('08:00', addDays(T, -40)),
      duration_minutes: 0,
      clockout_missing: 1,
      date: addDays(T, -40),
    }); // 超過 30 天
    const r = await today(U.boss);
    expect(r.body.pendingFixes.map((p) => p.recordId).sort()).toEqual([open, flagged].sort());
    expect(r.body.summary.missing).toBe(2);
    expect(r.body.pendingFixes[0]).toMatchObject({ department: 'A' });
    expect(Object.keys(r.body.pendingFixes[0]).sort()).toEqual([
      'canManage',
      'clockIn',
      'clockInAt',
      'date',
      'daysAgo',
      'department',
      'name',
      'recordId',
      'requestStatus',
      'userId',
    ]);
  });

  test('昨天開卡、未滿 13 小時未簽退 → 今天仍是上班中（fromPrevDay）', async () => {
    insertRecord(U.a1, {
      clock_in: new Date(NOW - 3 * 3600e3).toISOString(),
      date: addDays(T, -1),
    });
    const r = await today(U.boss);
    expect(rowOf(r.body, U.a1)).toMatchObject({ state: 'WORKING', fromPrevDay: true });
  });
});

describe('GET /today 唯讀', () => {
  test('不寫入任何東西：未標記的殘留紀錄維持原樣、不寫稽核', async () => {
    const id = insertRecord(U.a1, { clock_in: at('06:00', addDays(T, -1)), date: addDays(T, -1) });
    const before = t.dbGet('SELECT * FROM attendance_records WHERE id = ?', [id]);
    await today(U.boss);
    await days(U.boss);
    expect(t.dbGet('SELECT * FROM attendance_records WHERE id = ?', [id])).toEqual(before);
    expect(t.dbAll('SELECT * FROM system_logs')).toHaveLength(0);
  });

  test('沒有設定表時（表不存在）也能回應', async () => {
    const r = await today(U.boss);
    expect(r.status).toBe(200);
    expect(r.body.rules).toEqual({});
  });
});

describe('GET /days', () => {
  const d = (n) => addDays(T, n);

  test('權限：未登入 401；EMPLOYEE 只看自己（帶別人的 userId 也沒用）；其他角色看全部', async () => {
    insertRecord(U.a1, { clock_in: at('09:00'), clock_out: at('18:00'), duration_minutes: 540 });
    insertRecord(U.b1, { clock_in: at('09:00'), clock_out: at('18:00'), duration_minutes: 540 });
    expect((await days(null)).status).toBe(401);
    const own = await days(U.a1, `?userId=${U.b1.id}`);
    expect(own.body.rows.map((r) => r.userId)).toEqual([U.a1.id]);
    for (const u of [U.boss, U.mgr, U.supA]) {
      expect((await days(u)).body.rows).toHaveLength(2);
    }
  });

  test('一人一天一列：同日兩班合併、附各班原始資料；待補登不計工時', async () => {
    insertRecord(U.a1, { clock_in: at('08:00'), clock_out: at('12:00'), duration_minutes: 240 });
    insertRecord(U.a1, { clock_in: at('13:00'), clock_out: at('17:00'), duration_minutes: 240 });
    insertRecord(U.a1, {
      clock_in: at('06:00', d(-1)),
      clock_out: at('06:00', d(-1)),
      duration_minutes: 0,
      clockout_missing: 1,
      date: d(-1),
    });
    const r = await days(U.boss);
    expect(r.status).toBe(200);
    expect(r.body.rows).toHaveLength(2);
    const todayRow = r.body.rows.find((x) => x.date === T);
    expect(todayRow).toMatchObject({
      userId: U.a1.id,
      name: 'A一',
      department: 'A',
      minutes: 480,
      done: true,
      pending: false,
    });
    expect(todayRow.shifts).toHaveLength(2);
    const yRow = r.body.rows.find((x) => x.date === d(-1));
    expect(yRow).toMatchObject({ minutes: 0, pending: true, pendingCount: 1, done: false });
    expect(r.body.rows[0].date >= r.body.rows[1].date).toBe(true);
    expect(r.body.summary).toMatchObject({
      attendanceDays: 1,
      totalMinutes: 480,
      avgMinutes: 480,
      pendingCount: 1,
    });
    expect(r.body.byUser[U.a1.id]).toMatchObject({ attendanceDays: 1, totalMinutes: 480 });
  });

  test('補登筆數與工時與時間不符標記', async () => {
    insertRecord(U.a1, {
      clock_in: at('09:00'),
      clock_out: at('18:00'),
      duration_minutes: 1020,
      is_manual: true,
    });
    const r = await days(U.boss);
    expect(r.body.rows[0]).toMatchObject({ manualCount: 1, hasManual: true, mismatch: true });
    expect(r.body.summary.manualCount).toBe(1);
  });

  test('遲到：有規則才判；半天假不判', async () => {
    await setRule('A', '09:00', 10);
    insertRecord(U.a1, { clock_in: at('09:30'), clock_out: at('18:00'), duration_minutes: 510 });
    insertRecord(U.a2, { clock_in: at('09:30'), clock_out: at('18:00'), duration_minutes: 510 });
    insertRecord(U.b1, { clock_in: at('09:30'), clock_out: at('18:00'), duration_minutes: 510 }); // B 沒規則
    const half = await t.insertLeave(U.a2, { status: 'APPROVED', start: T, end: T });
    t.db.db.prepare("UPDATE leave_requests SET start_period = 'PM' WHERE id = ?").run(half);
    const r = await days(U.boss);
    const by = (u) => r.body.rows.find((x) => x.userId === u.id);
    expect(by(U.a1)).toMatchObject({ late: true, lateMinutes: 30 });
    expect(by(U.a2)).toMatchObject({ late: null, halfLeave: true });
    expect(by(U.b1).late).toBeNull();
  });

  test('篩選：department、userId；日期區間', async () => {
    insertRecord(U.a1, { clock_in: at('09:00'), clock_out: at('18:00'), duration_minutes: 540 });
    insertRecord(U.b1, { clock_in: at('09:00'), clock_out: at('18:00'), duration_minutes: 540 });
    insertRecord(U.a1, {
      clock_in: at('09:00', d(-5)),
      clock_out: at('18:00', d(-5)),
      duration_minutes: 540,
      date: d(-5),
    });
    expect((await days(U.boss, '?department=B')).body.rows.map((x) => x.userId)).toEqual([U.b1.id]);
    expect((await days(U.boss, `?userId=${U.a1.id}`)).body.rows).toHaveLength(2);
    expect((await days(U.boss, `?from=${d(-2)}&to=${T}`)).body.rows).toHaveLength(2);
    expect((await days(U.boss, `?from=${d(-6)}&to=${d(-4)}`)).body.rows).toHaveLength(1);
  });

  test('預設近 30 天：29 天前包含、30 天前排除', async () => {
    insertRecord(U.a1, {
      clock_in: at('09:00', d(-29)),
      clock_out: at('18:00', d(-29)),
      duration_minutes: 540,
      date: d(-29),
    });
    insertRecord(U.a2, {
      clock_in: at('09:00', d(-30)),
      clock_out: at('18:00', d(-30)),
      duration_minutes: 540,
      date: d(-30),
    });
    const r = await days(U.boss);
    expect(r.body.rows.map((x) => x.userId)).toEqual([U.a1.id]);
    expect(r.body.from).toBe(d(-29));
    expect(r.body.to).toBe(T);
  });

  test('區間最長 93 天（93 天可以、94 天 400）；壞日期與起日晚於迄日 400', async () => {
    expect((await days(U.boss, `?from=${d(-92)}&to=${T}`)).status).toBe(200);
    expect((await days(U.boss, `?from=${d(-93)}&to=${T}`)).status).toBe(400);
    expect((await days(U.boss, '?from=2026-02-31&to=2026-03-01')).status).toBe(400);
    expect((await days(U.boss, '?from=abc')).status).toBe(400);
    expect((await days(U.boss, `?from=${T}&to=${d(-1)}`)).status).toBe(400);
  });
});

describe('已刪除使用者與 canManage', () => {
  test('/days：使用者被刪除、紀錄還在 → name 回「已刪除的使用者」、department 空字串、不是 null', async () => {
    const ghost = await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: '幽靈' });
    insertRecord(ghost, { clock_in: at('09:00'), clock_out: at('18:00'), duration_minutes: 540 });
    t.db.db.prepare('DELETE FROM users WHERE id = ?').run(ghost.id);
    const r = await days(U.boss);
    expect(r.status).toBe(200);
    const row = r.body.rows.find((x) => x.userId === ghost.id);
    expect(row.name).toBe('已刪除的使用者');
    expect(row.department).toBe('');
  });

  test('/today pendingFixes 與 /days rows 帶 canManage：BOSS 全 true；主管只對同部門一般員工 true', async () => {
    const d = addDays(T, -2);
    const pA1 = insertRecord(U.a1, {
      date: d,
      clock_in: at('09:00', d),
      clock_out: at('09:00', d),
      duration_minutes: 0,
      clockout_missing: true,
    });
    const pSup = insertRecord(U.supA, {
      date: d,
      clock_in: at('09:00', d),
      clock_out: at('09:00', d),
      duration_minutes: 0,
      clockout_missing: true,
    });
    const fix = (body, id) => body.pendingFixes.find((f) => f.recordId === id);
    const tb = (await today(U.boss)).body;
    expect(fix(tb, pA1).canManage).toBe(true);
    expect(fix(tb, pSup).canManage).toBe(true);
    const ts = (await today(U.supA)).body;
    expect(fix(ts, pA1).canManage).toBe(true);
    expect(fix(ts, pSup).canManage).toBe(false);
    const db_ = (await days(U.supA, `?from=${d}&to=${d}`)).body;
    expect(rowOf(db_, U.a1).canManage).toBe(true);
    expect(rowOf(db_, U.supA).canManage).toBe(false);
    const dBoss = (await days(U.boss, `?from=${d}&to=${d}`)).body;
    expect(rowOf(dBoss, U.supA).canManage).toBe(true);
    // 今日名單的列也帶
    const rs = ts.rows.find((x) => x.userId === U.supA.id);
    expect(rs.canManage).toBe(false);
    expect(ts.rows.find((x) => x.userId === U.a1.id).canManage).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 不用設時間：標記列（start_time=''）
// ---------------------------------------------------------------------------
describe('GET /today、/days 與不用設時間', () => {
  const rawDb = () => t.db.db;
  const ensureTable = () => rawDb().exec(schema.CREATE_SHIFT_RULES_SQL);
  const insertRule = (dept, startTime, grace = 0) => {
    ensureTable();
    rawDb()
      .prepare(
        'INSERT INTO attendance_shift_rules (department_id, start_time, grace_minutes) VALUES (?, ?, ?)'
      )
      .run(dept, startTime, grace);
  };
  const clearRule = (dept) => {
    ensureTable();
    rawDb().prepare('DELETE FROM attendance_shift_rules WHERE department_id = ?').run(dept);
  };
  const mark = (dept) =>
    t.api('PUT', `/api/attendance/shift-rules/${dept}`, U.boss.token, { noFixedHours: true });

  test('範圍：BOSS 不帶部門含全部標記；?department=A 只有 A；SUPERVISOR 只有自己；沒有部門的 SUPERVISOR 得 []', async () => {
    expect((await mark('A')).status).toBe(200);
    expect((await mark('B')).status).toBe(200);
    insertRule('C', '09:00');
    expect((await today(U.boss)).body.noFixedDepartments).toEqual(['A', 'B']);
    expect((await today(U.mgr)).body.noFixedDepartments).toEqual(['A', 'B']);
    expect((await today(U.boss, '?department=A')).body.noFixedDepartments).toEqual(['A']);
    expect((await today(U.boss, '?department=C')).body.noFixedDepartments).toEqual([]);
    expect((await today(U.supA)).body.noFixedDepartments).toEqual(['A']);
    expect((await today(U.supA, '?department=B')).body.noFixedDepartments).toEqual(['A']);
    expect((await today(U.supB)).body.noFixedDepartments).toEqual(['B']);
    const none = await today(U.supNone);
    expect(none.status).toBe(200);
    expect(none.body.noFixedDepartments).toEqual([]);
  });

  test('沒有規則表時 noFixedDepartments 是 []', async () => {
    const r = await today(U.boss);
    expect(r.status).toBe(200);
    expect(r.body.noFixedDepartments).toEqual([]);
  });

  test('標記與沒設結果相同：/today（去掉 nowIso、noFixedDepartments）、/days 逐欄 toEqual；late 為 null', async () => {
    // B 有 09:00 規則；A 的人有遲到、準時、沒到、待補登，標記與沒設兩種狀態各跑一次
    insertRule('B', '09:00', 5);
    insertRecord(U.a1, { clock_in: at('09:40'), clock_out: at('18:00'), duration_minutes: 500 });
    insertRecord(U.a2, { clock_in: at('08:50') });
    insertRecord(U.b1, { clock_in: at('09:30') });
    insertRecord(U.a1, {
      date: addDays(T, -1),
      clock_in: at('09:40', addDays(T, -1)),
      clock_out: at('18:00', addDays(T, -1)),
      duration_minutes: 500,
    });
    insertRecord(U.a3, {
      date: addDays(T, -1),
      clock_in: at('09:10', addDays(T, -1)),
      clock_out: null,
      clockout_missing: true,
    });
    const range = `?from=${addDays(T, -2)}&to=${T}`;
    const snap = async () => {
      const td = (await today(U.boss)).body;
      const { nowIso, noFixedDepartments, ...todayRest } = td;
      return { todayRest, noFixed: noFixedDepartments, days: (await days(U.boss, range)).body };
    };

    clearRule('A');
    const unset = await snap();
    insertRule('A', '');
    const marked = await snap();

    expect(unset.noFixed).toEqual([]);
    expect(marked.noFixed).toEqual(['A']);
    expect(marked.todayRest).toEqual(unset.todayRest);
    expect(marked.days).toEqual(unset.days);
    // 確認不是兩邊同為空的假通過
    expect(unset.todayRest.rows.length).toBe(9);
    const aRows = marked.days.rows.filter((r) => [U.a1.id, U.a2.id, U.a3.id].includes(r.userId));
    expect(aRows.length).toBeGreaterThan(0);
    for (const r of aRows) expect(r.late).toBeNull();
    expect(marked.todayRest.rules).not.toHaveProperty('A');
  });

  test('壞字串 abc：/today 與 /days 200、rules 不含該部門、也不算標記', async () => {
    insertRule('A', 'abc', 3);
    insertRecord(U.a1, { clock_in: at('09:40') });
    const r = await today(U.boss);
    expect(r.status).toBe(200);
    expect(r.body.rules).not.toHaveProperty('A');
    expect(r.body.noFixedDepartments).toEqual([]);
    expect((await days(U.boss)).status).toBe(200);
  });
});
