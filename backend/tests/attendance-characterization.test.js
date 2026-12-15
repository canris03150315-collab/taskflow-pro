/**
 * 打卡路由（routes/attendance.js）特徵化測試。
 *
 * 目的：在改任何邏輯之前，把「現有行為」釘住，包含現有的錯誤行為。
 * 測試名稱含「現況」者＝已知不理想、但目前就是這樣；之後的 commit 會刻意改變它們，
 * 屆時在同一個 commit 修改斷言並於 commit 訊息說明（計畫 3.3、5）。
 *
 * 只用本機暫存資料庫，不連任何遠端。
 */
const { createTestApp, addDays, taipeiToday } = require('./helpers/testApp');
const { attendanceRoutes } = require('../dist/routes/attendance');

let t;
let U;
const H = 3600 * 1000;
const MIN = 60 * 1000;
const T = taipeiToday();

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
    boss: await t.makeUser({ role: 'BOSS', department: 'Management' }),
    mgr: await t.makeUser({ role: 'MANAGER', department: 'Management' }),
    supA: await t.makeUser({ role: 'SUPERVISOR', department: 'A' }),
    supB: await t.makeUser({ role: 'SUPERVISOR', department: 'B' }),
    supA2: await t.makeUser({ role: 'SUPERVISOR', department: 'A' }),
    empA: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    empA2: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    empB: await t.makeUser({ role: 'EMPLOYEE', department: 'B' }),
  };
});

let seq = 0;
// 直接寫一筆打卡紀錄（繞過 API，用來造各種舊資料）
function insertRecord(user, o = {}) {
  const id = o.id || `rec-${++seq}-${Math.random().toString(36).slice(2, 6)}`;
  t.db.db
    .prepare(
      `INSERT INTO attendance_records
       (id,user_id,date,clock_in,clock_out,duration_minutes,work_hours,status,is_manual,manual_by,manual_reason,clockout_missing)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      id,
      user.id,
      o.date || T,
      o.clock_in,
      o.clock_out === undefined ? null : o.clock_out,
      o.duration_minutes === undefined ? null : o.duration_minutes,
      o.work_hours === undefined ? null : o.work_hours,
      o.status || (o.clock_out ? 'OFFLINE' : 'ONLINE'),
      o.is_manual ? 1 : 0,
      o.manual_by || null,
      o.manual_reason || null,
      o.clockout_missing ? 1 : 0
    );
  return id;
}
const rec = (id) => t.dbGet('SELECT * FROM attendance_records WHERE id = ?', [id]);
const recsOf = (user) =>
  t.dbAll('SELECT * FROM attendance_records WHERE user_id = ? ORDER BY clock_in', [user.id]);
const agoIso = (ms) => new Date(Date.now() - ms).toISOString();

// 把 Date.now() 固定在某個時間點，只在 fn 期間生效（flagStaleOpenRecords 與 clock-out 都用 Date.now()）
async function withNow(ms, fn) {
  const spy = jest.spyOn(Date, 'now').mockReturnValue(ms);
  try {
    return await fn();
  } finally {
    spy.mockRestore();
  }
}

describe('上班／簽退基本流程', () => {
  test('上班打卡建立一筆 ONLINE 紀錄，date 為台灣今天、clock_in 為 ISO UTC', async () => {
    const r = await t.api('POST', '/api/attendance/clock-in', U.empA.token, {});
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    const rows = recsOf(U.empA);
    expect(rows).toHaveLength(1);
    expect(rows[0].date).toBe(T);
    expect(rows[0].status).toBe('ONLINE');
    expect(rows[0].clock_out).toBeNull();
    expect(rows[0].clock_in).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  test('簽退工時以 Math.round 分鐘計算（開卡 125 分 20 秒前 → 125）', async () => {
    const id = insertRecord(U.empA, { clock_in: agoIso(125 * MIN + 20 * 1000) });
    const r = await t.api('POST', '/api/attendance/clock-out', U.empA.token, {});
    expect(r.status).toBe(200);
    expect(r.body.message).toBe('簽退成功');
    const row = rec(id);
    expect(row.duration_minutes).toBe(125);
    expect(row.status).toBe('OFFLINE');
    expect(row.clock_out).toBeTruthy();
    expect(row.clockout_missing).toBe(0);
  });

  test('簽退工時四捨五入：開卡 125 分 40 秒前 → 126', async () => {
    const id = insertRecord(U.empA, { clock_in: agoIso(125 * MIN + 40 * 1000) });
    await t.api('POST', '/api/attendance/clock-out', U.empA.token, {});
    expect(rec(id).duration_minutes).toBe(126);
  });

  test('第 7 步改變：已有今日未簽退紀錄再上班 → 200 alreadyClockedIn、不新增（原本 400「今日已打卡，請先簽退」）', async () => {
    const id = insertRecord(U.empA, { clock_in: agoIso(1 * H) });
    const r = await t.api('POST', '/api/attendance/clock-in', U.empA.token, {});
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(r.body.alreadyClockedIn).toBe(true);
    expect(r.body.record.id).toBe(id);
    expect(recsOf(U.empA)).toHaveLength(1);
  });

  test('沒有未簽退紀錄就簽退 → 400「尚未打卡，請先簽到」', async () => {
    const r = await t.api('POST', '/api/attendance/clock-out', U.empA.token, {});
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('尚未打卡，請先簽到');
  });

  test('12 小時班簽退不帶 16 小時 warning', async () => {
    insertRecord(U.empA, { clock_in: agoIso(12 * H) });
    const r = await t.api('POST', '/api/attendance/clock-out', U.empA.token, {});
    expect(r.status).toBe(200);
    expect(r.body.warning).toBeUndefined();
  });

  test('同日兩班：簽退後同一天可以再上班，產生第二筆；status 回最新一筆', async () => {
    insertRecord(U.empA, {
      clock_in: agoIso(5 * H),
      clock_out: agoIso(4 * H),
      duration_minutes: 60,
    });
    const r = await t.api('POST', '/api/attendance/clock-in', U.empA.token, {});
    expect(r.status).toBe(200);
    expect(recsOf(U.empA)).toHaveLength(2);
    const st = await t.api('GET', '/api/attendance/status', U.empA.token);
    expect(st.body.today.status).toBe('CLOCKED_IN');
    expect(st.body.today.canClockOut).toBe(true);
    expect(st.body.today.record.clock_out).toBeNull();
  });

  test('status：今日第一次打卡前為 NOT_CLOCKED_IN；簽退後為 CLOCKED_OUT 且可再上班', async () => {
    const s0 = await t.api('GET', '/api/attendance/status', U.empA.token);
    expect(s0.body.today.status).toBe('NOT_CLOCKED_IN');
    expect(s0.body.today.canClockIn).toBe(true);
    insertRecord(U.empA, {
      clock_in: agoIso(3 * H),
      clock_out: agoIso(1 * H),
      duration_minutes: 120,
    });
    const s1 = await t.api('GET', '/api/attendance/status', U.empA.token);
    expect(s1.body.today.status).toBe('CLOCKED_OUT');
    expect(s1.body.today.canClockIn).toBe(true);
    expect(s1.body.today.canClockOut).toBe(false);
  });

  test('status 的 week 欄位：今日一筆 60 分鐘 → 1 天、60 分、「1h 0m」', async () => {
    insertRecord(U.empA, {
      clock_in: agoIso(3 * H),
      clock_out: agoIso(2 * H),
      duration_minutes: 60,
    });
    const st = await t.api('GET', '/api/attendance/status', U.empA.token);
    expect(st.body.week).toEqual({ total_days: 1, total_minutes: 60, total_work_time: '1h 0m' });
  });
});

describe('13 小時門檻（忘記簽退）', () => {
  test('剛好 13 小時 → 不標記（現況：運算子是 >）', async () => {
    const now = Date.now();
    const id = insertRecord(U.empA, { clock_in: new Date(now - 13 * H).toISOString() });
    const st = await withNow(now, () => t.api('GET', '/api/attendance/status', U.empA.token));
    expect(st.body.today.status).toBe('CLOCKED_IN');
    expect(rec(id).clockout_missing).toBe(0);
    expect(rec(id).clock_out).toBeNull();
  });

  test('13 小時又 1 毫秒 → 標記', async () => {
    const now = Date.now();
    const id = insertRecord(U.empA, { clock_in: new Date(now - 13 * H - 1).toISOString() });
    await withNow(now, () => t.api('GET', '/api/attendance/status', U.empA.token));
    expect(rec(id).clockout_missing).toBe(1);
  });

  test('12 小時 59 分 → 不標記；13 小時 01 分 → 標記', async () => {
    const a = insertRecord(U.empA, { clock_in: agoIso(12 * H + 59 * MIN) });
    const b = insertRecord(U.empA2, { clock_in: agoIso(13 * H + 1 * MIN) });
    await t.api('GET', '/api/attendance/status', U.empA.token);
    await t.api('GET', '/api/attendance/status', U.empA2.token);
    expect(rec(a).clockout_missing).toBe(0);
    expect(rec(a).clock_out).toBeNull();
    expect(rec(b).clockout_missing).toBe(1);
  });

  test('被標記紀錄的欄位：clock_out=clock_in、工時 0、status=OFFLINE、flag=1、work_hours 不寫', async () => {
    const ci = agoIso(14 * H);
    const id = insertRecord(U.empA, { clock_in: ci });
    await t.api('GET', '/api/attendance/status', U.empA.token);
    const row = rec(id);
    expect(row.clock_out).toBe(ci);
    expect(row.duration_minutes).toBe(0);
    expect(row.status).toBe('OFFLINE');
    expect(row.clockout_missing).toBe(1);
    expect(row.work_hours).toBeNull();
    expect(row.is_manual).toBe(0);
  });

  test('clock-in 也會先標記殘留，然後允許開新的一班', async () => {
    const old = insertRecord(U.empA, { clock_in: agoIso(20 * H), date: addDays(T, -1) });
    const r = await t.api('POST', '/api/attendance/clock-in', U.empA.token, {});
    expect(r.status).toBe(200);
    expect(rec(old).clockout_missing).toBe(1);
    expect(recsOf(U.empA)).toHaveLength(2);
  });

  test('clock-in 時 clock_in 損毀的未簽退紀錄（現況）一律標記，clock_out 退回用「現在」', async () => {
    const id = insertRecord(U.empA, { clock_in: 'garbage' });
    await t.api('GET', '/api/attendance/status', U.empA.token);
    const row = rec(id);
    expect(row.clockout_missing).toBe(1);
    expect(row.duration_minutes).toBe(0);
    expect(row.clock_out).toMatch(/Z$/);
  });

  test('在已過 13 小時的未簽退紀錄上按簽退 → 標記、工時 0、回帶提示訊息', async () => {
    const ci = agoIso(15 * H);
    const id = insertRecord(U.empA, { clock_in: ci });
    // 直接打 clock-out（先不經過 status/clock-in 的標記）
    const r = await t.api('POST', '/api/attendance/clock-out', U.empA.token, {});
    expect(r.status).toBe(200);
    expect(r.body.message).toBe('已超過 13 小時沒有下班卡，請補上下班時間');
    expect(r.body.record.clockout_missing).toBe(1);
    const row = rec(id);
    expect(row.clock_out).toBe(ci);
    expect(row.duration_minutes).toBe(0);
    expect(row.clockout_missing).toBe(1);
  });
});

describe('跨日與同日多筆的現況缺陷', () => {
  test('第 7 步改變：昨天開卡、未滿 13 小時仍未簽退，今天再按上班 → 冪等回 alreadyClockedIn、不多開（原本多開一筆）', async () => {
    const id = insertRecord(U.empA, { clock_in: agoIso(2 * H), date: addDays(T, -1) });
    const r = await t.api('POST', '/api/attendance/clock-in', U.empA.token, {});
    expect(r.status).toBe(200);
    expect(r.body.alreadyClockedIn).toBe(true);
    expect(r.body.record.id).toBe(id);
    const open = recsOf(U.empA).filter((x) => x.clock_out === null);
    expect(open).toHaveLength(1);
  });

  test('第 7 步改變：status 先找任何未簽退的；今天已簽退一筆時，昨天未簽退的那筆仍是目前這一班（原本被蓋掉）', async () => {
    const open = insertRecord(U.empA, { clock_in: agoIso(3 * H), date: addDays(T, -1) }); // 昨天開、未簽退
    insertRecord(U.empA, {
      clock_in: agoIso(2 * H),
      clock_out: agoIso(1 * H),
      duration_minutes: 60,
    });
    const st = await t.api('GET', '/api/attendance/status', U.empA.token);
    expect(st.body.today.status).toBe('CLOCKED_IN');
    expect(st.body.today.canClockIn).toBe(false);
    expect(st.body.today.canClockOut).toBe(true);
    expect(st.body.today.record.id).toBe(open);
  });

  test('status：今天沒有紀錄時，才去找任何未簽退的（跨日進行中的班）', async () => {
    const id = insertRecord(U.empA, { clock_in: agoIso(3 * H), date: addDays(T, -1) });
    const st = await t.api('GET', '/api/attendance/status', U.empA.token);
    expect(st.body.today.status).toBe('CLOCKED_IN');
    expect(st.body.today.record.id).toBe(id);
  });
});

describe('GET / 讀取範圍', () => {
  test('EMPLOYEE 只看到自己的紀錄', async () => {
    insertRecord(U.empA, { clock_in: agoIso(1 * H) });
    insertRecord(U.empB, { clock_in: agoIso(1 * H) });
    const r = await t.api('GET', '/api/attendance', U.empA.token);
    expect(r.status).toBe(200);
    expect(r.body.records).toHaveLength(1);
    expect(r.body.records[0].user_id).toBe(U.empA.id);
  });

  test('現況（維持現狀，老闆已定案）：SUPERVISOR 讀到全公司，含其他部門', async () => {
    insertRecord(U.empA, { clock_in: agoIso(1 * H) });
    insertRecord(U.empB, { clock_in: agoIso(1 * H) });
    const r = await t.api('GET', '/api/attendance', U.supA.token);
    expect(r.status).toBe(200);
    expect(r.body.records.map((x) => x.user_id).sort()).toEqual([U.empA.id, U.empB.id].sort());
  });

  test('BOSS 與 MANAGER 也讀到全部', async () => {
    insertRecord(U.empA, { clock_in: agoIso(1 * H) });
    insertRecord(U.empB, { clock_in: agoIso(1 * H) });
    for (const u of [U.boss, U.mgr]) {
      const r = await t.api('GET', '/api/attendance', u.token);
      expect(r.body.records).toHaveLength(2);
    }
  });

  test('只回近 90 天：100 天前的排除、30 天前的包含', async () => {
    insertRecord(U.empA, { clock_in: agoIso(1 * H), date: addDays(T, -100) });
    insertRecord(U.empA, { clock_in: agoIso(2 * H), date: addDays(T, -30) });
    const r = await t.api('GET', '/api/attendance', U.empA.token);
    expect(r.body.records).toHaveLength(1);
    expect(r.body.records[0].date).toBe(addDays(T, -30));
  });

  test('沒帶 token → 401', async () => {
    const r = await t.api('GET', '/api/attendance', null);
    expect(r.status).toBe(401);
  });
});

describe('POST /manual 現況', () => {
  const day = addDays(T, -3);

  test('權限：EMPLOYEE 403', async () => {
    const r = await t.api('POST', '/api/attendance/manual', U.empA.token, {
      userId: U.empA.id,
      date: day,
      clockIn: '09:00',
      clockOut: '18:00',
      reason: 'x',
    });
    expect(r.status).toBe(403);
  });

  test('缺欄位 400', async () => {
    const r = await t.api('POST', '/api/attendance/manual', U.boss.token, {
      userId: U.empA.id,
      date: day,
      clockIn: '09:00',
      reason: 'x',
    });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('缺少必要欄位');
  });

  test('對象不存在 404', async () => {
    const r = await t.api('POST', '/api/attendance/manual', U.boss.token, {
      userId: 'nope',
      date: day,
      clockIn: '09:00',
      clockOut: '18:00',
      reason: 'x',
    });
    expect(r.status).toBe(404);
  });

  test('SUPERVISOR 補其他部門 403；補同部門主管 403；補同部門員工 200', async () => {
    const body = (u) => ({
      userId: u.id,
      date: day,
      clockIn: '09:00',
      clockOut: '18:00',
      reason: 'x',
    });
    const other = await t.api('POST', '/api/attendance/manual', U.supA.token, body(U.empB));
    expect(other.status).toBe(403);
    const sup = await t.api('POST', '/api/attendance/manual', U.supA.token, body(U.supA2));
    expect(sup.status).toBe(403);
    const ok = await t.api('POST', '/api/attendance/manual', U.supA.token, body(U.empA));
    expect(ok.status).toBe(200);
  });

  test('新增模式：存 UTC ISO（+8 牆上時間轉換；第 4 步前存無時區字串），工時 540 分、work_hours 9、is_manual=1', async () => {
    const r = await t.api('POST', '/api/attendance/manual', U.mgr.token, {
      userId: U.empA.id,
      date: day,
      clockIn: '09:00',
      clockOut: '18:00',
      reason: '忘記打卡',
    });
    expect(r.status).toBe(200);
    expect(r.body.mode).toBe('create');
    const row = recsOf(U.empA)[0];
    // 第 4 步改變：09:00／18:00 是營業時區（+8）的牆上時間，存成 UTC ISO（原本存 `${day}T09:00` 無時區字串）
    expect(row.clock_in).toBe(`${day}T01:00:00.000Z`);
    expect(row.clock_out).toBe(`${day}T10:00:00.000Z`);
    expect(row.duration_minutes).toBe(540);
    expect(row.work_hours).toBe(9);
    expect(row.status).toBe('OFFLINE');
    expect(row.is_manual).toBe(1);
    expect(row.manual_by).toBe(U.mgr.id);
    expect(row.manual_reason).toBe('忘記打卡');
  });

  test('第 5 步改變：下班早於上班 → 400，不寫入（原本照存、工時為負數）', async () => {
    const r = await t.api('POST', '/api/attendance/manual', U.boss.token, {
      userId: U.empA.id,
      date: day,
      clockIn: '18:00',
      clockOut: '09:00',
      reason: 'x',
    });
    expect(r.status).toBe(400);
    expect(recsOf(U.empA)).toHaveLength(0);
  });

  test('第 5 步改變：超過 16 小時、下班晚於現在 → 400，不寫入（原本都照存）', async () => {
    const long = await t.api('POST', '/api/attendance/manual', U.boss.token, {
      userId: U.empA.id,
      date: day,
      clockIn: '00:00',
      clockOut: '23:59',
      reason: 'x',
    });
    expect(long.status).toBe(400);
    const future = await t.api('POST', '/api/attendance/manual', U.boss.token, {
      userId: U.empA.id,
      date: addDays(T, 5),
      clockIn: '09:00',
      clockOut: '18:00',
      reason: 'x',
    });
    expect(future.status).toBe(400);
    expect(recsOf(U.empA)).toHaveLength(0);
  });

  test('現況：同日已有完整紀錄 → 400「該日期已有完整打卡記錄」', async () => {
    insertRecord(U.empA, {
      date: day,
      clock_in: `${day}T09:00`,
      clock_out: `${day}T18:00`,
      duration_minutes: 540,
    });
    const r = await t.api('POST', '/api/attendance/manual', U.boss.token, {
      userId: U.empA.id,
      date: day,
      clockIn: '09:00',
      clockOut: '18:00',
      reason: 'x',
    });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('該日期已有完整打卡記錄');
  });

  test('第 5 步改變：同日只有「待補登」那筆 → 轉補登成功（原本 400「已有完整打卡記錄」）', async () => {
    const ci = `${day}T08:00:00.000Z`; // 16:00 +8
    const id = insertRecord(U.empA, {
      date: day,
      clock_in: ci,
      clock_out: ci,
      duration_minutes: 0,
      clockout_missing: 1,
    });
    const r = await t.api('POST', '/api/attendance/manual', U.boss.token, {
      userId: U.empA.id,
      date: day,
      clockIn: '16:00',
      clockOut: '18:00',
      reason: 'x',
    });
    expect(r.status).toBe(200);
    expect(r.body.mode).toBe('update');
    const row = rec(id);
    expect(row.clock_in).toBe(ci);
    expect(row.clock_out).toBe(`${day}T10:00:00.000Z`);
    expect(row.duration_minutes).toBe(120);
    expect(row.clockout_missing).toBe(0);
    expect(row.is_manual).toBe(1);
    expect(recsOf(U.empA)).toHaveLength(1);
  });

  test('現況：同日有未簽退紀錄 → 走更新模式；clock_out 存 UTC ISO、clockout_missing 不動、不改 clock_in', async () => {
    const ci = `${day}T08:00:00.000Z`;
    const id = insertRecord(U.empA, { date: day, clock_in: ci });
    const r = await t.api('POST', '/api/attendance/manual', U.boss.token, {
      userId: U.empA.id,
      date: day,
      clockIn: '08:00',
      clockOut: '17:00',
      reason: '補',
    });
    expect(r.status).toBe(200);
    expect(r.body.mode).toBe('update');
    const row = rec(id);
    expect(row.clock_in).toBe(ci);
    // 第 4 步改變：下班 17:00 是 +8 牆上時間 = ${day}T09:00Z，存 UTC ISO（原本存 `${day}T17:00` 無時區字串）
    expect(row.clock_out).toBe(`${day}T09:00:00.000Z`);
    expect(row.is_manual).toBe(1);
    expect(row.manual_by).toBe(U.boss.id);
    // 第 4 步改變：工時不再隨容器時區改變。上班 08:00Z（=16:00 +8）到下班 17:00 +8 → 固定 60 分
    // （原本用伺服器本地時區解析無時區字串，UTC 容器會多算 8 小時）
    expect(row.duration_minutes).toBe(60);
  });

  test('現況：同日兩筆時，POST /manual 任取一筆（沒有 ORDER BY）判斷；兩筆都存在不會新增第三筆', async () => {
    insertRecord(U.empA, {
      date: day,
      clock_in: `${day}T08:00`,
      clock_out: `${day}T12:00`,
      duration_minutes: 240,
    });
    insertRecord(U.empA, {
      date: day,
      clock_in: `${day}T13:00`,
      clock_out: `${day}T18:00`,
      duration_minutes: 300,
    });
    const r = await t.api('POST', '/api/attendance/manual', U.boss.token, {
      userId: U.empA.id,
      date: day,
      clockIn: '09:00',
      clockOut: '18:00',
      reason: 'x',
    });
    expect(r.status).toBe(400);
    expect(recsOf(U.empA)).toHaveLength(2);
  });
});

describe('PUT /manual/:id 現況', () => {
  const day = addDays(T, -3);
  const mk = (user, extra = {}) =>
    insertRecord(user, {
      date: day,
      clock_in: `${day}T09:00`,
      clock_out: `${day}T18:00`,
      duration_minutes: 540,
      is_manual: true,
      manual_by: U.boss.id,
      manual_reason: '原因',
      ...extra,
    });

  test('EMPLOYEE 403；找不到 404；非補登紀錄 400', async () => {
    const id = mk(U.empA);
    const e = await t.api('PUT', `/api/attendance/manual/${id}`, U.empA.token, {
      clockOut: '19:00',
    });
    expect(e.status).toBe(403);
    const n = await t.api('PUT', '/api/attendance/manual/nope', U.boss.token, {
      clockOut: '19:00',
    });
    expect(n.status).toBe(404);
    const plain = insertRecord(U.empA, {
      date: day,
      clock_in: `${day}T09:00`,
      clock_out: `${day}T18:00`,
      duration_minutes: 540,
    });
    const p = await t.api('PUT', `/api/attendance/manual/${plain}`, U.boss.token, {
      clockOut: '19:00',
    });
    expect(p.status).toBe(400);
    expect(p.body.error).toBe('只能修改補登記錄');
  });

  test('BOSS 修改下班：工時重算、下班存 UTC ISO、不動 manual_by', async () => {
    const id = mk(U.empA);
    const r = await t.api('PUT', `/api/attendance/manual/${id}`, U.boss.token, {
      clockOut: '19:00',
      reason: '改',
    });
    expect(r.status).toBe(200);
    const row = rec(id);
    // 第 4 步改變：19:00 是 +8 牆上時間，存 UTC ISO（原本存 `${day}T19:00`）
    expect(row.clock_out).toBe(`${day}T11:00:00.000Z`);
    expect(row.duration_minutes).toBe(600);
    expect(row.manual_reason).toBe('改');
    expect(row.manual_by).toBe(U.boss.id);
  });

  test('現況：SUPERVISOR 不能改其他部門', async () => {
    const id = mk(U.empB);
    const r = await t.api('PUT', `/api/attendance/manual/${id}`, U.supA.token, {
      clockOut: '19:00',
    });
    expect(r.status).toBe(403);
  });

  test('第 5 步改變：SUPERVISOR 不能改「自己的」補登紀錄，也不能改其他主管的（原本可以）', async () => {
    const own = mk(U.supA);
    const r = await t.api('PUT', `/api/attendance/manual/${own}`, U.supA.token, {
      clockOut: '20:00',
    });
    expect(r.status).toBe(403);
    expect(rec(own).duration_minutes).toBe(540);
    const peer = mk(U.supA2);
    expect(
      (await t.api('PUT', `/api/attendance/manual/${peer}`, U.supA.token, { clockOut: '20:00' }))
        .status
    ).toBe(403);
    const emp = mk(U.empA);
    expect(
      (await t.api('PUT', `/api/attendance/manual/${emp}`, U.supA.token, { clockOut: '20:00' }))
        .status
    ).toBe(200);
  });

  test('第 5 步改變：下班早於上班 → 400，紀錄不變（原本存成負工時）', async () => {
    const id = mk(U.empA);
    const r = await t.api('PUT', `/api/attendance/manual/${id}`, U.boss.token, {
      clockOut: '07:00',
    });
    expect(r.status).toBe(400);
    expect(rec(id).duration_minutes).toBe(540);
  });

  test('第 5 步改變：下班有效時清 clockout_missing（原本旗標仍為 1）', async () => {
    const id = mk(U.empA, { clockout_missing: 1 });
    await t.api('PUT', `/api/attendance/manual/${id}`, U.boss.token, { clockOut: '19:00' });
    expect(rec(id).clockout_missing).toBe(0);
  });
});

describe('PUT /:id（BOSS 編輯）現況', () => {
  const day = addDays(T, -2);

  test('只有 BOSS：MANAGER／SUPERVISOR／EMPLOYEE 都 403', async () => {
    const id = insertRecord(U.empA, {
      date: day,
      clock_in: `${day}T01:00:00.000Z`,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 480,
    });
    for (const u of [U.mgr, U.supA, U.empA]) {
      const r = await t.api('PUT', `/api/attendance/${id}`, u.token, {
        clock_out: `${day}T10:00:00.000Z`,
      });
      expect(r.status).toBe(403);
    }
  });

  test('找不到 404', async () => {
    const r = await t.api('PUT', '/api/attendance/nope', U.boss.token, {
      clock_in: 'a',
      clock_out: 'b',
    });
    expect(r.status).toBe(404);
  });

  test('兩個時間都送：工時用 Math.round 重算（ISO Z 字串，與時區無關）', async () => {
    const id = insertRecord(U.empA, {
      date: day,
      clock_in: `${day}T01:00:00.000Z`,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 480,
    });
    const r = await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: `${day}T01:00:00.000Z`,
      clock_out: `${day}T10:30:20.000Z`,
    });
    expect(r.status).toBe(200);
    expect(rec(id).duration_minutes).toBe(570);
  });

  test('只送一個時間：工時維持原值（現況）', async () => {
    const id = insertRecord(U.empA, {
      date: day,
      clock_in: `${day}T01:00:00.000Z`,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 480,
    });
    await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_out: `${day}T12:00:00.000Z`,
    });
    const row = rec(id);
    expect(row.clock_out).toBe(`${day}T12:00:00.000Z`);
    expect(row.duration_minutes).toBe(480);
  });

  test('第 5 步改變：老闆編輯待補登紀錄、送來有效下班時間 → 旗標歸零、工時算出；仍不動 is_manual', async () => {
    const ci = `${day}T01:00:00.000Z`;
    const id = insertRecord(U.empA, {
      date: day,
      clock_in: ci,
      clock_out: ci,
      duration_minutes: 0,
      clockout_missing: 1,
    });
    await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: ci,
      clock_out: `${day}T10:00:00.000Z`,
    });
    const row = rec(id);
    expect(row.duration_minutes).toBe(540);
    expect(row.clockout_missing).toBe(0);
    expect(row.is_manual).toBe(0);
  });

  test('第 5 步改變：下班早於上班、下班等於上班（未被標記的紀錄）→ 400，紀錄不變（原本存負工時／0 工時）', async () => {
    const id = insertRecord(U.empA, {
      date: day,
      clock_in: `${day}T05:00:00.000Z`,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 240,
    });
    const a = await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: `${day}T05:00:00.000Z`,
      clock_out: `${day}T03:00:00.000Z`,
    });
    expect(a.status).toBe(400);
    const b = await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: `${day}T05:00:00.000Z`,
      clock_out: `${day}T05:00:00.000Z`,
    });
    expect(b.status).toBe(400);
    expect(rec(id).duration_minutes).toBe(240);
  });

  test('不寫 is_manual／manual_by；第 5 步改變：非空白 notes 寫進 manual_reason（原本被忽略）', async () => {
    const id = insertRecord(U.empA, {
      date: day,
      clock_in: `${day}T01:00:00.000Z`,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 480,
    });
    const r = await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: `${day}T01:00:00.000Z`,
      clock_out: `${day}T10:00:00.000Z`,
      notes: '備註',
    });
    expect(r.status).toBe(200);
    const row = rec(id);
    expect(row.is_manual).toBe(0);
    expect(row.manual_by).toBeNull();
    expect(row.manual_reason).toBe('備註');
  });

  test('第 5 步改變：寫稽核 ATTENDANCE_EDIT（含修改前後；原本沒有稽核）', async () => {
    const id = insertRecord(U.empA, {
      date: day,
      clock_in: `${day}T01:00:00.000Z`,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 480,
    });
    await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: `${day}T01:00:00.000Z`,
      clock_out: `${day}T10:00:00.000Z`,
    });
    const logs = t.dbAll("SELECT * FROM system_logs WHERE action LIKE 'ATTENDANCE%'");
    expect(logs).toHaveLength(1);
    expect(logs[0].action).toBe('ATTENDANCE_EDIT');
    const d = JSON.parse(logs[0].details);
    expect(d.recordId).toBe(id);
    expect(d.before.clock_out).toBe(`${day}T09:00:00.000Z`);
    expect(d.after.clock_out).toBe(`${day}T10:00:00.000Z`);
  });
});

describe('DELETE /:id 現況', () => {
  const day = addDays(T, -2);
  const mk = (user) =>
    insertRecord(user, {
      date: day,
      clock_in: `${day}T09:00`,
      clock_out: `${day}T18:00`,
      duration_minutes: 540,
    });

  test('EMPLOYEE 403；找不到 404', async () => {
    const id = mk(U.empA);
    const e = await t.api('DELETE', `/api/attendance/${id}`, U.empA.token);
    expect(e.status).toBe(403);
    expect(rec(id)).toBeTruthy();
    const n = await t.api('DELETE', '/api/attendance/nope', U.boss.token);
    expect(n.status).toBe(404);
  });

  test('SUPERVISOR 刪其他部門 403；刪同部門 200 並真的刪掉', async () => {
    const other = mk(U.empB);
    const o = await t.api('DELETE', `/api/attendance/${other}`, U.supA.token);
    expect(o.status).toBe(403);
    const same = mk(U.empA);
    const s = await t.api('DELETE', `/api/attendance/${same}`, U.supA.token);
    expect(s.status).toBe(200);
    expect(rec(same)).toBeUndefined();
  });

  test('第 5 步改變：SUPERVISOR 不能刪自己（或其他主管）的打卡紀錄（原本可以）', async () => {
    const id = mk(U.supA);
    const r = await t.api('DELETE', `/api/attendance/${id}`, U.supA.token);
    expect(r.status).toBe(403);
    expect(rec(id)).toBeTruthy();
    const peer = mk(U.supA2);
    expect((await t.api('DELETE', `/api/attendance/${peer}`, U.supA.token)).status).toBe(403);
    expect(rec(peer)).toBeTruthy();
  });

  test('BOSS／MANAGER 可刪；第 5 步改變：每次刪除寫 ATTENDANCE_DELETE（level DANGER，含刪除前整筆）', async () => {
    const a = mk(U.empA);
    const b = mk(U.empB);
    expect((await t.api('DELETE', `/api/attendance/${a}`, U.boss.token)).status).toBe(200);
    expect((await t.api('DELETE', `/api/attendance/${b}`, U.mgr.token)).status).toBe(200);
    const logs = t.dbAll("SELECT * FROM system_logs WHERE action = 'ATTENDANCE_DELETE'");
    expect(logs).toHaveLength(2);
    expect(logs.every((l) => l.level === 'DANGER')).toBe(true);
    expect(JSON.parse(logs[0].details).before.id).toBe(a);
  });
});

describe('權限矩陣總表（路由 × 角色）', () => {
  const day = addDays(T, -4);
  test('POST /manual：BOSS／MANAGER／SUPERVISOR 通過、EMPLOYEE 403', async () => {
    const out = {};
    for (const [k, u] of Object.entries({ boss: U.boss, mgr: U.mgr, supA: U.supA, empA: U.empA })) {
      const r = await t.api('POST', '/api/attendance/manual', u.token, {
        userId: U.empA2.id,
        date: addDays(day, -Object.keys(out).length),
        clockIn: '09:00',
        clockOut: '18:00',
        reason: 'x',
      });
      out[k] = r.status;
    }
    expect(out).toEqual({ boss: 200, mgr: 200, supA: 200, empA: 403 });
  });

  test('clock-in／clock-out／status：任何登入者皆可（含 BOSS）', async () => {
    for (const u of [U.boss, U.mgr, U.supA, U.empA]) {
      expect((await t.api('GET', '/api/attendance/status', u.token)).status).toBe(200);
    }
    expect((await t.api('POST', '/api/attendance/clock-in', U.boss.token, {})).status).toBe(200);
  });

  test('未登入：所有路由 401', async () => {
    for (const [m, p] of [
      ['GET', '/api/attendance'],
      ['GET', '/api/attendance/status'],
      ['POST', '/api/attendance/clock-in'],
      ['POST', '/api/attendance/clock-out'],
      ['POST', '/api/attendance/manual'],
      ['PUT', '/api/attendance/manual/x'],
      ['PUT', '/api/attendance/x'],
      ['DELETE', '/api/attendance/x'],
    ]) {
      const r = await t.api(m, p, null, {});
      expect(r.status).toBe(401);
    }
  });
});

// ---------------------------------------------------------------------------
// 第 4 步（時區收斂與同步寫入）新增的斷言。這些在容器時區為 UTC 時才分得出新舊行為，
// 所以整個檔案要在 TZ=UTC 與 TZ=Asia/Taipei 都跑過（見 attendance-calc.test.js 的子行程作法）。
// ---------------------------------------------------------------------------
describe('第 4 步：時間一律以營業時區（+8）解析', () => {
  const day = addDays(T, -2);

  test('無時區的上班時間視為 +8：開卡 12 小時前（+8 牆上時間）不標記，14 小時前才標記', async () => {
    const wall = (msAgo) => new Date(Date.now() + 8 * H - msAgo).toISOString().slice(0, 19);
    const a = insertRecord(U.empA, { clock_in: wall(12 * H) });
    const b = insertRecord(U.empA2, { clock_in: wall(14 * H) });
    await t.api('GET', '/api/attendance/status', U.empA.token);
    await t.api('GET', '/api/attendance/status', U.empA2.token);
    expect(rec(a).clockout_missing).toBe(0);
    expect(rec(b).clockout_missing).toBe(1);
  });

  test('簽退：無時區的上班時間以 +8 算工時（開卡 120 分前的 +8 牆上時間 → 120）', async () => {
    const ci = new Date(Date.now() + 8 * H - 120 * MIN).toISOString().slice(0, 19);
    const id = insertRecord(U.empA, { clock_in: ci });
    const r = await t.api('POST', '/api/attendance/clock-out', U.empA.token, {});
    expect(r.status).toBe(200);
    expect(rec(id).duration_minutes).toBe(120);
  });

  test('PUT /:id：無時區字串當 +8，存成 UTC ISO，工時 540', async () => {
    const id = insertRecord(U.empA, {
      date: day,
      clock_in: `${day}T01:00:00.000Z`,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 480,
    });
    const r = await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: `${day}T09:00:00`,
      clock_out: `${day}T18:00:00`,
    });
    expect(r.status).toBe(200);
    const row = rec(id);
    expect(row.clock_in).toBe(`${day}T01:00:00.000Z`);
    expect(row.clock_out).toBe(`${day}T10:00:00.000Z`);
    expect(row.duration_minutes).toBe(540);
  });

  test('PUT /:id、POST /manual、PUT /manual/:id：時間格式壞掉回 400，不寫入', async () => {
    const id = insertRecord(U.empA, {
      date: day,
      clock_in: `${day}T01:00:00.000Z`,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 480,
      is_manual: true,
      manual_by: U.boss.id,
    });
    const before = rec(id);
    const a = await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: 'garbage',
      clock_out: 'x',
    });
    expect(a.status).toBe(400);
    const b = await t.api('PUT', `/api/attendance/manual/${id}`, U.boss.token, { clockOut: 'abc' });
    expect(b.status).toBe(400);
    const c = await t.api('POST', '/api/attendance/manual', U.boss.token, {
      userId: U.empA2.id,
      date: day,
      clockIn: 'abc',
      clockOut: '18:00',
      reason: 'x',
    });
    expect(c.status).toBe(400);
    expect(rec(id)).toEqual(before);
    expect(recsOf(U.empA2)).toHaveLength(0);
  });

  test('POST /manual：日期不存在（2026-02-31）回 400', async () => {
    const r = await t.api('POST', '/api/attendance/manual', U.boss.token, {
      userId: U.empA.id,
      date: '2026-02-31',
      clockIn: '09:00',
      clockOut: '18:00',
      reason: 'x',
    });
    expect(r.status).toBe(400);
  });

  test('GET / 的 90 天界線以營業日計算：89 天前包含、91 天前排除', async () => {
    insertRecord(U.empA, { clock_in: agoIso(H), date: addDays(T, -89) });
    insertRecord(U.empA, { clock_in: agoIso(2 * H), date: addDays(T, -91) });
    const r = await t.api('GET', '/api/attendance', U.empA.token);
    expect(r.body.records.map((x) => x.date)).toEqual([addDays(T, -89)]);
  });
});

describe('第 4 步：打卡寫入是同步的，寫入失敗回 500 而不是沒人接的 rejection', () => {
  let unhandled;
  let errSpy;
  beforeEach(() => {
    unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    process.off('unhandledRejection', unhandled);
    errSpy.mockRestore();
    t.db.db.prepare('DROP TRIGGER IF EXISTS boom_insert').run();
    t.db.db.prepare('DROP TRIGGER IF EXISTS boom_update').run();
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  test('clock-in 的 INSERT 失敗 → 500 JSON、沒有 unhandled rejection', async () => {
    t.db.db
      .prepare(
        "CREATE TRIGGER boom_insert BEFORE INSERT ON attendance_records BEGIN SELECT RAISE(ABORT, 'boom'); END"
      )
      .run();
    const r = await t.api('POST', '/api/attendance/clock-in', U.empA.token, {});
    expect(r.status).toBe(500);
    expect(r.body.success).toBe(false);
    await settle();
    expect(unhandled).not.toHaveBeenCalled();
    expect(recsOf(U.empA)).toHaveLength(0);
  });

  test('clock-out 的 UPDATE 失敗 → 500 JSON、沒有 unhandled rejection、紀錄維持未簽退', async () => {
    const id = insertRecord(U.empA, { clock_in: agoIso(2 * H) });
    t.db.db
      .prepare(
        "CREATE TRIGGER boom_update BEFORE UPDATE ON attendance_records BEGIN SELECT RAISE(ABORT, 'boom'); END"
      )
      .run();
    const r = await t.api('POST', '/api/attendance/clock-out', U.empA.token, {});
    expect(r.status).toBe(500);
    await settle();
    expect(unhandled).not.toHaveBeenCalled();
    expect(rec(id).clock_out).toBeNull();
  });

  test('標記殘留的 UPDATE 失敗 → 被內部 try/catch 接住並記錄，status 仍回 200、沒有 unhandled rejection', async () => {
    insertRecord(U.empA, { clock_in: agoIso(15 * H) });
    t.db.db
      .prepare(
        "CREATE TRIGGER boom_update BEFORE UPDATE ON attendance_records BEGIN SELECT RAISE(ABORT, 'boom'); END"
      )
      .run();
    const r = await t.api('GET', '/api/attendance/status', U.empA.token);
    expect(r.status).toBe(200);
    await settle();
    expect(unhandled).not.toHaveBeenCalled();
    expect(errSpy.mock.calls.some((c) => String(c[0]).includes('Stale flag error'))).toBe(true);
  });
});
