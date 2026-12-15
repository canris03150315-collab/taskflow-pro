/**
 * AI 助手／service-api／super-ai 三條補登改走共用的 createManual（計畫 4.6），
 * 以及 service-api 的今日出勤摘要（today）與警示人數。
 * 只用本機暫存資料庫。
 */
const { createTestApp, addDays, taipeiToday } = require('./helpers/testApp');
const store = require('../dist/utils/attendance-store');

process.env.SERVICE_TOKEN = 'test-service-token';
const SERVICE = { raw: 'ServiceToken test-service-token' };

let t;
let U;
const T = taipeiToday();
const day = addDays(T, -2);
let pendingSeq = 0;

beforeAll(async () => {
  t = await createTestApp({
    mount: (app) => {
      app.use('/api/ai-assistant', require('../dist/routes/ai-assistant'));
      app.use('/api/service', require('../dist/routes/service-api'));
      app.use('/api/central/super-ai', require('../dist/routes/central/super-ai'));
    },
  });
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  t.db.db.prepare('DELETE FROM attendance_records').run();
  t.db.db.prepare('DELETE FROM system_logs').run();
  t.db.db.prepare('DELETE FROM users').run();
  U = {
    boss: await t.makeUser({ role: 'BOSS', department: 'Management', name: '老闆' }),
    mgr: await t.makeUser({ role: 'MANAGER', department: 'Management', name: '經理' }),
    supA: await t.makeUser({ role: 'SUPERVISOR', department: 'A', name: '主管甲' }),
    emp: await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: '王小明' }),
    empB: await t.makeUser({ role: 'EMPLOYEE', department: 'B', name: '李大華' }),
  };
});

const recs = (user) => t.dbAll('SELECT * FROM attendance_records WHERE user_id = ?', [user.id]);
const logs = () => t.dbAll("SELECT * FROM system_logs WHERE action LIKE 'ATTENDANCE%'");

// 三條路徑的共同呼叫：回 { success, message }
const paths = {
  'AI 助手 /confirm': async (user, params) => {
    await t.api('POST', '/api/ai-assistant/confirm', user.token, { pendingActionId: 'init' }); // 先讓資料表建立
    const id = `pa-${++pendingSeq}`;
    t.db.db
      .prepare(
        'INSERT INTO ai_pending_actions (id,user_id,actions,status,created_at,expires_at) VALUES (?,?,?,?,?,?)'
      )
      .run(
        id,
        user.id,
        JSON.stringify([{ action: 'MANUAL_ATTENDANCE', params, description: '補登' }]),
        'pending',
        new Date().toISOString(),
        new Date(Date.now() + 3600e3).toISOString()
      );
    const r = await t.api('POST', '/api/ai-assistant/confirm', user.token, { pendingActionId: id });
    return r.body.results[0];
  },
  'super-ai /confirm': async (user, params) => {
    await t.api('POST', '/api/central/super-ai/confirm', user.token, { pendingActionId: 'init' });
    const id = `pb-${++pendingSeq}`;
    t.db.db
      .prepare(
        'INSERT INTO ai_pending_actions (id,user_id,actions,status,created_at,expires_at) VALUES (?,?,?,?,?,?)'
      )
      .run(
        id,
        user.id,
        JSON.stringify([
          { action: 'MANUAL_ATTENDANCE', params, company: 'local', description: '補登' },
        ]),
        'pending',
        new Date().toISOString(),
        new Date(Date.now() + 3600e3).toISOString()
      );
    const r = await t.api('POST', '/api/central/super-ai/confirm', user.token, {
      pendingActionId: id,
    });
    return r.body.results[0];
  },
  'service-api /execute': async (_user, params) => {
    const r = await t.api('POST', '/api/service/execute', SERVICE, {
      action: 'MANUAL_ATTENDANCE',
      params,
    });
    return r.body.result || r.body;
  },
};

describe.each(Object.keys(paths))('%s：MANUAL_ATTENDANCE', (name) => {
  const run = paths[name];
  const good = (extra = {}) => ({
    userName: '王小明',
    date: day,
    clockIn: '09:00',
    clockOut: '18:00',
    ...extra,
  });

  test('成功：寫入既有欄位（沒有 notes 欄位的問題）、is_manual=1、工時 540、寫稽核', async () => {
    const r = await run(U.boss, good());
    expect(r.success).toBe(true);
    const rows = recs(U.emp);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      date: day,
      clock_in: `${day}T01:00:00.000Z`,
      clock_out: `${day}T10:00:00.000Z`,
      duration_minutes: 540,
      status: 'OFFLINE',
      is_manual: 1,
    });
    expect(rows[0].manual_by).toBeTruthy();
    expect(logs()).toHaveLength(1);
  });

  test('缺上班或下班時間 → 失敗「請提供上下班時間」，不捏造 09:00／18:00，沒有寫入', async () => {
    for (const p of [
      good({ clockIn: undefined }),
      good({ clockOut: undefined }),
      good({ clockIn: '', clockOut: '' }),
    ]) {
      const r = await run(U.boss, p);
      expect(r.success).toBe(false);
      expect(r.message).toBe('請提供上下班時間');
    }
    expect(recs(U.emp)).toHaveLength(0);
  });

  test('時間格式錯、下班早於上班、日期格式錯、未來日期 → 失敗，沒有寫入', async () => {
    for (const p of [
      good({ clockIn: '9點' }),
      good({ clockIn: '18:00', clockOut: '09:00' }),
      good({ date: '2026/12/01' }),
      good({ date: '2026-02-31' }),
      good({ date: addDays(T, 3) }),
    ]) {
      expect((await run(U.boss, p)).success).toBe(false);
    }
    expect(recs(U.emp)).toHaveLength(0);
  });

  test('對象只認姓名完全相同且唯一：模糊比對到、找不到、同名多人都失敗', async () => {
    const fuzzy = await run(U.boss, good({ userName: '小明' }));
    expect(fuzzy.success).toBe(false);
    expect(fuzzy.message).toMatch(/全名/);
    expect((await run(U.boss, good({ userName: '不存在的人' }))).message).toMatch(/找不到/);
    await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: '王小明' });
    const dup = await run(U.boss, good());
    expect(dup.success).toBe(false);
    expect(dup.message).toMatch(/同名/);
    expect(t.dbAll('SELECT * FROM attendance_records')).toHaveLength(0);
  });

  test('當天已有完整紀錄 → 失敗；有未簽退／待補登的那筆 → 轉補登（不新增第二筆）', async () => {
    const ci = `${day}T01:00:00.000Z`;
    t.db.db
      .prepare(
        "INSERT INTO attendance_records (id,user_id,date,clock_in,clock_out,duration_minutes,status,clockout_missing) VALUES ('p1',?,?,?,?,0,'OFFLINE',1)"
      )
      .run(U.emp.id, day, ci, ci);
    const r = await run(U.boss, good());
    expect(r.success).toBe(true);
    const rows = recs(U.emp);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'p1',
      clock_in: ci,
      clock_out: `${day}T10:00:00.000Z`,
      clockout_missing: 0,
      is_manual: 1,
    });
    const again = await run(U.boss, good());
    expect(again.success).toBe(false);
    expect(again.message).toMatch(/已有完整/);
  });

  test('資料庫寫入失敗 → 回報失敗（不再謊報成功）、不拋出', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    t.db.db
      .prepare(
        "CREATE TRIGGER boom BEFORE INSERT ON attendance_records BEGIN SELECT RAISE(ABORT, 'boom'); END"
      )
      .run();
    try {
      const r = await run(U.boss, good());
      expect(r.success).toBe(false);
      expect(recs(U.emp)).toHaveLength(0);
    } finally {
      t.db.db.prepare('DROP TRIGGER boom').run();
      errSpy.mockRestore();
    }
  });
});

describe('權限（AI 助手路徑；service 的虛擬老闆不受限）', () => {
  const run = paths['AI 助手 /confirm'];
  const p = (userName) => ({ userName, date: day, clockIn: '09:00', clockOut: '18:00' });

  test('SUPERVISOR 只能補同部門一般員工：其他部門失敗、補自己失敗、補同部門員工成功', async () => {
    expect((await run(U.supA, p('李大華'))).success).toBe(false);
    expect((await run(U.supA, p('主管甲'))).success).toBe(false);
    expect((await run(U.supA, p('王小明'))).success).toBe(true);
    expect(recs(U.empB)).toHaveLength(0);
    expect(recs(U.supA)).toHaveLength(0);
  });

  test('MANAGER、BOSS 可以補任何人（含主管）', async () => {
    expect((await run(U.mgr, p('李大華'))).success).toBe(true);
    expect((await run(U.boss, p('主管甲'))).success).toBe(true);
  });

  test('service-api 的虛擬老闆可以補任何部門；manual_by=service-boss', async () => {
    const r = await paths['service-api /execute'](null, p('李大華'));
    expect(r.success).toBe(true);
    expect(recs(U.empB)[0].manual_by).toBe('service-boss');
  });

  test('AI 補登 createManual：經理補自己 → success false「不能處理自己的打卡紀錄」；補老闆 → 請由老闆處理', () => {
    const base = { date: day, clockIn: '09:00', clockOut: '18:00', actor: U.mgr };
    const self = store.createManual(t.db, { ...base, userName: '經理' });
    expect(self.success).toBe(false);
    expect(self.message).toBe('不能處理自己的打卡紀錄');
    const boss = store.createManual(t.db, { ...base, userName: '老闆' });
    expect(boss.success).toBe(false);
    expect(boss.message).toBe('請由老闆處理');
  });

  test('EMPLOYEE 呼叫 createManual 本身也被拒（縱深防禦）', () => {
    const r = store.createManual(t.db, {
      userName: '李大華',
      date: day,
      clockIn: '09:00',
      clockOut: '18:00',
      actor: U.emp,
    });
    expect(r.success).toBe(false);
  });
});

describe('createManual（可注入現在時間）', () => {
  test('沒給日期＝今天（營業日）；下班晚於現在失敗、不晚於現在成功', () => {
    const now = Date.parse(`${T}T10:00:00+08:00`);
    const late = store.createManual(t.db, {
      userName: '王小明',
      clockIn: '09:00',
      clockOut: '11:00',
      actor: U.boss,
      nowMs: now,
    });
    expect(late.success).toBe(false);
    const ok = store.createManual(t.db, {
      userName: '王小明',
      clockIn: '08:00',
      clockOut: '10:00',
      actor: U.boss,
      nowMs: now,
    });
    expect(ok.success).toBe(true);
    expect(recs(U.emp)[0].date).toBe(T);
  });

  test('是同步函式；單位數小時（9:00）可接受', () => {
    const r = store.createManual(t.db, {
      userName: '王小明',
      date: day,
      clockIn: '9:00',
      clockOut: '18:00',
      actor: U.boss,
    });
    expect(typeof r.then).not.toBe('function');
    expect(r.success).toBe(true);
    expect(recs(U.emp)[0].duration_minutes).toBe(540);
  });

  test('稽核寫入失敗不影響補登成功', () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    t.db.db.prepare('ALTER TABLE system_logs RENAME TO system_logs_off').run();
    try {
      const r = store.createManual(t.db, {
        userName: '王小明',
        date: day,
        clockIn: '09:00',
        clockOut: '18:00',
        actor: U.boss,
      });
      expect(r.success).toBe(true);
      expect(recs(U.emp)).toHaveLength(1);
    } finally {
      t.db.db.prepare('ALTER TABLE system_logs_off RENAME TO system_logs').run();
      errSpy.mockRestore();
    }
  });
});

describe('service-api 出勤摘要', () => {
  const punch = (user, date = T, n = 1) => {
    for (let i = 0; i < n; i++) {
      t.db.db
        .prepare(
          "INSERT INTO attendance_records (id,user_id,date,clock_in,status) VALUES (?,?,?,?,'ONLINE')"
        )
        .run(`s-${user.id}-${date}-${i}-${Math.random()}`, user.id, date, new Date().toISOString());
    }
  };

  test('/context：既有鍵不變，新增 today:{total,present,rate}；母集＝在職且非免打卡，present 不重複人數', async () => {
    const inactive = await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: '停用者' });
    await t.deactivate(inactive.id);
    const exempt = await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: '免打卡者' });
    t.db.db.prepare('UPDATE users SET exclude_from_attendance = 1 WHERE id = ?').run(exempt.id);
    punch(U.emp, T, 3); // 同一人三筆只算一人
    punch(U.empB);
    punch(inactive); // 停用者不算
    punch(exempt); // 免打卡者不算
    const r = await t.api('GET', '/api/service/context', SERVICE);
    expect(r.status).toBe(200);
    const s = r.body.attendanceSummary;
    expect(Object.keys(s)).toEqual(
      expect.arrayContaining([
        'last7Days',
        'todayPresent',
        'totalUsers',
        'eligibleUsers',
        'exemptUsers',
        'today',
      ])
    );
    expect(s.totalUsers).toBe(7);
    expect(s.today).toEqual({ total: 5, present: 2, rate: 40 });
  });

  test('rate 取一位小數（0–100）；沒有人時為 0', async () => {
    t.db.db.prepare('DELETE FROM users').run();
    const none = await t.api('GET', '/api/service/context', SERVICE);
    expect(none.body.attendanceSummary.today).toEqual({ total: 0, present: 0, rate: 0 });
    const a = await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: 'a' });
    await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: 'b' });
    await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: 'c' });
    punch(a);
    const r = await t.api('GET', '/api/service/context', SERVICE);
    expect(r.body.attendanceSummary.today).toEqual({ total: 3, present: 1, rate: 33.3 });
  });

  test('/alerts：出勤人數不重複、只算母集、缺勤不為負', async () => {
    const inactive = await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: '停用者' });
    await t.deactivate(inactive.id);
    punch(U.emp, T, 4);
    punch(inactive, T, 2);
    const r = await t.api('GET', '/api/service/alerts', SERVICE);
    expect(r.status).toBe(200);
    expect(r.body.attendanceToday).toEqual({ total: 5, present: 1, absent: 4 });
    // 多筆紀錄的人比母集多（母集外的人也打卡）時，缺勤仍不為負
    t.db.db.prepare('DELETE FROM users WHERE id <> ?').run(U.emp.id);
    punch(U.emp, T, 2);
    const r2 = await t.api('GET', '/api/service/alerts', SERVICE);
    expect(r2.body.attendanceToday).toEqual({ total: 1, present: 1, absent: 0 });
  });
});
