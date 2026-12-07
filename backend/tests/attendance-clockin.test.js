/**
 * 員工打卡（計畫 4.7）：clock-in 冪等、forgotPrevious（同步交易＋ATTENDANCE_SELF_FLAG 稽核）、
 * PATCH /:id/location、GET /status。只用本機暫存資料庫。
 */
const { createTestApp, addDays, taipeiToday } = require('./helpers/testApp');
const { attendanceRoutes } = require('../dist/routes/attendance');

let t;
let U;
const T = taipeiToday();
const H = 3600 * 1000;
const MIN = 60 * 1000;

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
  t.db.db.prepare('DELETE FROM attendance_records').run();
  t.db.db.prepare('DELETE FROM system_logs').run();
  t.db.db.prepare('DELETE FROM users').run();
  U = {
    emp: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    emp2: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    boss: await t.makeUser({ role: 'BOSS', department: 'Management' }),
  };
});

let seq = 0;
function insertRecord(user, o = {}) {
  const id = `rec-${++seq}-${Math.random().toString(36).slice(2, 6)}`;
  t.db.db
    .prepare(
      `INSERT INTO attendance_records (id,user_id,date,clock_in,clock_out,duration_minutes,status,clockout_missing,location_lat,location_lng,location_address)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      id,
      user.id,
      o.date || T,
      o.clock_in,
      o.clock_out === undefined ? null : o.clock_out,
      o.duration_minutes === undefined ? null : o.duration_minutes,
      o.clock_out ? 'OFFLINE' : 'ONLINE',
      o.clockout_missing ? 1 : 0,
      o.lat === undefined ? null : o.lat,
      o.lng === undefined ? null : o.lng,
      o.address === undefined ? null : o.address
    );
  return id;
}
const rec = (id) => t.dbGet('SELECT * FROM attendance_records WHERE id = ?', [id]);
const recsOf = (u) =>
  t.dbAll('SELECT * FROM attendance_records WHERE user_id = ? ORDER BY clock_in', [u.id]);
const agoIso = (ms) => new Date(Date.now() - ms).toISOString();
const clockIn = (user, body = {}) => t.api('POST', '/api/attendance/clock-in', user.token, body);
const selfFlagLogs = () =>
  t.dbAll("SELECT * FROM system_logs WHERE action = 'ATTENDANCE_SELF_FLAG'");

describe('clock-in 冪等', () => {
  test('連續按兩次：第二次回 200 alreadyClockedIn 與同一筆紀錄，資料庫只有一筆', async () => {
    const a = await clockIn(U.emp);
    expect(a.status).toBe(200);
    expect(a.body.alreadyClockedIn).toBeUndefined();
    const b = await clockIn(U.emp);
    expect(b.status).toBe(200);
    expect(b.body.success).toBe(true);
    expect(b.body.alreadyClockedIn).toBe(true);
    expect(b.body.record.id).toBe(a.body.record.id);
    expect(b.body.record.clock_in).toBe(a.body.record.clock_in);
    expect(recsOf(U.emp)).toHaveLength(1);
  });

  test('同時送出多個請求也只會有一筆未簽退', async () => {
    const rs = await Promise.all([clockIn(U.emp), clockIn(U.emp), clockIn(U.emp)]);
    expect(rs.every((r) => r.status === 200)).toBe(true);
    expect(recsOf(U.emp).filter((r) => r.clock_out === null)).toHaveLength(1);
  });

  test('簽退後同一天可以再上班（現狀保留）', async () => {
    await clockIn(U.emp);
    await t.api('POST', '/api/attendance/clock-out', U.emp.token, {});
    const r = await clockIn(U.emp);
    expect(r.status).toBe(200);
    expect(r.body.alreadyClockedIn).toBeUndefined();
    expect(recsOf(U.emp)).toHaveLength(2);
  });

  test('待補登（超過 13 小時）的舊紀錄不算上班中：先被標記，再開新的一班', async () => {
    const old = insertRecord(U.emp, { clock_in: agoIso(14 * H), date: addDays(T, -1) });
    const r = await clockIn(U.emp);
    expect(r.status).toBe(200);
    expect(r.body.alreadyClockedIn).toBeUndefined();
    expect(rec(old).clockout_missing).toBe(1);
    expect(recsOf(U.emp)).toHaveLength(2);
  });

  test('別人的未簽退紀錄不影響我', async () => {
    insertRecord(U.emp2, { clock_in: agoIso(1 * H) });
    const r = await clockIn(U.emp);
    expect(r.body.alreadyClockedIn).toBeUndefined();
    expect(recsOf(U.emp)).toHaveLength(1);
  });
});

describe('forgotPrevious（上一班忘了打下班）', () => {
  test('有未簽退的上一班：標成待補登（clock_out=clock_in、工時 0、旗標 1）並開新的一班，寫 ATTENDANCE_SELF_FLAG', async () => {
    const ci = agoIso(5 * H);
    const prev = insertRecord(U.emp, { clock_in: ci });
    const r = await clockIn(U.emp, { forgotPrevious: true });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ success: true, forgotPrevious: true, flaggedRecordIds: [prev] });
    const old = rec(prev);
    expect(old).toMatchObject({
      clock_in: ci,
      clock_out: ci,
      duration_minutes: 0,
      clockout_missing: 1,
      status: 'OFFLINE',
    });
    const rows = recsOf(U.emp);
    expect(rows).toHaveLength(2);
    const fresh = rows.find((x) => x.id !== prev);
    expect(fresh.clock_out).toBeNull();
    expect(fresh.id).toBe(r.body.record.id);
    const logs = selfFlagLogs();
    expect(logs).toHaveLength(1);
    expect(logs[0].user_id).toBe(U.emp.id);
    const d = JSON.parse(logs[0].details);
    expect(d).toMatchObject({ userId: U.emp.id, flaggedRecordIds: [prev], newRecordId: fresh.id });
    expect(d.before[0]).toMatchObject({ id: prev, clock_out: null });
  });

  test('這一段不計工時：待補登那筆工時 0，不會被拿來多算', async () => {
    insertRecord(U.emp, { clock_in: agoIso(8 * H) });
    await clockIn(U.emp, { forgotPrevious: true });
    const total = recsOf(U.emp).reduce((n, r) => n + (r.duration_minutes || 0), 0);
    expect(total).toBe(0);
  });

  test('同一天兩頭班（開卡未滿 13 小時）也適用', async () => {
    const prev = insertRecord(U.emp, { clock_in: agoIso(9 * H) });
    const r = await clockIn(U.emp, { forgotPrevious: true });
    expect(r.body.forgotPrevious).toBe(true);
    expect(rec(prev).clockout_missing).toBe(1);
  });

  test('有多筆重複未簽退的舊紀錄：全部標成待補登', async () => {
    const a = insertRecord(U.emp, { clock_in: agoIso(6 * H) });
    const b = insertRecord(U.emp, { clock_in: agoIso(4 * H) });
    const r = await clockIn(U.emp, { forgotPrevious: true });
    expect(r.body.flaggedRecordIds.sort()).toEqual([a, b].sort());
    expect(rec(a).clockout_missing).toBe(1);
    expect(rec(b).clockout_missing).toBe(1);
    expect(recsOf(U.emp).filter((x) => x.clock_out === null)).toHaveLength(1);
  });

  test('沒有未簽退的紀錄時 forgotPrevious 被忽略：照一般上班卡處理、不寫 SELF_FLAG', async () => {
    const r = await clockIn(U.emp, { forgotPrevious: true });
    expect(r.status).toBe(200);
    expect(r.body.forgotPrevious).toBeUndefined();
    expect(recsOf(U.emp)).toHaveLength(1);
    expect(selfFlagLogs()).toHaveLength(0);
  });

  test('已被標記的待補登紀錄不算「未簽退」：forgotPrevious 忽略、開新班', async () => {
    const ci = agoIso(15 * H);
    insertRecord(U.emp, { clock_in: ci, clock_out: ci, duration_minutes: 0, clockout_missing: 1 });
    const r = await clockIn(U.emp, { forgotPrevious: true });
    expect(r.body.forgotPrevious).toBeUndefined();
    expect(selfFlagLogs()).toHaveLength(0);
  });

  test('只認布林 true：字串 "true" 不算，走冪等', async () => {
    const prev = insertRecord(U.emp, { clock_in: agoIso(2 * H) });
    const r = await clockIn(U.emp, { forgotPrevious: 'true' });
    expect(r.body.alreadyClockedIn).toBe(true);
    expect(rec(prev).clockout_missing).toBe(0);
  });

  test('標記沒改到列（別台裝置剛簽退）→ 整個放棄、不開新班、回目前狀態', async () => {
    const prev = insertRecord(U.emp, { clock_in: agoIso(3 * H) });
    t.db.db
      .prepare(
        'CREATE TRIGGER skip_update BEFORE UPDATE ON attendance_records BEGIN SELECT RAISE(IGNORE); END'
      )
      .run();
    try {
      const r = await clockIn(U.emp, { forgotPrevious: true });
      expect(r.status).toBe(200);
      expect(r.body.forgotPreviousAborted).toBe(true);
      expect(recsOf(U.emp)).toHaveLength(1);
      expect(rec(prev).clockout_missing).toBe(0);
      expect(selfFlagLogs()).toHaveLength(0);
    } finally {
      t.db.db.prepare('DROP TRIGGER skip_update').run();
    }
  });

  test('開新班失敗 → 整筆交易回滾：上一班仍是未簽退、回 500、沒有 unhandled rejection', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const prev = insertRecord(U.emp, { clock_in: agoIso(3 * H) });
    t.db.db
      .prepare(
        "CREATE TRIGGER boom BEFORE INSERT ON attendance_records BEGIN SELECT RAISE(ABORT, 'boom'); END"
      )
      .run();
    try {
      const r = await clockIn(U.emp, { forgotPrevious: true });
      expect(r.status).toBe(500);
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      expect(rec(prev).clockout_missing).toBe(0);
      expect(rec(prev).clock_out).toBeNull();
      expect(selfFlagLogs()).toHaveLength(0);
    } finally {
      t.db.db.prepare('DROP TRIGGER boom').run();
      process.off('unhandledRejection', unhandled);
      errSpy.mockRestore();
    }
  });

  test('稽核寫入失敗：打卡仍成功、程序不退出', async () => {
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const prev = insertRecord(U.emp, { clock_in: agoIso(3 * H) });
    t.db.db.prepare('ALTER TABLE system_logs RENAME TO system_logs_off').run();
    try {
      const r = await clockIn(U.emp, { forgotPrevious: true });
      expect(r.status).toBe(200);
      expect(rec(prev).clockout_missing).toBe(1);
      expect(recsOf(U.emp)).toHaveLength(2);
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      t.db.db.prepare('ALTER TABLE system_logs_off RENAME TO system_logs').run();
      exitSpy.mockRestore();
      errSpy.mockRestore();
    }
  });
});

describe('GET /status', () => {
  test('今天最新一筆已簽退、同時有昨天未簽退的跨午夜班 → 回未簽退那筆（CLOCKED_IN）', async () => {
    const open = insertRecord(U.emp, { clock_in: agoIso(3 * H), date: addDays(T, -1) });
    insertRecord(U.emp, {
      clock_in: agoIso(2 * H),
      clock_out: agoIso(1 * H),
      duration_minutes: 60,
    });
    const st = await t.api('GET', '/api/attendance/status', U.emp.token);
    expect(st.body.today).toMatchObject({
      status: 'CLOCKED_IN',
      canClockIn: false,
      canClockOut: true,
    });
    expect(st.body.today.record.id).toBe(open);
  });

  test('回應形狀不變（舊前端只讀 today.record）：today.{date,status,record,canClockIn,canClockOut} 與 week', async () => {
    const st = await t.api('GET', '/api/attendance/status', U.emp.token);
    expect(Object.keys(st.body.today).sort()).toEqual([
      'canClockIn',
      'canClockOut',
      'date',
      'record',
      'status',
    ]);
    expect(Object.keys(st.body.week).sort()).toEqual([
      'total_days',
      'total_minutes',
      'total_work_time',
    ]);
  });

  test('沒有未簽退時回今天最新一筆', async () => {
    const id = insertRecord(U.emp, {
      clock_in: agoIso(3 * H),
      clock_out: agoIso(1 * H),
      duration_minutes: 120,
    });
    const st = await t.api('GET', '/api/attendance/status', U.emp.token);
    expect(st.body.today.status).toBe('CLOCKED_OUT');
    expect(st.body.today.record.id).toBe(id);
  });
});

describe('PATCH /:id/location', () => {
  const patch = (user, id, body) =>
    t.api('PATCH', `/api/attendance/${id}/location`, user && user.token, body);

  test('本人、今天的紀錄、原本沒有座標 → 寫入', async () => {
    const id = insertRecord(U.emp, { clock_in: agoIso(1 * H) });
    const r = await patch(U.emp, id, { lat: 25.03, lng: 121.56, address: '台北' });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ success: true, updated: true });
    expect(rec(id)).toMatchObject({
      location_lat: 25.03,
      location_lng: 121.56,
      location_address: '台北',
    });
  });

  test('已有座標不覆蓋：回 updated:false', async () => {
    const id = insertRecord(U.emp, { clock_in: agoIso(1 * H), lat: 1, lng: 2, address: 'x' });
    const r = await patch(U.emp, id, { lat: 25.03, lng: 121.56 });
    expect(r.status).toBe(200);
    expect(r.body.updated).toBe(false);
    expect(rec(id)).toMatchObject({ location_lat: 1, location_lng: 2, location_address: 'x' });
  });

  test('昨天的紀錄可以、前天不行', async () => {
    const y = insertRecord(U.emp, {
      clock_in: agoIso(20 * H),
      date: addDays(T, -1),
      clock_out: agoIso(19 * H),
      duration_minutes: 60,
    });
    const old = insertRecord(U.emp, {
      clock_in: agoIso(40 * H),
      date: addDays(T, -2),
      clock_out: agoIso(39 * H),
      duration_minutes: 60,
    });
    expect((await patch(U.emp, y, { lat: 1, lng: 1 })).body.updated).toBe(true);
    expect((await patch(U.emp, old, { lat: 1, lng: 1 })).status).toBe(400);
    expect(rec(old).location_lat).toBeNull();
  });

  test('只有紀錄本人：別人（含老闆）403、不存在 404、未登入 401', async () => {
    const id = insertRecord(U.emp, { clock_in: agoIso(1 * H) });
    expect((await patch(U.emp2, id, { lat: 1, lng: 1 })).status).toBe(403);
    expect((await patch(U.boss, id, { lat: 1, lng: 1 })).status).toBe(403);
    expect((await patch(U.emp, 'nope', { lat: 1, lng: 1 })).status).toBe(404);
    expect((await patch(null, id, { lat: 1, lng: 1 })).status).toBe(401);
    expect(rec(id).location_lat).toBeNull();
  });

  test.each([
    ['緯度 91', { lat: 91, lng: 0 }],
    ['緯度 -91', { lat: -91, lng: 0 }],
    ['經度 181', { lat: 0, lng: 181 }],
    ['字串座標', { lat: '25', lng: '121' }],
    ['缺經度', { lat: 25 }],
    ['NaN 不是 JSON，用 null', { lat: null, lng: null }],
  ])('座標範圍檢查：%s → 400', async (_n, body) => {
    const id = insertRecord(U.emp, { clock_in: agoIso(1 * H) });
    expect((await patch(U.emp, id, body)).status).toBe(400);
    expect(rec(id).location_lat).toBeNull();
  });

  test('邊界值可以：±90、±180', async () => {
    const id = insertRecord(U.emp, { clock_in: agoIso(1 * H) });
    expect((await patch(U.emp, id, { lat: -90, lng: 180 })).body.updated).toBe(true);
  });

  test('clock-out 只在該筆原本沒有座標時才寫入位置；已有座標不覆蓋', async () => {
    const id = (await clockIn(U.emp, { location_lat: 10, location_lng: 20 })).body.record.id;
    await t.api('POST', '/api/attendance/clock-out', U.emp.token, {
      location_lat: 30,
      location_lng: 40,
    });
    expect(rec(id)).toMatchObject({ location_lat: 10, location_lng: 20 });
    const id2 = (await clockIn(U.emp2, {})).body.record.id;
    await patch(U.emp2, id2, { lat: 11, lng: 22 });
    await t.api('POST', '/api/attendance/clock-out', U.emp2.token, {
      location_lat: 5,
      location_lng: 6,
    });
    expect(rec(id2)).toMatchObject({ location_lat: 11, location_lng: 22 });
  });

  test('clock-out：該筆原本沒有座標時，下班送的位置會寫入', async () => {
    const id = (await clockIn(U.emp, {})).body.record.id;
    expect(rec(id).location_lat).toBeNull();
    await t.api('POST', '/api/attendance/clock-out', U.emp.token, {
      location_lat: 30,
      location_lng: 40,
    });
    expect(rec(id)).toMatchObject({ location_lat: 30, location_lng: 40 });
  });

  test('寫入失敗 → 500 JSON、沒有 unhandled rejection', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const id = insertRecord(U.emp, { clock_in: agoIso(1 * MIN) });
    t.db.db
      .prepare(
        "CREATE TRIGGER boom BEFORE UPDATE ON attendance_records BEGIN SELECT RAISE(ABORT, 'boom'); END"
      )
      .run();
    try {
      expect((await patch(U.emp, id, { lat: 1, lng: 1 })).status).toBe(500);
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      t.db.db.prepare('DROP TRIGGER boom').run();
      process.off('unhandledRejection', unhandled);
      errSpy.mockRestore();
    }
  });
});

describe('forgotPreviousId（只標記確認當下看到的那一筆）', () => {
  test('帶 id：只標記該筆並開新班', async () => {
    const prev = insertRecord(U.emp, { clock_in: agoIso(5 * H) });
    const r = await clockIn(U.emp, { forgotPrevious: true, forgotPreviousId: prev });
    expect(r.body).toMatchObject({ forgotPrevious: true, flaggedRecordIds: [prev] });
    expect(rec(prev).clockout_missing).toBe(1);
    expect(recsOf(U.emp)).toHaveLength(2);
  });

  test('第二個確認框也按確定（id 那筆已被標成待補登）：放棄，不會把剛開的新班也標掉', async () => {
    const prev = insertRecord(U.emp, { clock_in: agoIso(5 * H) });
    const a = await clockIn(U.emp, { forgotPrevious: true, forgotPreviousId: prev });
    expect(a.body.forgotPrevious).toBe(true);
    const b = await clockIn(U.emp, { forgotPrevious: true, forgotPreviousId: prev });
    expect(b.status).toBe(200);
    expect(b.body.forgotPreviousAborted).toBe(true);
    expect(b.body.alreadyClockedIn).toBe(true);
    const rows = recsOf(U.emp);
    expect(rows).toHaveLength(2);
    expect(rows.filter((x) => x.clockout_missing === 1)).toHaveLength(1);
    expect(rows.filter((x) => x.clock_out === null)).toHaveLength(1);
    expect(selfFlagLogs()).toHaveLength(1);
  });

  test('id 不是目前未簽退的那一筆（別人的、不存在的）：放棄，什麼都不改', async () => {
    const mine = insertRecord(U.emp, { clock_in: agoIso(5 * H) });
    const theirs = insertRecord(U.emp2, { clock_in: agoIso(5 * H) });
    for (const bad of [theirs, 'no-such-id']) {
      const r = await clockIn(U.emp, { forgotPrevious: true, forgotPreviousId: bad });
      expect(r.body.forgotPreviousAborted).toBe(true);
    }
    expect(rec(mine).clockout_missing).toBe(0);
    expect(rec(theirs).clockout_missing).toBe(0);
    expect(recsOf(U.emp)).toHaveLength(1);
    expect(selfFlagLogs()).toHaveLength(0);
  });

  test('id 那筆已被別台簽退：放棄、不開新班', async () => {
    const prev = insertRecord(U.emp, { clock_in: agoIso(5 * H) });
    await t.api('POST', '/api/attendance/clock-out', U.emp.token, {});
    const r = await clockIn(U.emp, { forgotPrevious: true, forgotPreviousId: prev });
    expect(r.body.forgotPreviousAborted).toBe(true);
    expect(recsOf(U.emp)).toHaveLength(1);
  });

  test('沒帶 id 的請求維持原行為（全部未簽退者標成待補登）', async () => {
    const prev = insertRecord(U.emp, { clock_in: agoIso(5 * H) });
    const r = await clockIn(U.emp, { forgotPrevious: true });
    expect(r.body.flaggedRecordIds).toEqual([prev]);
  });
});
