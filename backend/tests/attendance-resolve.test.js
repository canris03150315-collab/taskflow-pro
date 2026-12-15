/**
 * 補登修通與稽核（計畫 4.4）：POST /:id/resolve、store.resolveMissing、佔位值規則、
 * PUT /:id 的 notes／is_manual 規則、PUT /manual/:id 與 DELETE 的主管權限、稽核。
 * 只用本機暫存資料庫。
 */
const { createTestApp, addDays, taipeiToday } = require('./helpers/testApp');
const { attendanceRoutes } = require('../dist/routes/attendance');
const store = require('../dist/utils/attendance-store');

let t;
let U;
const T = taipeiToday();
const day = addDays(T, -3);
const H = 3600 * 1000;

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
    mgr2: await t.makeUser({ role: 'MANAGER', department: 'Management' }),
    supA: await t.makeUser({ role: 'SUPERVISOR', department: 'A' }),
    supA2: await t.makeUser({ role: 'SUPERVISOR', department: 'A' }),
    supB: await t.makeUser({ role: 'SUPERVISOR', department: 'B' }),
    empA: await t.makeUser({ role: 'EMPLOYEE', department: 'A' }),
    empB: await t.makeUser({ role: 'EMPLOYEE', department: 'B' }),
  };
});

let seq = 0;
function insertRecord(user, o = {}) {
  const id = o.id || `rec-${++seq}-${Math.random().toString(36).slice(2, 6)}`;
  t.db.db
    .prepare(
      `INSERT INTO attendance_records
       (id,user_id,date,clock_in,clock_out,duration_minutes,status,is_manual,manual_by,manual_reason,clockout_missing)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      id,
      user.id,
      o.date || day,
      o.clock_in,
      o.clock_out === undefined ? null : o.clock_out,
      o.duration_minutes === undefined ? null : o.duration_minutes,
      o.clock_out ? 'OFFLINE' : 'ONLINE',
      o.is_manual ? 1 : 0,
      o.manual_by || null,
      o.manual_reason || null,
      o.clockout_missing ? 1 : 0
    );
  return id;
}
const rec = (id) => t.dbGet('SELECT * FROM attendance_records WHERE id = ?', [id]);
const logs = (action) =>
  t.dbAll('SELECT * FROM system_logs WHERE action = ? ORDER BY rowid', [action]);

// 一筆待補登：上班 08:00（+8）= 00:00Z，clock_out 是複製 clock_in 的佔位值
const CI = `${day}T00:00:00.000Z`;
const pending = (user = U.empA, extra = {}) =>
  insertRecord(user, {
    clock_in: CI,
    clock_out: CI,
    duration_minutes: 0,
    clockout_missing: 1,
    ...extra,
  });
const resolve = (user, id, body) =>
  t.api('POST', `/api/attendance/${id}/resolve`, user && user.token, body);

describe('POST /:id/resolve', () => {
  test('補登待補登紀錄：只動下班相關欄位，clock_in 不變，旗標歸零，回應含 before', async () => {
    const id = pending();
    const r = await resolve(U.mgr, id, { clockOut: '18:00', reason: '忘記簽退' });
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(r.body.record).toMatchObject({
      id,
      clockoutMissing: false,
      durationMinutes: 600,
      isManual: true,
    });
    expect(r.body.before).toMatchObject({
      id,
      clock_in: CI,
      clock_out: CI,
      clockout_missing: 1,
      duration_minutes: 0,
    });
    const row = rec(id);
    expect(row.clock_in).toBe(CI);
    expect(row.clock_out).toBe(`${day}T10:00:00.000Z`);
    expect(row.duration_minutes).toBe(600);
    expect(row.work_hours).toBe(10);
    expect(row.status).toBe('OFFLINE');
    expect(row.clockout_missing).toBe(0);
    expect(row.is_manual).toBe(1);
    expect(row.manual_by).toBe(U.mgr.id);
    expect(row.manual_reason).toBe('忘記簽退');
    expect(row.manual_at).toBeTruthy();
  });

  test('未簽退的紀錄（不論開卡多久）也可以補登', async () => {
    const id = insertRecord(U.empA, { clock_in: CI });
    const r = await resolve(U.boss, id, { clockOut: '17:00', reason: 'x' });
    expect(r.status).toBe(200);
    expect(rec(id).duration_minutes).toBe(540);
  });

  test('跨日：clockOutDate 為隔天；其他日期 400', async () => {
    const id = insertRecord(U.empA, {
      clock_in: `${day}T14:00:00.000Z`,
      clock_out: `${day}T14:00:00.000Z`,
      duration_minutes: 0,
      clockout_missing: 1,
    });
    // 上班 22:00 +8；隔天 06:00 下班 = 8 小時
    const r = await resolve(U.boss, id, {
      clockOut: '06:00',
      clockOutDate: addDays(day, 1),
      reason: 'x',
    });
    expect(r.status).toBe(200);
    expect(rec(id).duration_minutes).toBe(480);
    const id2 = pending(U.empB);
    expect(
      (
        await resolve(U.boss, id2, {
          clockOut: '18:00',
          clockOutDate: addDays(day, 2),
          reason: 'x',
        })
      ).status
    ).toBe(400);
    expect(
      (
        await resolve(U.boss, id2, {
          clockOut: '18:00',
          clockOutDate: addDays(day, -1),
          reason: 'x',
        })
      ).status
    ).toBe(400);
    expect(
      (await resolve(U.boss, id2, { clockOut: '18:00', clockOutDate: 'junk', reason: 'x' })).status
    ).toBe(400);
    expect(rec(id2).clockout_missing).toBe(1);
  });

  test.each([
    ['缺原因', { clockOut: '18:00' }, '請填寫補登原因'],
    ['原因空白', { clockOut: '18:00', reason: '   ' }, '請填寫補登原因'],
    ['缺下班時間', { reason: 'x' }, null],
    ['下班時間格式錯', { clockOut: '6pm', reason: 'x' }, null],
    ['下班早於上班', { clockOut: '07:00', reason: 'x' }, null],
    ['下班等於上班', { clockOut: '08:00', reason: 'x' }, null],
    [
      '超過 16 小時（隔天 01:00）',
      { clockOut: '01:00', clockOutDate: addDays(day, 1), reason: 'x' },
      null,
    ],
  ])('驗證失敗 400 且不寫入：%s', async (_n, body, msg) => {
    const id = pending();
    const before = rec(id);
    const r = await resolve(U.boss, id, body);
    expect(r.status).toBe(400);
    if (msg) expect(r.body.error).toBe(msg);
    expect(rec(id)).toEqual(before);
    expect(logs('ATTENDANCE_RESOLVE')).toHaveLength(0);
  });

  test('已有真正下班時間的紀錄 → 400「這筆已有下班時間」；不存在 404', async () => {
    const id = insertRecord(U.empA, {
      clock_in: CI,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 540,
    });
    const r = await resolve(U.boss, id, { clockOut: '18:00', reason: 'x' });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('這筆已有下班時間');
    expect((await resolve(U.boss, 'nope', { clockOut: '18:00', reason: 'x' })).status).toBe(404);
  });

  test('上班時間損毀 → 400「上班時間損毀，請老闆用編輯修正」', async () => {
    const id = insertRecord(U.empA, {
      clock_in: 'garbage',
      clock_out: 'garbage',
      duration_minutes: 0,
      clockout_missing: 1,
    });
    const r = await resolve(U.boss, id, { clockOut: '18:00', reason: 'x' });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('上班時間損毀，請老闆用編輯修正');
  });

  test('重複送出：第二次回 400（已有下班時間），只有第一次寫稽核', async () => {
    const id = pending();
    expect((await resolve(U.boss, id, { clockOut: '18:00', reason: 'x' })).status).toBe(200);
    expect((await resolve(U.boss, id, { clockOut: '19:00', reason: 'y' })).status).toBe(400);
    expect(rec(id).duration_minutes).toBe(600);
    expect(logs('ATTENDANCE_RESOLVE')).toHaveLength(1);
  });

  test('同時送出（更新沒有改到任何列）→ 409，不寫稽核', async () => {
    const id = pending();
    // 讓 UPDATE 變成不改任何列，模擬「驗證之後、寫入之前被別人先處理」
    t.db.db
      .prepare(
        'CREATE TRIGGER skip_update BEFORE UPDATE ON attendance_records BEGIN SELECT RAISE(IGNORE); END'
      )
      .run();
    try {
      const r = await resolve(U.boss, id, { clockOut: '18:00', reason: 'x' });
      expect(r.status).toBe(409);
      expect(logs('ATTENDANCE_RESOLVE')).toHaveLength(0);
    } finally {
      t.db.db.prepare('DROP TRIGGER skip_update').run();
    }
  });

  test('權限：未登入 401；EMPLOYEE 403；BOSS／MANAGER 任何人；SUPERVISOR 只限同部門一般員工', async () => {
    const body = { clockOut: '18:00', reason: 'x' };
    expect((await resolve(null, pending(), body)).status).toBe(401);
    expect((await resolve(U.empA, pending(), body)).status).toBe(403);
    expect((await resolve(U.supA, pending(U.empB), body)).status).toBe(403); // 其他部門
    expect((await resolve(U.supA, pending(U.supA), body)).status).toBe(403); // 自己
    expect((await resolve(U.supA, pending(U.supA2), body)).status).toBe(403); // 同部門其他主管
    expect((await resolve(U.supB, pending(U.empB), body)).status).toBe(200);
    expect((await resolve(U.supA, pending(U.empA), body)).status).toBe(200);
    expect((await resolve(U.boss, pending(U.empB), body)).status).toBe(200);
    expect((await resolve(U.mgr, pending(U.supA), body)).status).toBe(200);
  });

  test('稽核：ATTENDANCE_RESOLVE 一筆，含紀錄 id、對象、日期、修改前後、原因', async () => {
    const id = pending();
    await resolve(U.mgr, id, { clockOut: '18:00', reason: '忘記簽退' });
    const l = logs('ATTENDANCE_RESOLVE');
    expect(l).toHaveLength(1);
    expect(l[0].user_id).toBe(U.mgr.id);
    const d = JSON.parse(l[0].details);
    expect(d).toMatchObject({ recordId: id, userId: U.empA.id, date: day, reason: '忘記簽退' });
    expect(d.before).toMatchObject({ clock_out: CI, clockout_missing: 1, duration_minutes: 0 });
    expect(d.after).toMatchObject({
      clock_out: `${day}T10:00:00.000Z`,
      clockout_missing: 0,
      duration_minutes: 600,
    });
  });

  test('稽核寫入失敗：主要操作仍成功、程序不退出、錯誤有記錄、沒有 unhandled rejection', async () => {
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    t.db.db.prepare('ALTER TABLE system_logs RENAME TO system_logs_off').run();
    try {
      const id = pending();
      const r = await resolve(U.boss, id, { clockOut: '18:00', reason: 'x' });
      expect(r.status).toBe(200);
      expect(rec(id).clockout_missing).toBe(0);
      const manualId = pending(U.empB);
      expect(
        (
          await t.api('PUT', `/api/attendance/${manualId}`, U.boss.token, {
            clock_out: `${day}T10:00:00.000Z`,
          })
        ).status
      ).toBe(200);
      const delId = insertRecord(U.empB, {
        clock_in: CI,
        clock_out: `${day}T09:00:00.000Z`,
        duration_minutes: 540,
      });
      expect((await t.api('DELETE', `/api/attendance/${delId}`, U.boss.token)).status).toBe(200);
      expect(rec(delId)).toBeUndefined();
      expect(
        errSpy.mock.calls.filter((c) => String(c[0]).includes('audit write failed')).length
      ).toBeGreaterThanOrEqual(3);
      await new Promise((resolve2) => setImmediate(resolve2));
      expect(unhandled).not.toHaveBeenCalled();
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      t.db.db.prepare('ALTER TABLE system_logs_off RENAME TO system_logs').run();
      process.off('unhandledRejection', unhandled);
      exitSpy.mockRestore();
      errSpy.mockRestore();
    }
  });

  test('寫入失敗（資料庫錯誤）→ 500 JSON，沒有 unhandled rejection', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const id = pending();
    t.db.db
      .prepare(
        "CREATE TRIGGER boom BEFORE UPDATE ON attendance_records BEGIN SELECT RAISE(ABORT, 'boom'); END"
      )
      .run();
    try {
      const r = await resolve(U.boss, id, { clockOut: '18:00', reason: 'x' });
      expect(r.status).toBe(500);
      await new Promise((resolve2) => setImmediate(resolve2));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      t.db.db.prepare('DROP TRIGGER boom').run();
      process.off('unhandledRejection', unhandled);
      errSpy.mockRestore();
    }
  });
});

describe('store.resolveMissing（可注入現在時間）', () => {
  test('下班晚於現在 → 400；現在剛好等於下班可以', () => {
    const id = insertRecord(U.empA, { clock_in: CI });
    const out = Date.parse(`${day}T10:00:00.000Z`);
    const early = store.resolveMissing(t.db, {
      id,
      clockOut: '18:00',
      reason: 'x',
      actor: U.boss,
      nowMs: out - 1,
    });
    expect(early).toMatchObject({ ok: false, status: 400 });
    expect(early.error).toBe('下班時間不可晚於現在');
    const ok = store.resolveMissing(t.db, {
      id,
      clockOut: '18:00',
      reason: 'x',
      actor: U.boss,
      nowMs: out,
    });
    expect(ok.ok).toBe(true);
  });

  test('剛好 16 小時可以、超過 1 分鐘不行', () => {
    const a = insertRecord(U.empA, { clock_in: CI });
    const b = insertRecord(U.empB, { clock_in: CI });
    const now = Date.parse(`${day}T00:00:00.000Z`) + 48 * H;
    // 上班 08:00 +8；隔天 00:00 = 16 小時
    expect(
      store.resolveMissing(t.db, {
        id: a,
        clockOut: '00:00',
        clockOutDate: addDays(day, 1),
        reason: 'x',
        actor: U.boss,
        nowMs: now,
      }).ok
    ).toBe(true);
    expect(
      store.resolveMissing(t.db, {
        id: b,
        clockOut: '00:01',
        clockOutDate: addDays(day, 1),
        reason: 'x',
        actor: U.boss,
        nowMs: now,
      }).ok
    ).toBe(false);
  });

  test('是同步函式（回傳不是 Promise）', () => {
    const id = insertRecord(U.empA, { clock_in: CI });
    const r = store.resolveMissing(t.db, { id, clockOut: '18:00', reason: 'x', actor: U.boss });
    expect(typeof r.then).not.toBe('function');
  });
});

describe('POST /manual 轉補登與驗證', () => {
  test('未簽退但未滿 13 小時的紀錄也能補（轉 resolveMissing，維持原本成功）', async () => {
    const id = insertRecord(U.empA, { clock_in: CI });
    const r = await t.api('POST', '/api/attendance/manual', U.boss.token, {
      userId: U.empA.id,
      date: day,
      clockIn: '08:00',
      clockOut: '17:00',
      reason: 'x',
    });
    expect(r.status).toBe(200);
    expect(r.body.mode).toBe('update');
    expect(rec(id).duration_minutes).toBe(540);
  });

  test('同日一筆完整、一筆待補登：補到待補登那筆，完整那筆不動', async () => {
    const done = insertRecord(U.empA, {
      clock_in: `${day}T04:00:00.000Z`,
      clock_out: `${day}T05:00:00.000Z`,
      duration_minutes: 60,
    });
    const p = pending();
    const r = await t.api('POST', '/api/attendance/manual', U.boss.token, {
      userId: U.empA.id,
      date: day,
      clockIn: '08:00',
      clockOut: '11:00',
      reason: 'x',
    });
    expect(r.status).toBe(200);
    expect(rec(p).clockout_missing).toBe(0);
    expect(rec(done).duration_minutes).toBe(60);
  });

  test('新增模式寫稽核（mode=create）', async () => {
    const r = await t.api('POST', '/api/attendance/manual', U.boss.token, {
      userId: U.empA.id,
      date: day,
      clockIn: '09:00',
      clockOut: '18:00',
      reason: 'x',
    });
    expect(r.status).toBe(200);
    const l = logs('ATTENDANCE_CREATE');
    expect(l).toHaveLength(1);
    expect(logs('ATTENDANCE_RESOLVE')).toHaveLength(0);
    expect(JSON.parse(l[0].details)).toMatchObject({
      mode: 'create',
      before: null,
      userId: U.empA.id,
    });
  });

  test('寫入失敗 → 500 JSON、沒有 unhandled rejection', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    t.db.db
      .prepare(
        "CREATE TRIGGER boom BEFORE INSERT ON attendance_records BEGIN SELECT RAISE(ABORT, 'boom'); END"
      )
      .run();
    try {
      const r = await t.api('POST', '/api/attendance/manual', U.boss.token, {
        userId: U.empA.id,
        date: day,
        clockIn: '09:00',
        clockOut: '18:00',
        reason: 'x',
      });
      expect(r.status).toBe(500);
      await new Promise((resolve2) => setImmediate(resolve2));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      t.db.db.prepare('DROP TRIGGER boom').run();
      process.off('unhandledRejection', unhandled);
      errSpy.mockRestore();
    }
  });
});

describe('佔位值不算下班（PUT /:id、PUT /manual/:id）', () => {
  test('PUT /:id：舊分頁把佔位值（秒數歸零的 +8 字串）原樣送回，只改上班時間，旗標保留、工時 0、回 clockOutIgnored', async () => {
    const id = pending();
    // 佔位值 = CI（00:00Z = 08:00 +8）；舊 DDV 送來 `${day}T08:00:00`（無時區、秒數歸零），新上班改成 07:30
    const r = await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: `${day}T07:30:00`,
      clock_out: `${day}T08:00:00`,
    });
    expect(r.status).toBe(200);
    expect(r.body.clockOutIgnored).toBe(true);
    const row = rec(id);
    expect(row.clock_in).toBe(`${addDays(day, -1)}T23:30:00.000Z`);
    expect(row.clock_out).toBe(CI);
    expect(row.clockout_missing).toBe(1);
    expect(row.duration_minutes).toBe(0);
  });

  test('PUT /:id：下班空白、或與原本 clock_in 帶毫秒的 ISO 同一分鐘，也算沒提供', async () => {
    const a = pending(U.empA);
    const ra = await t.api('PUT', `/api/attendance/${a}`, U.boss.token, { clock_in: CI });
    expect(ra.body.clockOutIgnored).toBe(true);
    expect(rec(a).clockout_missing).toBe(1);
    const b = pending(U.empB);
    const rb = await t.api('PUT', `/api/attendance/${b}`, U.boss.token, {
      clock_in: CI,
      clock_out: `${day}T00:00:30.000Z`,
    });
    expect(rb.body.clockOutIgnored).toBe(true);
    expect(rec(b).clockout_missing).toBe(1);
  });

  test('PUT /:id：待補登紀錄送來真正不同的下班時間 → 補上、旗標歸零、沒有 clockOutIgnored', async () => {
    const id = pending();
    const r = await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: CI,
      clock_out: `${day}T09:00:00.000Z`,
    });
    expect(r.status).toBe(200);
    expect(r.body.clockOutIgnored).toBeUndefined();
    const row = rec(id);
    expect(row.clockout_missing).toBe(0);
    expect(row.duration_minutes).toBe(540);
  });

  test('PUT /manual/:id：待補登的補登紀錄下班空白或等於佔位 → 只改上班、旗標保留、clockOutIgnored', async () => {
    const id = pending(U.empA, { is_manual: true, manual_by: U.boss.id, manual_reason: '舊' });
    const r = await t.api('PUT', `/api/attendance/manual/${id}`, U.boss.token, {
      clockIn: '07:30',
      clockOut: '08:00',
    });
    expect(r.status).toBe(200);
    expect(r.body.clockOutIgnored).toBe(true);
    const row = rec(id);
    expect(row.clockout_missing).toBe(1);
    expect(row.duration_minutes).toBe(0);
    expect(row.clock_out).toBe(CI);
    expect(row.clock_in).toBe(`${addDays(day, -1)}T23:30:00.000Z`);
    const r2 = await t.api('PUT', `/api/attendance/manual/${id}`, U.boss.token, {
      reason: '只改原因',
    });
    expect(r2.body.clockOutIgnored).toBe(true);
    expect(rec(id).manual_reason).toBe('只改原因');
    expect(rec(id).clockout_missing).toBe(1);
  });

  test('沒被標記的紀錄不適用佔位規則（下班=上班直接 400）', async () => {
    const id = insertRecord(U.empA, {
      clock_in: CI,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 540,
    });
    const r = await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: CI,
      clock_out: CI,
    });
    expect(r.status).toBe(400);
    expect(r.body.clockOutIgnored).toBeUndefined();
  });
});

describe('PUT /:id 的 notes 與 is_manual 規則', () => {
  const mkNormal = () =>
    insertRecord(U.empA, {
      clock_in: CI,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 540,
      manual_reason: '原本的原因',
    });

  test('沒送 notes 或只送空白：保留原本的 manual_reason', async () => {
    const id = mkNormal();
    await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: CI,
      clock_out: `${day}T10:00:00.000Z`,
    });
    expect(rec(id).manual_reason).toBe('原本的原因');
    await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: CI,
      clock_out: `${day}T11:00:00.000Z`,
      notes: '   ',
    });
    expect(rec(id).manual_reason).toBe('原本的原因');
  });

  test('老闆編輯不動 is_manual／manual_by／manual_at（補登者資訊保留）', async () => {
    const id = insertRecord(U.empA, {
      clock_in: CI,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 540,
      is_manual: true,
      manual_by: U.mgr.id,
    });
    await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: CI,
      clock_out: `${day}T10:00:00.000Z`,
      notes: '改',
    });
    const row = rec(id);
    expect(row.is_manual).toBe(1);
    expect(row.manual_by).toBe(U.mgr.id);
    expect(row.manual_at).toBeNull();
    expect(row.manual_reason).toBe('改');
    const plain = mkNormal();
    await t.api('PUT', `/api/attendance/${plain}`, U.boss.token, {
      clock_in: CI,
      clock_out: `${day}T10:00:00.000Z`,
    });
    expect(rec(plain).is_manual).toBe(0);
  });

  test('沒有下班的未簽退紀錄只改上班：不驗下班、保持未簽退', async () => {
    const id = insertRecord(U.empA, { clock_in: CI });
    const r = await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: `${day}T01:00:00.000Z`,
    });
    expect(r.status).toBe(200);
    expect(rec(id).clock_out).toBeNull();
    expect(rec(id).clock_in).toBe(`${day}T01:00:00.000Z`);
  });

  test('超過 16 小時、晚於現在 → 400', async () => {
    const id = mkNormal();
    expect(
      (
        await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
          clock_in: CI,
          clock_out: `${addDays(day, 1)}T05:00:00.000Z`,
        })
      ).status
    ).toBe(400);
    expect(
      (
        await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
          clock_in: CI,
          clock_out: `${addDays(T, 3)}T05:00:00.000Z`,
        })
      ).status
    ).toBe(400);
    expect(rec(id).duration_minutes).toBe(540);
  });

  test('稽核 ATTENDANCE_EDIT 帶原因（notes）', async () => {
    const id = mkNormal();
    await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: CI,
      clock_out: `${day}T10:00:00.000Z`,
      notes: '更正',
    });
    const l = logs('ATTENDANCE_EDIT');
    expect(l).toHaveLength(1);
    expect(JSON.parse(l[0].details)).toMatchObject({
      recordId: id,
      userId: U.empA.id,
      date: day,
      reason: '更正',
    });
  });
});

describe('PUT /manual/:id 其他規則', () => {
  test('只改原因：不動時間與工時；寫 ATTENDANCE_EDIT 稽核', async () => {
    const id = insertRecord(U.empA, {
      clock_in: CI,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 540,
      is_manual: true,
      manual_by: U.boss.id,
      manual_reason: 'a',
    });
    const r = await t.api('PUT', `/api/attendance/manual/${id}`, U.boss.token, { reason: 'b' });
    expect(r.status).toBe(200);
    const row = rec(id);
    expect(row.manual_reason).toBe('b');
    expect(row.clock_out).toBe(`${day}T09:00:00.000Z`);
    expect(row.duration_minutes).toBe(540);
    expect(logs('ATTENDANCE_EDIT')).toHaveLength(1);
  });
});

describe('DELETE 同步寫入與稽核', () => {
  test('刪除寫入失敗 → 500 JSON、沒有 unhandled rejection、紀錄還在、不寫稽核', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const id = insertRecord(U.empA, {
      clock_in: CI,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 540,
    });
    t.db.db
      .prepare(
        "CREATE TRIGGER boom BEFORE DELETE ON attendance_records BEGIN SELECT RAISE(ABORT, 'boom'); END"
      )
      .run();
    try {
      const r = await t.api('DELETE', `/api/attendance/${id}`, U.boss.token);
      expect(r.status).toBe(500);
      await new Promise((resolve2) => setImmediate(resolve2));
      expect(unhandled).not.toHaveBeenCalled();
      expect(rec(id)).toBeTruthy();
      expect(logs('ATTENDANCE_DELETE')).toHaveLength(0);
    } finally {
      t.db.db.prepare('DROP TRIGGER boom').run();
      process.off('unhandledRejection', unhandled);
      errSpy.mockRestore();
    }
  });

  test('稽核含刪除前的整筆內容', async () => {
    const id = insertRecord(U.empA, {
      clock_in: CI,
      clock_out: `${day}T09:00:00.000Z`,
      duration_minutes: 540,
    });
    await t.api('DELETE', `/api/attendance/${id}`, U.mgr.token);
    const d = JSON.parse(logs('ATTENDANCE_DELETE')[0].details);
    expect(d).toMatchObject({ recordId: id, userId: U.empA.id, date: day, after: null });
    expect(d.before).toMatchObject({ id, clock_in: CI, duration_minutes: 540 });
  });
});

describe('佔位值：也比對目前存的 clock_out（先改過上班時間的待補登紀錄）', () => {
  test('PUT /:id：先只把上班改到 07:00，再把舊分頁預填的佔位值（原 clock_out）送回 → 仍視為沒提供下班、旗標保留、工時 0', async () => {
    const id = pending();
    const r1 = await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: `${day}T07:00:00`,
    });
    expect(r1.status).toBe(200);
    expect(rec(id).clock_out).toBe(CI);
    // 舊分頁送回原本的佔位值（CI＝08:00 +8）與新的上班時間
    const r2 = await t.api('PUT', `/api/attendance/${id}`, U.boss.token, {
      clock_in: `${day}T07:00:00`,
      clock_out: `${day}T08:00:00`,
    });
    expect(r2.status).toBe(200);
    expect(r2.body.clockOutIgnored).toBe(true);
    const row = rec(id);
    expect(row.clockout_missing).toBe(1);
    expect(row.duration_minutes).toBe(0);
    expect(row.clock_out).toBe(CI);
  });

  test('PUT /manual/:id：同理（待補登的補登紀錄）', async () => {
    const id = pending(U.empA, { is_manual: true, manual_by: U.boss.id, manual_reason: 'x' });
    await t.api('PUT', `/api/attendance/manual/${id}`, U.boss.token, {
      clockIn: '07:00',
      reason: 'y',
    });
    const r = await t.api('PUT', `/api/attendance/manual/${id}`, U.boss.token, {
      clockIn: '07:00',
      clockOut: '08:00',
      reason: 'z',
    });
    expect(r.status).toBe(200);
    expect(r.body.clockOutIgnored).toBe(true);
    expect(rec(id).clockout_missing).toBe(1);
  });
});

describe('經理的處理範圍', () => {
  const allRows = (user) =>
    t.dbAll('SELECT * FROM attendance_records WHERE user_id = ? ORDER BY id', [user.id]);

  test.each([
    ['自己', () => U.mgr, '不能處理自己的打卡紀錄'],
    ['另一位經理', () => U.mgr2, '請由老闆處理'],
    ['老闆', () => U.boss, '請由老闆處理'],
  ])('經理對%s：四個入口都回 403 且資料不變', async (_n, who, msg) => {
    const target = who();
    const pendId = pending(target);
    const prev = addDays(day, -1);
    const manualId = insertRecord(target, {
      date: prev,
      clock_in: `${prev}T01:00:00.000Z`,
      clock_out: `${prev}T09:00:00.000Z`,
      duration_minutes: 480,
      is_manual: true,
      manual_by: U.boss.id,
      manual_reason: '原補登',
    });
    const before = allRows(target);
    const logsBefore = t.dbAll('SELECT * FROM system_logs ORDER BY rowid');
    const calls = [
      () => resolve(U.mgr, pendId, { clockOut: '18:00', reason: 'x' }),
      // 同日有待補登：POST /manual 內部轉 resolveMissing
      () =>
        t.api('POST', '/api/attendance/manual', U.mgr.token, {
          userId: target.id,
          date: day,
          clockIn: '09:00',
          clockOut: '18:00',
          reason: 'x',
        }),
      // 該日沒有紀錄：走新增
      () =>
        t.api('POST', '/api/attendance/manual', U.mgr.token, {
          userId: target.id,
          date: addDays(day, -2),
          clockIn: '09:00',
          clockOut: '18:00',
          reason: 'x',
        }),
      () =>
        t.api('PUT', `/api/attendance/manual/${manualId}`, U.mgr.token, {
          clockIn: '10:00',
          clockOut: '19:00',
          reason: 'y',
        }),
      () => t.api('DELETE', `/api/attendance/${manualId}`, U.mgr.token),
      () => t.api('DELETE', `/api/attendance/${pendId}`, U.mgr.token),
    ];
    for (const call of calls) {
      const r = await call();
      expect(r.status).toBe(403);
      expect(r.body.error).toBe(msg);
    }
    expect(allRows(target)).toEqual(before);
    expect(t.dbAll('SELECT * FROM system_logs ORDER BY rowid')).toEqual(logsBefore);
  });

  test('經理仍可處理一般員工與主管', async () => {
    const body = { clockOut: '18:00', reason: 'x' };
    expect((await resolve(U.mgr, pending(U.empA), body)).status).toBe(200);
    expect((await resolve(U.mgr, pending(U.supA), body)).status).toBe(200);
  });

  test('老闆可處理自己與經理', async () => {
    const body = { clockOut: '18:00', reason: 'x' };
    expect((await resolve(U.boss, pending(U.boss), body)).status).toBe(200);
    expect((await resolve(U.boss, pending(U.mgr), body)).status).toBe(200);
  });

  test('經理可刪除已刪帳號者留下的紀錄', async () => {
    const id = insertRecord(
      { id: 'ghost-user' },
      { clock_in: CI, clock_out: `${day}T09:00:00.000Z`, duration_minutes: 540 }
    );
    const r = await t.api('DELETE', `/api/attendance/${id}`, U.mgr.token);
    expect(r.status).toBe(200);
    expect(rec(id)).toBeFalsy();
  });
});
