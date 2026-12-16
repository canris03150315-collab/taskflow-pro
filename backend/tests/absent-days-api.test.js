/**
 * 整天沒打卡（補登第二期 Task 2）：資料表、狀態、回覆 API、開關、預覽腳本。
 * 走真的 express（createTestApp 掛 attendanceRoutes）＋本機暫存資料庫。
 * 時間：jest.spyOn(Date, 'now') 固定在 2026-12-15 14:00（+8），只換 Date.now，不換計時器。
 *
 * 人員（都設 09:00 規則，12 月核准空排休，2026-01-01 建立）：
 *   A：supA（主管）、wA 全勤；empA、supA2（主管）全部沒打卡
 *   B：wB 全勤；empB 全部沒打卡
 *   M：mgr（經理）、boss 全勤；mgr2（經理）全部沒打卡
 * 全公司應到 9、實到 5，規則 8（休息日保險）不會成立。
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const Database = require('better-sqlite3');
const { createTestApp } = require('./helpers/testApp');
const { attendanceRoutes } = require('../dist/routes/attendance');
const calc = require('../dist/utils/attendance-calc');
const schema = require('../dist/utils/attendance-schema');
const punchFixStore = require('../dist/utils/punch-fix-store');
const absentStore = require('../dist/utils/absent-day-store');
const fixMigration = require('../migrations/20261215000000_create_attendance_fix_requests');
const replyMigration = require('../migrations/20261216000000_create_attendance_absence_replies');

const NOW = Date.parse('2026-12-15T14:00:00+08:00');
const NOW_ISO = '2026-12-15T14:00:00+08:00';
const DAY14 = '2026-12-14';
const MSG_STALE = '這一天已經不需要回覆，請重新整理';
const MSG_UNAVAILABLE = '暫時無法回覆，請稍後再試';
const CREATED = '2026-01-01 00:00:00';
const ALL_DAYS = Array.from({ length: 14 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);

let t;
let raw;
let U;
let nowSpy;
let seq = 0;

beforeAll(async () => {
  t = await createTestApp({
    mount: (app) => {
      app.use('/api/attendance', attendanceRoutes);
    },
  });
  raw = t.db.db;
});
afterAll(async () => {
  await t.close();
});

function addRule(dept) {
  raw
    .prepare(
      'INSERT INTO attendance_shift_rules (department_id, start_time, grace_minutes) VALUES (?, ?, 0)'
    )
    .run(dept, '09:00');
}

function insertRecord(user, date, inHm = '09:00', outHm = '18:00') {
  const id = `rec-${++seq}`;
  raw
    .prepare(
      `INSERT INTO attendance_records (id,user_id,date,clock_in,clock_out,duration_minutes,status,is_manual,clockout_missing)
       VALUES (?,?,?,?,?,?,?,?,?)`
    )
    .run(
      id,
      user.id,
      date,
      calc.toStoredIso(date, inHm),
      calc.toStoredIso(date, outHm),
      540,
      'ONLINE',
      0,
      0
    );
  return id;
}

async function addSchedule(user) {
  await t.insertSchedule(user, { year: 2026, month: 12, days: [], status: 'APPROVED' });
}

// 另建一個部門的人（設 09:00 規則與 12 月核准空排休），不打卡
async function addDept(dept, n, role = 'EMPLOYEE') {
  addRule(dept);
  const list = [];
  for (let i = 0; i < n; i++) {
    const u = await t.makeUser({
      role,
      department: dept,
      name: `${dept}${i + 1}`,
      createdAt: CREATED,
    });
    await addSchedule(u);
    list.push(u);
  }
  return list;
}

beforeEach(async () => {
  nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
  for (const tbl of ['attendance_records', 'system_logs', 'leave_requests', 'schedules', 'users']) {
    raw.prepare(`DELETE FROM ${tbl}`).run();
  }
  raw.prepare('DROP TABLE IF EXISTS attendance_shift_rules').run();
  raw.exec(schema.CREATE_SHIFT_RULES_SQL);
  punchFixStore.ensureTables(t.db);
  raw.prepare('DELETE FROM attendance_fix_requests').run();
  raw.prepare('DELETE FROM attendance_fix_prompts').run();
  raw.exec(schema.CREATE_ABSENCE_REPLIES_SQL);
  raw.prepare('DELETE FROM attendance_absence_replies').run();
  for (const d of ['A', 'B', 'M']) addRule(d);

  const mk = (role, department, name) => t.makeUser({ role, department, name, createdAt: CREATED });
  U = {
    supA: await mk('SUPERVISOR', 'A', '主管A'),
    wA: await mk('EMPLOYEE', 'A', '全勤A'),
    empA: await mk('EMPLOYEE', 'A', '員工A'),
    supA2: await mk('SUPERVISOR', 'A', '主管A二'),
    wB: await mk('EMPLOYEE', 'B', '全勤B'),
    empB: await mk('EMPLOYEE', 'B', '員工B'),
    mgr: await mk('MANAGER', 'M', '經理'),
    boss: await mk('BOSS', 'M', '老闆'),
    mgr2: await mk('MANAGER', 'M', '經理二'),
  };
  for (const u of Object.values(U)) await addSchedule(u);
  for (const u of [U.supA, U.wA, U.wB, U.mgr, U.boss]) {
    for (const d of ALL_DAYS) insertRecord(u, d);
  }
  t.setWsServer({ broadcastToAll: () => {} });
});
afterEach(() => {
  delete process.env.ABSENT_REMINDER;
  t.setWsServer(null);
  nowSpy.mockRestore();
  jest.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
const call = (who, method, p, body) => t.api(method, `/api/attendance${p}`, who && who.token, body);
const flat = (r) => ({ status: r.status, ...(r.body || {}) });
const mine = async (who) => flat(await call(who, 'GET', '/fixes/mine'));
const today = (who, qs = '') => call(who, 'GET', `/today${qs}`);
const replyAbsent = (who, body) => call(who, 'POST', '/fixes/absent-reply', body);
const submitDay = async (who, date) =>
  flat(
    await call(who, 'POST', '/fixes', {
      kind: 'FULL_DAY',
      date,
      clockIn: '09:00',
      clockOut: '18:00',
      reason: '忘記打卡',
    })
  );
const withdraw = (who, request) =>
  call(who, 'POST', `/fixes/${request.id}/withdraw`, { version: request.version });
const manualFullDay = (actor, target, date) =>
  call(actor, 'POST', '/manual', {
    userId: target.id,
    date,
    clockIn: '09:00',
    clockOut: '18:00',
    reason: '補登',
  });
const listFor = (who) => absentStore.listAbsentDays(t.db, { userIds: [who.id], nowMs: NOW });
const statusOn = async (who, date) => {
  const hit = listFor(who).find((x) => x.date === date);
  return hit ? hit.status : null;
};
const replyRows = () =>
  raw.prepare('SELECT * FROM attendance_absence_replies ORDER BY user_id, date').all();
const recordCount = () => raw.prepare('SELECT COUNT(*) n FROM attendance_records').get().n;
const logCount = () =>
  raw.prepare("SELECT COUNT(*) n FROM system_logs WHERE action = 'ATTENDANCE_ABSENCE_REPLY'").get()
    .n;
const idsOf = (rows) => [...new Set(rows.map((x) => x.userId))].sort();
const sortedIds = (...users) => users.map((u) => u.id).sort();

// ---------------------------------------------------------------------------
describe('mine.absent 與狀態', () => {
  test('mine.absent 只含本人 WAITING，舊的在前；全勤的人是空陣列', async () => {
    expect((await mine(U.empA)).absent).toEqual(ALL_DAYS);
    expect((await mine(U.wA)).absent).toEqual([]);
  });

  test('申請 → 撤回：狀態與 mine.absent 跟著變', async () => {
    expect((await mine(U.empA)).absent).toContain('2026-12-14');
    const r = await submitDay(U.empA, '2026-12-14');
    expect((await mine(U.empA)).absent).not.toContain('2026-12-14');
    expect(await statusOn(U.empA, '2026-12-14')).toBe('REQUESTED');
    await withdraw(U.empA, r.request);
    expect((await mine(U.empA)).absent).toContain('2026-12-14');
  });

  test('退回後 REJECTED，不在 mine.absent', async () => {
    const r = await submitDay(U.empA, DAY14);
    const rej = await call(U.supA, 'POST', `/fixes/${r.request.id}/reject`, {
      version: r.request.version,
      reason: '時間不符',
    });
    expect(rej.status).toBe(200);
    expect(await statusOn(U.empA, DAY14)).toBe('REJECTED');
    expect((await mine(U.empA)).absent).not.toContain(DAY14);
  });

  test('回覆後 NOT_MISSED，attendance_records 筆數不變，有一筆 ATTENDANCE_ABSENCE_REPLY', async () => {
    const before = recordCount();
    const r = await replyAbsent(U.empA, { date: DAY14, reply: 'OTHER', note: '  去外縣市支援  ' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true });
    expect(await statusOn(U.empA, DAY14)).toBe('NOT_MISSED');
    expect(listFor(U.empA).find((x) => x.date === DAY14)).toMatchObject({
      reply: 'OTHER',
      note: '去外縣市支援',
    });
    expect((await mine(U.empA)).absent).not.toContain(DAY14);
    expect(recordCount()).toBe(before);
    expect(logCount()).toBe(1);
    const log = raw
      .prepare("SELECT * FROM system_logs WHERE action = 'ATTENDANCE_ABSENCE_REPLY'")
      .get();
    expect(JSON.parse(log.details)).toMatchObject({
      date: DAY14,
      reply: 'OTHER',
      note: '去外縣市支援',
    });
  });

  test('LEAVE、OFF 的 note 存 NULL', async () => {
    await replyAbsent(U.empA, { date: DAY14, reply: 'LEAVE', note: '亂寫的' });
    expect(replyRows()[0]).toMatchObject({
      user_id: U.empA.id,
      date: DAY14,
      reply: 'LEAVE',
      note: null,
    });
  });

  test('回覆後送申請是 REQUESTED，撤回後回到 NOT_MISSED', async () => {
    await replyAbsent(U.empA, { date: DAY14, reply: 'LEAVE' });
    expect(await statusOn(U.empA, DAY14)).toBe('NOT_MISSED');
    const r = await submitDay(U.empA, DAY14);
    expect(r.status).toBe(200);
    expect(await statusOn(U.empA, DAY14)).toBe('REQUESTED');
    await withdraw(U.empA, r.request);
    expect(await statusOn(U.empA, DAY14)).toBe('NOT_MISSED');
  });
});

describe('POST /fixes/absent-reply', () => {
  test('重複回覆 200，保留第一次的 reply', async () => {
    expect((await replyAbsent(U.empA, { date: DAY14, reply: 'LEAVE' })).status).toBe(200);
    expect((await replyAbsent(U.empA, { date: DAY14, reply: 'OFF' })).status).toBe(200);
    expect(replyRows()).toHaveLength(1);
    expect(replyRows()[0].reply).toBe('LEAVE');
    expect(logCount()).toBe(1);
  });

  test('主管先直接補登，員工再回覆：409 且不寫入', async () => {
    await manualFullDay(U.boss, U.empA, '2026-12-14'); // 既有 POST /manual
    const r = await replyAbsent(U.empA, { date: '2026-12-14', reply: 'LEAVE' });
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('這一天已經不需要回覆，請重新整理');
    expect(raw.prepare('SELECT COUNT(*) n FROM attendance_absence_replies').get().n).toBe(0);
  });

  test('今天、15 天前、排休日 → 409', async () => {
    raw.prepare("UPDATE schedules SET selected_days = '[10]' WHERE user_id = ?").run(U.empA.id);
    for (const date of ['2026-12-15', '2026-11-30', '2026-12-10']) {
      const r = await replyAbsent(U.empA, { date, reply: 'LEAVE' });
      expect(r.status).toBe(409);
      expect(r.body.error).toBe(MSG_STALE);
    }
    expect(replyRows()).toHaveLength(0);
  });

  test('reply 不合法、OTHER 沒寫原因、201 字、日期 2026-02-30 → 400 與各自的訊息', async () => {
    const cases = [
      [{ date: DAY14, reply: 'XX' }, '請選擇原因'],
      [{ date: DAY14 }, '請選擇原因'],
      [{ date: DAY14, reply: 'OTHER' }, '請寫下原因'],
      [{ date: DAY14, reply: 'OTHER', note: '   ' }, '請寫下原因'],
      [{ date: DAY14, reply: 'OTHER', note: 'x'.repeat(201) }, '原因最多 200 字'],
      [{ date: '2026-02-30', reply: 'LEAVE' }, '日期不正確'],
      [{ reply: 'LEAVE' }, '日期不正確'],
    ];
    for (const [body, msg] of cases) {
      const r = await replyAbsent(U.empA, body);
      expect([r.status, r.body.error]).toEqual([400, msg]);
    }
    // 剛好 200 字可以
    expect(
      (await replyAbsent(U.empA, { date: DAY14, reply: 'OTHER', note: 'x'.repeat(200) })).status
    ).toBe(200);
    expect(replyRows()).toHaveLength(1);
  });

  test('body 帶別人的 userId：仍只寫自己的', async () => {
    const r = await replyAbsent(U.empA, {
      date: DAY14,
      reply: 'LEAVE',
      userId: U.empB.id,
      user_id: U.empB.id,
    });
    expect(r.status).toBe(200);
    const rows = replyRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe(U.empA.id);
  });

  test('回覆時查詢丟例外 → 503「暫時無法回覆，請稍後再試」', async () => {
    await mine(U.empA); // 讓連線先標記為已建表
    raw.prepare('DROP TABLE attendance_absence_replies').run();
    try {
      const r = await replyAbsent(U.empA, { date: DAY14, reply: 'LEAVE' });
      expect(r.status).toBe(503);
      expect(r.body.error).toBe(MSG_UNAVAILABLE);
    } finally {
      raw.exec(schema.CREATE_ABSENCE_REPLIES_SQL);
    }
  });

  test('回覆表壞掉：第一期照常', async () => {
    await mine(U.empA); // 讓連線先標記為已建表
    raw.prepare('DROP TABLE attendance_absence_replies').run();
    try {
      const m = await mine(U.empA);
      expect(m.status).toBe(200);
      expect(m.absent).toEqual([]);
      expect((await submitDay(U.empA, '2026-12-13')).status).toBe(200);
      const td = await today(U.boss);
      expect(td.status).toBe(200);
      expect('absentDays' in td.body).toBe(false);
      expect(td.body.rows.length).toBeGreaterThan(0);
    } finally {
      raw.exec(schema.CREATE_ABSENCE_REPLIES_SQL);
    }
  });
});

describe('GET /today 的 absentDays', () => {
  test('主管只看到同部門一般員工；經理看不到經理與老闆；老闆看到全部；員工 403', async () => {
    const sup = await today(U.supA);
    expect(sup.status).toBe(200);
    expect(idsOf(sup.body.absentDays)).toEqual(sortedIds(U.empA));
    expect(idsOf((await today(U.mgr)).body.absentDays)).toEqual(sortedIds(U.empA, U.supA2, U.empB));
    expect(idsOf((await today(U.boss)).body.absentDays)).toEqual(
      sortedIds(U.empA, U.supA2, U.empB, U.mgr2)
    );
    expect((await today(U.empA)).status).toBe(403);
  });

  test('欄位形狀、daysAgo、沒有資料時是 []', async () => {
    const td = await today(U.boss);
    expect(td.body.absentDays).toHaveLength(56);
    expect(td.body.absentDays.find((x) => x.userId === U.empA.id && x.date === DAY14)).toEqual({
      userId: U.empA.id,
      name: '員工A',
      department: 'A',
      date: DAY14,
      daysAgo: 1,
      status: 'WAITING',
      reply: null,
      note: null,
    });
    raw
      .prepare('DELETE FROM users WHERE id IN (?, ?, ?, ?)')
      .run(U.empA.id, U.supA2.id, U.empB.id, U.mgr2.id);
    expect((await today(U.boss)).body.absentDays).toEqual([]);
  });

  test('?department=B 只回 B', async () => {
    const r = await today(U.boss, '?department=B');
    expect(idsOf(r.body.absentDays)).toEqual(sortedIds(U.empB));
  });

  test('?department=B 時，休息日保險仍用全公司人數', async () => {
    await addDept('C', 1);
    await addDept('D', 1);
    raw.prepare('DELETE FROM attendance_records WHERE date = ?').run(DAY14);
    const r = await today(U.boss, '?department=B');
    const days = r.body.absentDays.filter((x) => x.userId === U.empB.id).map((x) => x.date);
    expect(days).not.toContain(DAY14);
    expect(days).toContain('2026-12-13');
  });

  test('休息日當天已有回覆：該日不出現在 absentDays，回覆仍在資料表', async () => {
    expect((await replyAbsent(U.empA, { date: DAY14, reply: 'LEAVE' })).status).toBe(200);
    raw.prepare('DELETE FROM attendance_records WHERE date = ?').run(DAY14);
    const r = await today(U.boss);
    expect(r.body.absentDays.filter((x) => x.date === DAY14)).toEqual([]);
    expect(replyRows()).toHaveLength(1);
  });

  test('已申請補登的人仍算應到', async () => {
    const [c1, c2, c3] = await addDept('C', 3);
    expect((await submitDay(c1, DAY14)).status).toBe(200);
    expect((await submitDay(c2, DAY14)).status).toBe(200);
    const r = await today(U.boss);
    expect(r.body.absentDays.filter((x) => x.userId === c3.id && x.date === DAY14)).toEqual([]);
  });

  test('主管補登會讓休息日變成要問', async () => {
    const [c1, c2, c3] = await addDept('C', 3);
    expect((await submitDay(c2, DAY14)).status).toBe(200);
    expect((await manualFullDay(U.boss, c1, DAY14)).status).toBe(200);
    const r = await today(U.boss);
    const of = (u) => r.body.absentDays.find((x) => x.userId === u.id && x.date === DAY14);
    expect(of(c3)).toMatchObject({ status: 'WAITING' });
    expect(of(c2)).toMatchObject({ status: 'REQUESTED' });
    expect(of(c1)).toBeUndefined();
  });
});

describe('開關 ABSENT_REMINDER', () => {
  test('ABSENT_REMINDER=off：absent 與 absentDays 都是 []，回覆 409；設 2026-12-10：最早是 12/10；設亂字串：照常 14 天', async () => {
    process.env.ABSENT_REMINDER = 'off';
    expect((await mine(U.empA)).absent).toEqual([]);
    expect((await today(U.boss)).body.absentDays).toEqual([]);
    expect((await replyAbsent(U.empA, { date: DAY14, reply: 'LEAVE' })).status).toBe(409);
    expect(replyRows()).toHaveLength(0);

    process.env.ABSENT_REMINDER = '2026-12-10';
    const from = await mine(U.empA);
    expect(from.absent[0]).toBe('2026-12-10');
    expect(from.absent).toHaveLength(5);
    const dates = (await today(U.boss)).body.absentDays.map((x) => x.date).sort();
    expect(dates[0]).toBe('2026-12-10');
    expect((await replyAbsent(U.empA, { date: '2026-12-09', reply: 'LEAVE' })).status).toBe(409);

    for (const v of ['', 'abc', '2026-02-30']) {
      process.env.ABSENT_REMINDER = v;
      expect((await mine(U.empA)).absent).toHaveLength(14);
    }
  });
});

describe('開關 ABSENT_REMINDER 容許大小寫與空白', () => {
  afterEach(() => {
    delete process.env.ABSENT_REMINDER;
    jest.restoreAllMocks();
  });
  test('OFF、前後有空白的 off 都是關閉', async () => {
    for (const v of ['OFF', ' off ', 'Off\n']) {
      process.env.ABSENT_REMINDER = v;
      expect((await mine(U.empA)).absent).toEqual([]);
    }
  });
  test('起算日前後有空白仍有效', async () => {
    process.env.ABSENT_REMINDER = '2026-12-13 ';
    const m = await mine(U.empA);
    expect(m.absent[0]).toBe('2026-12-13');
  });
  test('空字串照常；不認得的值照常提醒，且同一個值只警告一次、文字含收到的值', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.ABSENT_REMINDER = '';
    expect((await mine(U.empA)).absent).toHaveLength(14);
    expect(warn).not.toHaveBeenCalled();
    process.env.ABSENT_REMINDER = '2026/12/13';
    expect((await mine(U.empA)).absent).toHaveLength(14);
    expect((await mine(U.empA)).absent).toHaveLength(14);
    expect((await today(U.boss)).body.absentDays.length).toBeGreaterThan(0);
    const msgs = warn.mock.calls.map((c) => c.join(' ')).filter((s) => s.includes('2026/12/13'));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('ABSENT_REMINDER');
    expect(msgs[0]).toContain('off');
    expect(msgs[0]).toContain('YYYY-MM-DD');
  });
});

describe('查詢次數', () => {
  test('查詢次數不隨人數增加', async () => {
    listFor(U.empA); // 先讓連線標記為已建表
    const count = () => {
      const spy = jest.spyOn(raw, 'prepare');
      absentStore.listAbsentDays(t.db, { nowMs: NOW });
      const n = spy.mock.calls.length;
      spy.mockRestore();
      return n;
    };
    const small = count();
    for (let i = 0; i < 18; i++) {
      const u = await t.makeUser({
        role: 'EMPLOYEE',
        department: 'A',
        name: `多餘${i}`,
        createdAt: CREATED,
      });
      await addSchedule(u);
    }
    expect(raw.prepare('SELECT COUNT(*) n FROM users').get().n).toBeGreaterThanOrEqual(27);
    expect(count()).toBe(small);
    expect(small).toBeGreaterThan(0);
  });
});

describe('migration', () => {
  test('migration up 跑兩次不出錯；第一期 migration 已跑過的庫再跑這支，表存在；down 的 dropTableIfExists 收到這張表', async () => {
    const db = new Database(':memory:');
    const knex = { raw: async (sql) => db.exec(sql) };
    await replyMigration.up(knex);
    await replyMigration.up(knex);
    const names = () =>
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((r) => r.name);
    expect(names()).toContain('attendance_absence_replies');

    const db2 = new Database(':memory:');
    const knex2 = { raw: async (sql) => db2.exec(sql) };
    await fixMigration.up(knex2);
    await replyMigration.up(knex2);
    const names2 = db2
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((r) => r.name);
    expect(names2).toEqual(
      expect.arrayContaining(['attendance_fix_requests', 'attendance_absence_replies'])
    );

    const drop = jest.fn(async () => {});
    await replyMigration.down({ schema: { dropTableIfExists: drop } });
    expect(drop.mock.calls).toEqual([['attendance_absence_replies']]);
    db.close();
    db2.close();
  });

  test('migration 與 ensureReplyTable 建出相同結構', () => {
    const a = new Database(':memory:');
    const b = new Database(':memory:');
    absentStore.ensureReplyTable(a);
    b.exec(schema.CREATE_ABSENCE_REPLIES_SQL);
    const dump = (d) => d.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY name').all();
    expect(dump(a)).toEqual(dump(b));
    a.close();
    b.close();
  });
});

describe('預覽腳本', () => {
  test('預覽腳本：對這份測試資料印出會被問 4 人、56 天，前 5 個日期各 4 人；輸出不含任何姓名；資料庫檔雜湊不變', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'absent-preview-'));
    const file = path.join(dir, 'copy.db');
    try {
      await raw.backup(file);
      const hash = () => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      const before = hash();
      const script = path.join(__dirname, '..', 'scripts', 'absent-day-preview.mjs');
      const run = spawnSync(process.execPath, [script, file, `--now=${NOW_ISO}`], {
        encoding: 'utf8',
        cwd: path.join(__dirname, '..'),
      });
      expect(run.status).toBe(0);
      const out = run.stdout;
      expect(out).toMatch(/應到條件齊全的人數[:：]\s*9\b/);
      expect(out).toMatch(/會被問的人數[:：]\s*4\b/);
      expect(out).toMatch(/總天數[:：]\s*56\b/);
      expect(out).toMatch(/缺上班時間的部門數[:：]\s*0\b/);
      expect(out).toMatch(/當月缺核准排休表的人數[:：]\s*0\b/);
      expect(out).toMatch(/14 天[:：]\s*4 人/);
      const top = ALL_DAYS.slice(-5).reverse(); // 人數相同時日期新的在前
      const lines = out.split(/\r?\n/);
      const at = (d) => lines.findIndex((l) => l.includes(d) && /4\s*人/.test(l));
      const idx = top.map(at);
      expect(idx.every((i) => i >= 0)).toBe(true);
      expect([...idx].sort((x, y) => x - y)).toEqual(idx);
      expect(out).not.toContain('2026-12-09');
      for (const u of Object.values(U)) expect(out).not.toContain(u.name);
      expect(hash()).toBe(before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
describe('不用設時間（標記列 start_time=空字串）與沒設一致', () => {
  test('整天沒打卡清單：標記 B 與刪掉 B 的規則，結果以 toEqual 相同', async () => {
    raw.prepare("DELETE FROM attendance_shift_rules WHERE department_id = 'B'").run();
    const unset = {
      all: absentStore.listAbsentDays(t.db, { nowMs: NOW }),
      b: listFor(U.empB),
      a: listFor(U.empA),
    };
    raw
      .prepare(
        "INSERT INTO attendance_shift_rules (department_id, start_time, grace_minutes) VALUES ('B', '', 0)"
      )
      .run();
    const marked = {
      all: absentStore.listAbsentDays(t.db, { nowMs: NOW }),
      b: listFor(U.empB),
      a: listFor(U.empA),
    };
    expect(marked).toEqual(unset);
    // 不是兩邊同為空的假通過：A 部門仍有規則，empA 整天沒打卡要列出
    expect(marked.a.length).toBeGreaterThan(0);
  });
});
