/**
 * 補登申請的確認、退回與自動結案（Task 3）。
 * 只用本機暫存資料庫。時間：日期取今天（營業時區），現在固定為「今天 14:00（+8）」；
 * 走 HTTP 的測試用 jest.spyOn(Date, 'now') 只在請求期間固定。
 */
const { createTestApp, addDays, taipeiToday } = require('./helpers/testApp');
const { attendanceRoutes } = require('../dist/routes/attendance');
const calc = require('../dist/utils/attendance-calc');
const attendanceStore = require('../dist/utils/attendance-store');
const store = require('../dist/utils/punch-fix-store');

const T = taipeiToday();
const Y = addDays(T, -1);
const NOW = Date.parse(`${T}T14:00:00+08:00`);
const iso = (date, hm) => calc.toStoredIso(date, hm);

let t;
let raw;
let U;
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
beforeEach(async () => {
  for (const tbl of ['attendance_records', 'system_logs', 'leave_requests', 'schedules', 'users']) {
    raw.prepare(`DELETE FROM ${tbl}`).run();
  }
  raw.prepare('DROP TABLE IF EXISTS attendance_shift_rules').run();
  store.ensureTables(t.db);
  raw.prepare('DELETE FROM attendance_fix_requests').run();
  raw.prepare('DELETE FROM attendance_fix_prompts').run();
  U = {
    boss: await t.makeUser({ role: 'BOSS', department: 'Management', name: '老闆' }),
    mgr: await t.makeUser({ role: 'MANAGER', department: 'Management', name: '經理' }),
    mgr2: await t.makeUser({ role: 'MANAGER', department: 'Management', name: '經理二' }),
    supA: await t.makeUser({ role: 'SUPERVISOR', department: 'A', name: '主管A' }),
    supA2: await t.makeUser({ role: 'SUPERVISOR', department: 'A', name: '主管A二' }),
    supB: await t.makeUser({ role: 'SUPERVISOR', department: 'B', name: '主管B' }),
    empA: await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: '員工A' }),
    empA2: await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: '員工A二' }),
    empPerm: await t.makeUser({
      role: 'EMPLOYEE',
      department: 'A',
      name: '有權限員工',
      permissions: ['APPROVE_LEAVES'],
    }),
  };
});

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
function insertRecord(user, o = {}) {
  const id = o.id || `rec-${++seq}`;
  raw
    .prepare(
      `INSERT INTO attendance_records
       (id,user_id,date,clock_in,clock_out,duration_minutes,status,is_manual,manual_by,manual_reason,clockout_missing)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      id,
      user.id,
      o.date,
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
// 待補登：clock_out 是複製 clock_in 的佔位值
function pendingRecord(user, date, hm, extra = {}) {
  const i = iso(date, hm);
  return insertRecord(user, {
    date,
    clock_in: i,
    clock_out: i,
    duration_minutes: 0,
    clockout_missing: 1,
    ...extra,
  });
}
const recRow = (id) => raw.prepare('SELECT * FROM attendance_records WHERE id = ?').get(id);
const allRecords = () =>
  JSON.stringify(raw.prepare('SELECT * FROM attendance_records ORDER BY id').all());
const reqRow = (id) => raw.prepare('SELECT * FROM attendance_fix_requests WHERE id = ?').get(id);
const reqRows = () => raw.prepare('SELECT * FROM attendance_fix_requests ORDER BY id').all();
const logs = (action) =>
  raw.prepare('SELECT * FROM system_logs WHERE action = ? ORDER BY rowid').all(action);
const userRow = (u) => raw.prepare('SELECT * FROM users WHERE id = ?').get(u.id);

const submit = (actor, o) => store.submit(t.db, { actor, nowMs: NOW, reason: '忘記打卡', ...o });
// 員工送出漏下班卡申請（預設昨天 20:00 的待補登，申請 21:00 下班）
function clockOutReq(user, { date = Y, inHm = '20:00', outHm = '21:00', outDate } = {}) {
  const recordId = pendingRecord(user, date, inHm);
  const r = submit(user, { kind: 'CLOCK_OUT', recordId, clockOut: outHm, clockOutDate: outDate });
  expect(r.ok).toBe(true);
  return { recordId, request: r.request };
}
function fullDayReq(user, { date = Y, inHm = '09:00', outHm = '12:00', outDate } = {}) {
  const r = submit(user, {
    kind: 'FULL_DAY',
    date,
    clockIn: inHm,
    clockOut: outHm,
    clockOutDate: outDate,
  });
  expect(r).toMatchObject({ ok: true });
  return r.request;
}
const approve = (actor, req, extra = {}) =>
  store.approve(t.db, { actor, id: req.id, version: req.version, nowMs: NOW, ...extra });
const reject = (actor, req, extra = {}) =>
  store.reject(t.db, {
    actor,
    id: req.id,
    version: req.version,
    reason: '時間不對',
    nowMs: NOW,
    ...extra,
  });

async function withNow(fn) {
  const spy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
  try {
    return await fn();
  } finally {
    spy.mockRestore();
  }
}
const api = (method, path, user, body) =>
  withNow(() => t.api(method, `/api/attendance${path}`, user && user.token, body));

// 直接寫一張待確認的整天申請（權限表用，不經過 submit）
function directFullDayReq(user, status = 'PENDING') {
  const id = `direct-${++seq}`;
  raw
    .prepare(
      `INSERT INTO attendance_fix_requests
       (id,user_id,kind,record_id,date,orig_clock_in,clock_in,clock_out,reason,status,version,created_at,updated_at,self_handled)
       VALUES (?,?,'FULL_DAY',NULL,?,NULL,?,?,'原因',?,1,'c','u',0)`
    )
    .run(id, user.id, Y, iso(Y, '09:00'), iso(Y, '12:00'), status);
  return { id, version: 1 };
}

// ---------------------------------------------------------------------------
// 權限
// ---------------------------------------------------------------------------
const PERM_ROWS = [
  // [說明, 申請人, 確認人, 可以嗎]
  ['員工←同部門主管', 'empA', 'supA', true],
  ['員工←別部門主管', 'empA', 'supB', false],
  ['員工←經理', 'empA', 'mgr', true],
  ['員工←另一位經理', 'empA', 'mgr2', true],
  ['員工←老闆', 'empA', 'boss', true],
  ['員工←同部門其他員工', 'empA', 'empA2', false],
  ['員工←自己', 'empA', 'empA', false],
  ['主管←另一位同部門主管', 'supA', 'supA2', false],
  ['主管←別部門主管', 'supA', 'supB', false],
  ['主管←經理', 'supA', 'mgr', true],
  ['主管←老闆', 'supA', 'boss', true],
  ['主管←自己', 'supA', 'supA', false],
  ['經理←另一位經理', 'mgr', 'mgr2', false],
  ['經理←主管', 'mgr', 'supA', false],
  ['經理←老闆', 'mgr', 'boss', true],
  ['經理←自己', 'mgr', 'mgr', false],
  ['老闆←經理', 'boss', 'mgr', false],
  ['老闆←主管', 'boss', 'supA', false],
  ['老闆←自己', 'boss', 'boss', false],
];

describe('權限', () => {
  test.each(PERM_ROWS.map(([label, a, b, ok]) => ({ label, a, b, ok })))(
    '權限表：員工←同部門主管/經理/老闆；主管←經理/老闆；經理←老闆；其餘 403 [$label]',
    ({ a, b, ok }) => {
      const req = directFullDayReq(U[a]);
      expect(store.canReview(U[b], userRow(U[a]))).toBe(ok);
      const recBefore = allRecords();
      const res = approve(U[b], req);
      if (ok) {
        expect(res.ok).toBe(true);
        expect(res.request.status).toBe('APPROVED');
      } else {
        expect(res).toEqual({ ok: false, status: 403, error: '沒有權限處理這筆' });
        expect(reqRow(req.id)).toMatchObject({ status: 'PENDING', version: 1, decided_by: null });
        expect(allRecords()).toBe(recBefore);
        // 退回同樣擋下
        expect(reject(U[b], req)).toEqual({ ok: false, status: 403, error: '沒有權限處理這筆' });
        expect(reqRow(req.id)).toMatchObject({ status: 'PENDING', version: 1 });
      }
    }
  );

  test('canReview：申請人帳號不存在回 false', () => {
    expect(store.canReview(U.boss, undefined)).toBe(false);
    expect(store.canReview(U.boss, null)).toBe(false);
  });

  test('有「審核假期」權限的一般員工不能確認補登', () => {
    const req = directFullDayReq(U.empA);
    const recBefore = allRecords();
    expect(approve(U.empPerm, req)).toEqual({ ok: false, status: 403, error: '沒有權限處理這筆' });
    expect(reject(U.empPerm, req)).toEqual({ ok: false, status: 403, error: '沒有權限處理這筆' });
    expect(reqRow(req.id)).toMatchObject({ status: 'PENDING', version: 1 });
    expect(allRecords()).toBe(recBefore);
  });
});

// ---------------------------------------------------------------------------
// 確認
// ---------------------------------------------------------------------------
describe('approve', () => {
  test('確認漏下班卡：clock_out、duration_minutes 730、clockout_missing 0、manual_by 為確認人、manual_reason 為員工原因、申請為 APPROVED 而非 SUPERSEDED', () => {
    const { recordId, request } = clockOutReq(U.empA, { outHm: '08:10', outDate: T });
    const res = approve(U.supA, request);
    expect(res.ok).toBe(true);
    expect(res.closedFixIds).toEqual([]);
    expect(res.request).toMatchObject({ id: request.id, status: 'APPROVED', version: 2 });
    expect(res.record).toMatchObject({ id: recordId, durationMinutes: 730 });

    const rec = recRow(recordId);
    expect(rec).toMatchObject({
      clock_out: iso(T, '08:10'),
      duration_minutes: 730,
      work_hours: 12.17,
      status: 'OFFLINE',
      clockout_missing: 0,
      is_manual: 1,
      manual_by: U.supA.id,
      manual_reason: '忘記打卡',
      clock_in: iso(Y, '20:00'),
    });
    expect(reqRow(request.id)).toMatchObject({
      status: 'APPROVED',
      version: 2,
      decided_by: U.supA.id,
      result_record_id: recordId,
      self_handled: 0,
      seen_at: null,
    });
    expect(reqRow(request.id).decided_at).toBeTruthy();
  });

  test('確認整天夜班 20:00→隔天 08:10：clock_in、clock_out 的 UTC 值與 730 分鐘都正確，date 為上班日', () => {
    const request = fullDayReq(U.empA, { inHm: '20:00', outHm: '08:10', outDate: T });
    const res = approve(U.mgr, request);
    expect(res.ok).toBe(true);
    const rows = raw.prepare('SELECT * FROM attendance_records WHERE user_id = ?').all(U.empA.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      date: Y,
      clock_in: iso(Y, '20:00'),
      clock_out: iso(T, '08:10'),
      duration_minutes: 730,
      status: 'OFFLINE',
      is_manual: 1,
      manual_by: U.mgr.id,
      manual_reason: '忘記打卡',
      clockout_missing: 0,
    });
    expect(reqRow(request.id)).toMatchObject({
      status: 'APPROVED',
      result_record_id: rows[0].id,
      decided_by: U.mgr.id,
    });
    expect(res.record.id).toBe(rows[0].id);
  });

  test('早上補 08:30–12:00 確認後：/today 的首次打卡為 08:30，遲到判斷改變', async () => {
    // 今天 12:00 才上班（進行中），部門規則 09:00
    insertRecord(U.empA, { date: T, clock_in: iso(T, '12:00') });
    expect(
      (await api('PUT', '/shift-rules/A', U.boss, { startTime: '09:00', graceMinutes: 0 })).status
    ).toBe(200);
    const rowOf = (body) => body.rows.find((r) => r.userId === U.empA.id);
    const before = rowOf((await api('GET', '/today', U.boss)).body);
    expect(before).toMatchObject({ firstClockInAt: iso(T, '12:00'), late: true, lateMinutes: 180 });

    const request = fullDayReq(U.empA, { date: T, inHm: '08:30', outHm: '12:00' });
    // 申請未確認前，總覽不變
    expect(rowOf((await api('GET', '/today', U.boss)).body).firstClockInAt).toBe(iso(T, '12:00'));
    expect(approve(U.supA, request).ok).toBe(true);

    const after = rowOf((await api('GET', '/today', U.boss)).body);
    expect(after.firstClockInAt).toBe(iso(T, '08:30'));
    expect(after).toMatchObject({ late: false, lateMinutes: null });
  });

  test('先後確認兩次：第二次 409；該員工當天 SUM(duration_minutes) 只有一班', () => {
    const full = fullDayReq(U.empA, { inHm: '08:00', outHm: '12:00' });
    expect(approve(U.supA, full).ok).toBe(true);
    expect(approve(U.supA, full)).toEqual({
      ok: false,
      status: 409,
      error: '這筆已變更，請重新整理',
    });
    // 第二次用新版本號也一樣（已不是 PENDING）
    expect(approve(U.mgr, { id: full.id, version: 2 })).toMatchObject({ ok: false, status: 409 });
    const sum = (user) =>
      raw
        .prepare(
          'SELECT SUM(duration_minutes) AS m, COUNT(*) AS n FROM attendance_records WHERE user_id = ? AND date = ?'
        )
        .get(user.id, Y);
    expect(sum(U.empA)).toEqual({ m: 240, n: 1 });

    const { recordId, request } = clockOutReq(U.empA2, { inHm: '20:00', outHm: '21:00' });
    expect(approve(U.supA, request).ok).toBe(true);
    expect(approve(U.supA, request)).toMatchObject({ ok: false, status: 409 });
    expect(sum(U.empA2)).toEqual({ m: 60, n: 1 });
    expect(recRow(recordId).duration_minutes).toBe(60);
  });

  test('A 確認後 B 用舊 version 退回：409，申請仍 APPROVED', () => {
    const { request } = clockOutReq(U.empA);
    expect(approve(U.supA, request).ok).toBe(true);
    expect(reject(U.mgr, request)).toEqual({
      ok: false,
      status: 409,
      error: '這筆已變更，請重新整理',
    });
    expect(reqRow(request.id)).toMatchObject({
      status: 'APPROVED',
      decided_by: U.supA.id,
      decision_note: null,
    });
  });

  test('員工修改後用舊 version 確認：409，打卡紀錄不變', () => {
    const { request } = clockOutReq(U.empA);
    const edited = store.edit(t.db, {
      actor: U.empA,
      id: request.id,
      version: 1,
      clockOut: '22:00',
      reason: '改了時間',
      nowMs: NOW,
    });
    expect(edited.ok).toBe(true);
    const recBefore = allRecords();
    expect(approve(U.supA, request)).toEqual({
      ok: false,
      status: 409,
      error: '這筆已變更，請重新整理',
    });
    expect(allRecords()).toBe(recBefore);
    expect(reqRow(request.id)).toMatchObject({ status: 'PENDING', version: 2, decided_by: null });
  });

  test('老闆改上班時間 → 確認回 CLOCK_IN_CHANGED → 退回 → 員工重送 → 可以確認', () => {
    const { recordId, request } = clockOutReq(U.empA);
    // 老闆把上班時間改成 19:00（仍是待補登，clock_out 仍是佔位值）
    raw
      .prepare('UPDATE attendance_records SET clock_in = ? WHERE id = ?')
      .run(iso(Y, '19:00'), recordId);
    const recBefore = allRecords();

    const changed = approve(U.supA, request);
    expect(changed).toEqual({
      ok: false,
      status: 409,
      code: 'CLOCK_IN_CHANGED',
      error: '上班時間已被修改，請退回讓員工重送',
    });
    expect(reqRow(request.id)).toMatchObject({ status: 'PENDING', version: 1 });
    expect(allRecords()).toBe(recBefore);

    const rej = reject(U.supA, request, { reason: '上班時間改過了，請重送' });
    expect(rej.ok).toBe(true);
    expect(rej.request).toMatchObject({ status: 'REJECTED', version: 2 });
    expect(allRecords()).toBe(recBefore);

    const again = submit(U.empA, {
      kind: 'CLOCK_OUT',
      recordId,
      clockOut: '21:00',
      reason: '重送',
    });
    expect(again.ok).toBe(true);
    expect(again.request).toMatchObject({ id: request.id, status: 'PENDING', version: 3 });
    expect(reqRow(request.id).orig_clock_in).toBe(iso(Y, '19:00'));

    const ok = approve(U.supA, again.request);
    expect(ok.ok).toBe(true);
    expect(recRow(recordId)).toMatchObject({
      clock_in: iso(Y, '19:00'),
      clock_out: iso(Y, '21:00'),
      duration_minutes: 120,
      clockout_missing: 0,
      manual_reason: '重送',
    });
  });

  test('上班時間是無時區舊格式的紀錄可以確認', () => {
    const recordId = insertRecord(U.empA, {
      date: Y,
      clock_in: `${Y}T20:00:00`, // 無時區：當 +8
      clock_out: `${Y}T20:00:00`,
      duration_minutes: 0,
      clockout_missing: 1,
    });
    const sub = submit(U.empA, { kind: 'CLOCK_OUT', recordId, clockOut: '21:00' });
    expect(sub.ok).toBe(true);
    const res = approve(U.supA, sub.request);
    expect(res.ok).toBe(true);
    expect(recRow(recordId)).toMatchObject({
      clock_in: `${Y}T20:00:00`, // 上班時間不動
      clock_out: iso(Y, '21:00'),
      duration_minutes: 60,
      clockout_missing: 0,
    });
  });

  test('送出後開了會重疊的班：確認 400，申請仍 PENDING、打卡紀錄不變', () => {
    const request = fullDayReq(U.empA, { inHm: '09:00', outHm: '12:00' });
    // 送出後才冒出一班 11:00–13:00（繞過 API 直接寫，不會自動結案）
    insertRecord(U.empA, {
      date: Y,
      clock_in: iso(Y, '11:00'),
      clock_out: iso(Y, '13:00'),
      duration_minutes: 120,
    });
    const recBefore = allRecords();
    const res = approve(U.supA, request);
    expect(res).toEqual({
      ok: false,
      status: 400,
      error: `${Number(Y.slice(5, 7))}/${Number(Y.slice(8, 10))} 11:00 已有上班卡，下班時間請填 11:00 或更早`,
    });
    expect(reqRow(request.id)).toMatchObject({ status: 'PENDING', version: 1, decided_by: null });
    expect(allRecords()).toBe(recBefore);
  });

  test('確認時重跑時間檢查：下班晚於現在、申請在 16 小時內以外都不寫入', () => {
    const { recordId, request } = clockOutReq(U.empA, { outHm: '21:00' });
    // 現在往回撥到申請的下班時間之前
    const early = Date.parse(`${Y}T20:30:00+08:00`);
    const recBefore = allRecords();
    expect(approve(U.supA, request, { nowMs: early })).toEqual({
      ok: false,
      status: 400,
      error: '下班時間不可晚於現在',
    });
    expect(allRecords()).toBe(recBefore);
    expect(reqRow(request.id).status).toBe('PENDING');
    expect(recRow(recordId).clockout_missing).toBe(1);
  });

  test('approve 與自動結案把 seen_at 清成 NULL', () => {
    const { request } = clockOutReq(U.empA);
    raw.prepare('UPDATE attendance_fix_requests SET seen_at = ? WHERE id = ?').run('x', request.id);
    expect(approve(U.supA, request).ok).toBe(true);
    expect(reqRow(request.id).seen_at).toBeNull();

    const other = clockOutReq(U.empA2);
    raw
      .prepare('UPDATE attendance_fix_requests SET seen_at = ? WHERE id = ?')
      .run('x', other.request.id);
    expect(
      attendanceStore.resolveMissing(t.db, {
        id: other.recordId,
        clockOut: '22:00',
        reason: '直接補',
        actor: U.supA,
        nowMs: NOW,
      }).ok
    ).toBe(true);
    expect(reqRow(other.request.id)).toMatchObject({ status: 'SUPERSEDED', seen_at: null });
  });

  test.each(['writeClockOut', 'insertShift'])('%s 途中失敗：申請狀態一併回復', (fn) => {
    let request;
    let recordId = null;
    if (fn === 'writeClockOut') {
      ({ recordId, request } = clockOutReq(U.empA));
    } else {
      request = fullDayReq(U.empA);
    }
    const recBefore = allRecords();
    const reqBefore = JSON.stringify(reqRows());
    const logCount = () => raw.prepare('SELECT COUNT(*) AS n FROM system_logs').get().n;
    const logsBefore = logCount();

    // 打卡紀錄寫完、結案時才失敗（afterRecordWrite 查「該紀錄的 CLOCK_OUT 申請」那句）
    const origPrepare = raw.prepare.bind(raw);
    const spy = jest.spyOn(raw, 'prepare').mockImplementation((sql) => {
      if (
        /WHERE kind = 'CLOCK_OUT' AND record_id = \? AND status IN \('PENDING', 'REJECTED'\)/.test(
          sql
        )
      ) {
        throw new Error('boom');
      }
      return origPrepare(sql);
    });
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let res;
    try {
      res = approve(U.supA, request);
    } finally {
      spy.mockRestore();
      errSpy.mockRestore();
    }
    expect(res.ok).toBe(false);
    expect(res.status).toBe(500);

    // 從資料庫重新讀取：申請與打卡紀錄都沒變，稽核也一併回復
    expect(JSON.stringify(reqRows())).toBe(reqBefore);
    expect(reqRow(request.id)).toMatchObject({
      status: 'PENDING',
      version: 1,
      decided_by: null,
      decided_at: null,
      result_record_id: null,
    });
    expect(allRecords()).toBe(recBefore);
    if (recordId) expect(recRow(recordId).clockout_missing).toBe(1);
    expect(logCount()).toBe(logsBefore);

    // 回復後可以正常確認
    expect(approve(U.supA, request).ok).toBe(true);
  });

  test.each(['writeClockOut', 'insertShift'])(
    '%s 先改了紀錄再回 ok:false：approve 回 409，申請與打卡紀錄逐欄不變',
    (fn) => {
      const { request } =
        fn === 'writeClockOut' ? clockOutReq(U.empA) : { request: fullDayReq(U.empA) };
      const recBefore = allRecords();
      const reqBefore = JSON.stringify(reqRows());
      const logCount = () => raw.prepare('SELECT COUNT(*) AS n FROM system_logs').get().n;
      const logsBefore = logCount();
      const orig = attendanceStore[fn];
      const spy = jest.spyOn(attendanceStore, fn).mockImplementation((...args) => {
        orig(...args); // 真的把紀錄寫了
        return { ok: false, status: 409, error: '這筆已被處理，請重新整理' };
      });
      let res;
      try {
        res = approve(U.supA, request);
      } finally {
        spy.mockRestore();
      }
      expect(res).toEqual({ ok: false, status: 409, error: '這筆已被處理，請重新整理' });
      expect(JSON.stringify(reqRows())).toBe(reqBefore);
      expect(reqRow(request.id)).toMatchObject({ status: 'PENDING', version: 1, decided_by: null });
      expect(allRecords()).toBe(recBefore);
      expect(logCount()).toBe(logsBefore);
    }
  );

  test('一般員工對已刪帳號者的申請呼叫 approve／reject：403，申請狀態不變', () => {
    const request = fullDayReq(U.empA);
    raw.prepare('DELETE FROM users WHERE id = ?').run(U.empA.id);
    const before = JSON.stringify(reqRows());
    const noPerm = { ok: false, status: 403, error: '沒有權限處理這筆' };
    expect(approve(U.empPerm, request)).toEqual(noPerm);
    expect(reject(U.empPerm, request)).toEqual(noPerm);
    expect(approve(U.empA2, request)).toEqual(noPerm);
    expect(approve(undefined, request)).toEqual(noPerm);
    expect(JSON.stringify(reqRows())).toBe(before);
    expect(reqRow(request.id).status).toBe('PENDING');
    expect(logs('ATTENDANCE_FIX_SUPERSEDE')).toHaveLength(0);
  });

  test('稽核寫入失敗不影響確認；處理人、時間、結果存在申請表', () => {
    const { request } = clockOutReq(U.empA);
    raw.prepare('DROP TABLE system_logs').run();
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let res;
    try {
      res = approve(U.supA, request);
    } finally {
      errSpy.mockRestore();
      raw
        .prepare(
          'CREATE TABLE system_logs (id TEXT PRIMARY KEY, timestamp TEXT, user_id TEXT, user_name TEXT, action TEXT, details TEXT, level TEXT)'
        )
        .run();
    }
    expect(res.ok).toBe(true);
    expect(reqRow(request.id)).toMatchObject({ status: 'APPROVED', decided_by: U.supA.id });
    expect(reqRow(request.id).decided_at).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// 退回
// ---------------------------------------------------------------------------
describe('reject', () => {
  test('退回必填理由；退回不改打卡紀錄；APPROVED／WITHDRAWN 的單不能再確認或退回', () => {
    const { request } = clockOutReq(U.empA);
    const recBefore = allRecords();
    for (const reason of [undefined, '', '   ', null]) {
      expect(reject(U.supA, request, { reason })).toMatchObject({ ok: false, status: 400 });
    }
    expect(reject(U.supA, request, { reason: 'x'.repeat(201) })).toMatchObject({
      ok: false,
      status: 400,
    });
    expect(reqRow(request.id)).toMatchObject({ status: 'PENDING', version: 1 });

    const rej = reject(U.supA, request, { reason: '  時間不對  ' });
    expect(rej.ok).toBe(true);
    expect(rej.request).toMatchObject({ status: 'REJECTED', version: 2, decisionNote: '時間不對' });
    expect(reqRow(request.id)).toMatchObject({
      status: 'REJECTED',
      decided_by: U.supA.id,
      decision_note: '時間不對',
      seen_at: null,
    });
    expect(reqRow(request.id).decided_at).toBeTruthy();
    expect(allRecords()).toBe(recBefore);
    // 200 字可以
    const second = clockOutReq(U.empA2);
    expect(reject(U.supA, second.request, { reason: 'x'.repeat(200) }).ok).toBe(true);

    // 已退回的單版本號是 2；用舊版本號 409
    expect(approve(U.supA, request)).toMatchObject({ ok: false, status: 409 });
    expect(approve(U.supA, { id: request.id, version: 2 })).toMatchObject({
      ok: false,
      status: 409,
    });

    // APPROVED
    const third = clockOutReq(U.empPerm);
    expect(approve(U.supA, third.request).ok).toBe(true);
    const approved = { id: third.request.id, version: 2 };
    expect(approve(U.supA, approved)).toMatchObject({ ok: false, status: 409 });
    expect(reject(U.supA, approved)).toMatchObject({ ok: false, status: 409 });
    // WITHDRAWN
    const fourth = fullDayReq(U.empPerm, { date: addDays(Y, -1) });
    const wd = store.withdraw(t.db, { actor: U.empPerm, id: fourth.id, version: 1, nowMs: NOW });
    expect(wd.ok).toBe(true);
    const withdrawn = { id: fourth.id, version: wd.request.version };
    expect(approve(U.supA, withdrawn)).toMatchObject({ ok: false, status: 409 });
    expect(reject(U.supA, withdrawn)).toMatchObject({ ok: false, status: 409 });
    expect(reqRow(fourth.id).status).toBe('WITHDRAWN');
  });

  test('找不到申請 404', () => {
    expect(
      store.approve(t.db, { actor: U.boss, id: 'nope', version: 1, nowMs: NOW })
    ).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(
      store.reject(t.db, { actor: U.boss, id: 'nope', version: 1, reason: 'x', nowMs: NOW })
    ).toMatchObject({ ok: false, status: 404 });
  });
});

// ---------------------------------------------------------------------------
// 自動結案
// ---------------------------------------------------------------------------
describe('自動結案', () => {
  // 六個入口：處理原紀錄後，對應申請變 SUPERSEDED
  const ACTIONS = {
    resolve: (ctx) =>
      api('POST', `/${ctx.recordId}/resolve`, U.supA, { clockOut: '22:00', reason: '直接補' }),
    manual: () =>
      api('POST', '/manual', U.supA, {
        userId: U.empA.id,
        date: Y,
        clockIn: '20:00',
        clockOut: '22:00',
        reason: '直接補',
      }),
    'PUT /manual/:id': (ctx) =>
      api('PUT', `/manual/${ctx.recordId}`, U.supA, { clockOut: '22:00', reason: '改' }),
    'PUT /:id': (ctx) => api('PUT', `/${ctx.recordId}`, U.boss, { clock_out: iso(Y, '22:00') }),
    DELETE: (ctx) => api('DELETE', `/${ctx.recordId}`, U.supA),
    createManual: () =>
      withNow(async () =>
        attendanceStore.createManual(t.db, {
          userName: U.empA.name,
          date: Y,
          clockIn: '20:00',
          clockOut: '22:00',
          reason: '直接補',
          actor: U.supA,
          nowMs: NOW,
        })
      ),
  };

  test.each(['resolve', 'manual', 'PUT /manual/:id', 'PUT /:id', 'DELETE', 'createManual'])(
    '%s 處理後對應申請變 SUPERSEDED',
    async (name) => {
      // PUT /manual/:id 只收已補登過的紀錄，所以那一筆要是 is_manual
      const recordId = pendingRecord(
        U.empA,
        Y,
        '20:00',
        name === 'PUT /manual/:id' ? { is_manual: 1 } : {}
      );
      const sub = submit(U.empA, { kind: 'CLOCK_OUT', recordId, clockOut: '21:00' });
      expect(sub.ok).toBe(true);
      const actor = name === 'PUT /:id' ? U.boss : U.supA;

      const res = await ACTIONS[name]({ recordId });
      if (name === 'createManual') {
        expect(res).toMatchObject({ success: true, recordId });
        expect(res.closedFixIds).toEqual([sub.request.id]);
      } else {
        expect(res.status).toBe(200);
        // HTTP 回應內容不變：不帶 closedFixIds
        expect(JSON.stringify(res.body)).not.toContain('closedFixIds');
        expect(JSON.stringify(res.body)).not.toContain(sub.request.id);
      }
      expect(reqRow(sub.request.id)).toMatchObject({
        status: 'SUPERSEDED',
        version: 2,
        decided_by: actor.id,
        seen_at: null,
      });
      expect(reqRow(sub.request.id).decided_at).toBeTruthy();
      expect(logs('ATTENDANCE_FIX_SUPERSEDE')).toHaveLength(1);
      expect(JSON.parse(logs('ATTENDANCE_FIX_SUPERSEDE')[0].details)).toMatchObject({
        requestId: sub.request.id,
        before: { status: 'PENDING' },
        after: { status: 'SUPERSEDED' },
      });
      // 員工之後確認這張單：409，且不重複寫入
      expect(approve(U.supA, { id: sub.request.id, version: 2 })).toMatchObject({
        ok: false,
        status: 409,
      });
    }
  );

  test('已退回的漏下班卡申請，原紀錄被處理後也結案', () => {
    const { recordId, request } = clockOutReq(U.empA);
    expect(reject(U.supA, request).ok).toBe(true);
    const res = attendanceStore.resolveMissing(t.db, {
      id: recordId,
      clockOut: '22:00',
      reason: '直接補',
      actor: U.supA,
      nowMs: NOW,
    });
    expect(res.ok).toBe(true);
    expect(res.closedFixIds).toEqual([request.id]);
    expect(reqRow(request.id).status).toBe('SUPERSEDED');
    expect(reqRow(request.id).decision_note).toBe('時間不對'); // 保留原本的退回理由
  });

  test('已撤回與已確認的申請不被結案動到', () => {
    const { recordId, request } = clockOutReq(U.empA);
    expect(store.withdraw(t.db, { actor: U.empA, id: request.id, version: 1, nowMs: NOW }).ok).toBe(
      true
    );
    const done = clockOutReq(U.empA2);
    expect(approve(U.supA, done.request).ok).toBe(true);
    const res = attendanceStore.resolveMissing(t.db, {
      id: recordId,
      clockOut: '22:00',
      reason: '直接補',
      actor: U.supA,
      nowMs: NOW,
    });
    expect(res).toMatchObject({ ok: true, closedFixIds: [] });
    expect(reqRow(request.id).status).toBe('WITHDRAWN');
    expect(reqRow(done.request.id).status).toBe('APPROVED');
    expect(logs('ATTENDANCE_FIX_SUPERSEDE')).toHaveLength(0);
  });

  test('主管用 /manual 直接補了整天：被完整涵蓋的 FULL_DAY 申請（待確認與已退回）變 SUPERSEDED，部分重疊與不重疊的狀態不變', async () => {
    const a = fullDayReq(U.empA, { inHm: '09:00', outHm: '10:30' }); // 待確認、被涵蓋
    const b = fullDayReq(U.empA, { inHm: '13:00', outHm: '15:00' });
    expect(reject(U.supA, b).ok).toBe(true); // 已退回、被涵蓋（下班剛好相等）
    const e = fullDayReq(U.empA, { inHm: '14:00', outHm: '16:00' }); // 待確認、部分重疊（15:00–16:00 沒被涵蓋）
    const c = fullDayReq(U.empA, { inHm: '17:00', outHm: '18:00' }); // 不重疊
    const d = fullDayReq(U.empA2, { inHm: '09:00', outHm: '10:30' }); // 別人的，不動
    const w = fullDayReq(U.empA, { inHm: '08:30', outHm: '09:00' }); // 先撤回的，不動
    expect(store.withdraw(t.db, { actor: U.empA, id: w.id, version: 1, nowMs: NOW }).ok).toBe(true);

    const res = await api('POST', '/manual', U.supA, {
      userId: U.empA.id,
      date: Y,
      clockIn: '08:00',
      clockOut: '15:00',
      reason: '主管直接補',
    });
    expect(res.status).toBe(200);
    expect(res.body.mode).toBe('create');
    expect(reqRow(a.id)).toMatchObject({
      status: 'SUPERSEDED',
      decided_by: U.supA.id,
      seen_at: null,
    });
    expect(reqRow(b.id)).toMatchObject({ status: 'SUPERSEDED', decided_by: U.supA.id });
    expect(reqRow(c.id)).toMatchObject({ status: 'PENDING', version: 1, decided_by: null });
    expect(reqRow(d.id)).toMatchObject({ status: 'PENDING', version: 1 });
    expect(reqRow(e.id)).toMatchObject({ status: 'PENDING', version: 1, decided_by: null });
    expect(reqRow(w.id).status).toBe('WITHDRAWN');
    expect(logs('ATTENDANCE_FIX_SUPERSEDE')).toHaveLength(2);
    // 部分重疊的 e 確認時被擋（和剛補的班重疊），不會有人憑空少掉時數
    expect(approve(U.supA, e)).toMatchObject({ ok: false, status: 400 });
    expect(reqRow(e.id).status).toBe('PENDING');
    expect(approve(U.supA, c).ok).toBe(true);
  });

  test('老闆用 PUT /:id 把上午的班延長到部分蓋住下午申請：申請保持 PENDING，確認時回重疊的 400', async () => {
    const morning = insertRecord(U.empA, {
      date: Y,
      clock_in: iso(Y, '08:00'),
      clock_out: iso(Y, '12:00'),
      duration_minutes: 240,
    });
    const afternoon = fullDayReq(U.empA, { inHm: '13:00', outHm: '18:00' });
    const res = await api('PUT', `/${morning}`, U.boss, { clock_out: iso(Y, '13:30') });
    expect(res.status).toBe(200);
    expect(recRow(morning).clock_out).toBe(iso(Y, '13:30'));
    expect(reqRow(afternoon.id)).toMatchObject({ status: 'PENDING', version: 1, decided_by: null });
    expect(logs('ATTENDANCE_FIX_SUPERSEDE')).toHaveLength(0);
    const recBefore = allRecords();
    const r = approve(U.supA, afternoon);
    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(r.error).toMatch(/^和 \d+\/\d+ 08:00 的班重疊，請確認時間$/);
    expect(allRecords()).toBe(recBefore);
    expect(reqRow(afternoon.id).status).toBe('PENDING');
  });

  test('PUT /:id 把班延長到完整涵蓋下午申請（含剛好相等）：待確認與已退回都結案', async () => {
    const morning = insertRecord(U.empA, {
      date: Y,
      clock_in: iso(Y, '08:00'),
      clock_out: iso(Y, '12:00'),
      duration_minutes: 240,
    });
    const pending = fullDayReq(U.empA, { inHm: '13:00', outHm: '18:00' });
    const rejected = fullDayReq(U.empA, { inHm: '19:00', outHm: '20:00' });
    expect(reject(U.supA, rejected).ok).toBe(true);
    const res = await api('PUT', `/${morning}`, U.boss, { clock_out: iso(Y, '20:00') });
    expect(res.status).toBe(200);
    // 08:00–20:00 涵蓋 13:00–18:00，也涵蓋 19:00–20:00（下班剛好相等）
    expect(reqRow(pending.id).status).toBe('SUPERSEDED');
    expect(reqRow(rejected.id).status).toBe('SUPERSEDED');
  });

  test('PUT /:id：還沒簽退（非漏卡標記）的紀錄只送 clock_out，duration_minutes 一併算出', async () => {
    const open = insertRecord(U.empA, { date: Y, clock_in: iso(Y, '08:00') });
    const res = await api('PUT', `/${open}`, U.boss, { clock_out: iso(Y, '12:30') });
    expect(res.status).toBe(200);
    expect(recRow(open)).toMatchObject({ clock_out: iso(Y, '12:30'), duration_minutes: 270 });
    // 其他情況不變：已完整的紀錄只改 clock_in 時不重算（沿用既有行為）
    const done = insertRecord(U.empA2, {
      date: Y,
      clock_in: iso(Y, '08:00'),
      clock_out: iso(Y, '12:00'),
      duration_minutes: 240,
    });
    const res2 = await api('PUT', `/${done}`, U.boss, { clock_out: iso(Y, '13:00') });
    expect(res2.status).toBe(200);
    expect(recRow(done).duration_minutes).toBe(240);
  });

  test('老闆只改上班時間（仍待補登）：申請保持 PENDING', async () => {
    const { recordId, request } = clockOutReq(U.empA);
    const res = await api('PUT', `/${recordId}`, U.boss, { clock_in: iso(Y, '19:00') });
    expect(res.status).toBe(200);
    expect(recRow(recordId)).toMatchObject({ clock_in: iso(Y, '19:00'), clockout_missing: 1 });
    expect(reqRow(request.id)).toMatchObject({ status: 'PENDING', version: 1, decided_by: null });
    expect(logs('ATTENDANCE_FIX_SUPERSEDE')).toHaveLength(0);
  });

  test('模擬舊版後端直接改紀錄（不結案）：確認回 409，重新查資料庫申請確實是 SUPERSEDED', () => {
    const { recordId, request } = clockOutReq(U.empA);
    // 舊版後端：直接把紀錄補完，不碰申請表
    raw
      .prepare(
        "UPDATE attendance_records SET clock_out = ?, duration_minutes = 120, clockout_missing = 0, status = 'OFFLINE' WHERE id = ?"
      )
      .run(iso(Y, '22:00'), recordId);
    const recBefore = allRecords();

    const res = approve(U.supA, request);
    expect(res).toEqual({ ok: false, status: 409, error: '這筆已由主管直接處理' });
    expect(reqRow(request.id)).toMatchObject({
      status: 'SUPERSEDED',
      version: 2,
      decided_by: U.supA.id,
      seen_at: null,
    });
    expect(reqRow(request.id).decided_at).toBeTruthy();
    expect(allRecords()).toBe(recBefore);
    expect(logs('ATTENDANCE_FIX_SUPERSEDE')).toHaveLength(1);
    // 再確認一次：已不是 PENDING
    expect(approve(U.supA, { id: request.id, version: 2 })).toMatchObject({
      ok: false,
      status: 409,
    });
  });

  test('原紀錄被刪掉後確認：409 並結案', () => {
    const { recordId, request } = clockOutReq(U.empA);
    raw.prepare('DELETE FROM attendance_records WHERE id = ?').run(recordId);
    expect(approve(U.supA, request)).toEqual({
      ok: false,
      status: 409,
      error: '這筆已由主管直接處理',
    });
    expect(reqRow(request.id).status).toBe('SUPERSEDED');
  });

  test('申請人帳號已刪除：確認回 404，重新查資料庫申請確實是 SUPERSEDED', () => {
    const request = fullDayReq(U.empA);
    raw.prepare('DELETE FROM users WHERE id = ?').run(U.empA.id);
    const recBefore = allRecords();
    expect(approve(U.boss, request)).toEqual({
      ok: false,
      status: 404,
      error: '申請人帳號已不存在',
    });
    expect(reqRow(request.id)).toMatchObject({
      status: 'SUPERSEDED',
      version: 2,
      decided_by: U.boss.id,
      seen_at: null,
    });
    expect(reqRow(request.id).decided_at).toBeTruthy();
    expect(allRecords()).toBe(recBefore);
    expect(logs('ATTENDANCE_FIX_SUPERSEDE')).toHaveLength(1);
  });

  test('結案與確認之間：結案後用新版本號確認也是 409，打卡紀錄只有處理的那一筆', () => {
    const { recordId, request } = clockOutReq(U.empA);
    attendanceStore.resolveMissing(t.db, {
      id: recordId,
      clockOut: '22:00',
      reason: '直接補',
      actor: U.supA,
      nowMs: NOW,
    });
    const after = JSON.parse(JSON.stringify(reqRow(request.id)));
    expect(after.status).toBe('SUPERSEDED');
    expect(approve(U.mgr, { id: request.id, version: after.version })).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(recRow(recordId)).toMatchObject({ clock_out: iso(Y, '22:00'), manual_by: U.supA.id });
  });
});

// ---------------------------------------------------------------------------
// 老闆自己送出
// ---------------------------------------------------------------------------
describe('老闆與經理送出', () => {
  test('老闆自己送出立即生效且 self_handled=1；經理送出為 PENDING', () => {
    // 老闆：漏下班卡
    const recordId = pendingRecord(U.boss, Y, '20:00');
    const r = submit(U.boss, { kind: 'CLOCK_OUT', recordId, clockOut: '21:00' });
    expect(r.ok).toBe(true);
    expect(r.request).toMatchObject({ status: 'APPROVED', selfHandled: true, userId: U.boss.id });
    expect(r.closedFixIds).toEqual([]);
    expect(reqRow(r.request.id)).toMatchObject({
      status: 'APPROVED',
      self_handled: 1,
      decided_by: U.boss.id,
      result_record_id: recordId,
    });
    expect(reqRow(r.request.id).decided_at).toBeTruthy();
    expect(recRow(recordId)).toMatchObject({
      clock_out: iso(Y, '21:00'),
      duration_minutes: 60,
      clockout_missing: 0,
      is_manual: 1,
      manual_by: U.boss.id,
      manual_reason: '忘記打卡',
    });
    expect(logs('ATTENDANCE_FIX_SELF')).toHaveLength(1);
    expect(logs('ATTENDANCE_FIX_APPROVE')).toHaveLength(0);

    // 老闆：整天補登
    const full = submit(U.boss, { kind: 'FULL_DAY', date: Y, clockIn: '08:00', clockOut: '09:00' });
    expect(full.ok).toBe(true);
    expect(full.request).toMatchObject({ status: 'APPROVED', selfHandled: true });
    const bossRows = raw
      .prepare('SELECT * FROM attendance_records WHERE user_id = ? ORDER BY clock_in')
      .all(U.boss.id);
    expect(bossRows).toHaveLength(2);
    expect(bossRows[0]).toMatchObject({
      clock_in: iso(Y, '08:00'),
      duration_minutes: 60,
      manual_by: U.boss.id,
    });
    expect(reqRow(full.request.id).result_record_id).toBe(bossRows[0].id);
    expect(logs('ATTENDANCE_FIX_SELF')).toHaveLength(2);

    // 經理：進入待確認，打卡紀錄不動
    const mRec = pendingRecord(U.mgr, Y, '20:00');
    const recBefore = allRecords();
    const m = submit(U.mgr, { kind: 'CLOCK_OUT', recordId: mRec, clockOut: '21:00' });
    expect(m.ok).toBe(true);
    expect(m.request).toMatchObject({ status: 'PENDING', selfHandled: false });
    expect(m.closedFixIds).toBeUndefined();
    expect(allRecords()).toBe(recBefore);
    expect(logs('ATTENDANCE_FIX_SELF')).toHaveLength(2);
  });

  test('老闆送出途中失敗：申請與打卡紀錄一起回復', () => {
    const recordId = pendingRecord(U.boss, Y, '20:00');
    const recBefore = allRecords();
    const origPrepare = raw.prepare.bind(raw);
    const spy = jest.spyOn(raw, 'prepare').mockImplementation((sql) => {
      if (
        /WHERE kind = 'CLOCK_OUT' AND record_id = \? AND status IN \('PENDING', 'REJECTED'\)/.test(
          sql
        )
      ) {
        throw new Error('boom');
      }
      return origPrepare(sql);
    });
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let r;
    try {
      r = submit(U.boss, { kind: 'CLOCK_OUT', recordId, clockOut: '21:00' });
    } finally {
      spy.mockRestore();
      errSpy.mockRestore();
    }
    expect(r).toMatchObject({ ok: false, status: 500 });
    expect(reqRows()).toHaveLength(0);
    expect(allRecords()).toBe(recBefore);
    expect(logs('ATTENDANCE_FIX_SELF')).toHaveLength(0);
    expect(logs('ATTENDANCE_FIX_SUBMIT')).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 新表不存在
// ---------------------------------------------------------------------------
describe('新表不存在且建表失敗', () => {
  let t2;
  let raw2;
  let V;
  let execSpy;
  let errSpy;
  const has = (name) =>
    Boolean(raw2.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(name));

  beforeAll(async () => {
    t2 = await createTestApp({
      mount: (app) => {
        app.use('/api/attendance', attendanceRoutes);
      },
    });
    raw2 = t2.db.db;
  });
  afterAll(async () => {
    await t2.close();
  });
  beforeEach(async () => {
    for (const tbl of ['attendance_records', 'system_logs', 'users']) {
      raw2.prepare(`DELETE FROM ${tbl}`).run();
    }
    V = {
      boss: await t2.makeUser({ role: 'BOSS', department: 'Management', name: '老闆' }),
      emp: await t2.makeUser({ role: 'EMPLOYEE', department: 'A', name: '員工' }),
    };
    // 建表一律失敗（表本來就不存在）
    const origExec = raw2.exec.bind(raw2);
    execSpy = jest.spyOn(raw2, 'exec').mockImplementation((sql) => {
      if (/attendance_fix/.test(sql)) throw new Error('disk full');
      return origExec(sql);
    });
    errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    execSpy.mockRestore();
    errSpy.mockRestore();
  });

  const rec2 = (user, date, hm, extra = {}) => {
    const id = `r2-${++seq}`;
    const i = iso(date, hm);
    raw2
      .prepare(
        `INSERT INTO attendance_records (id,user_id,date,clock_in,clock_out,duration_minutes,status,clockout_missing)
         VALUES (?,?,?,?,?,?,?,?)`
      )
      .run(
        id,
        user.id,
        date,
        i,
        extra.out === undefined ? i : extra.out,
        extra.min === undefined ? 0 : extra.min,
        'OFFLINE',
        extra.missing === undefined ? 1 : extra.missing
      );
    return id;
  };
  const api2 = (method, path, user, body) =>
    withNow(() => t2.api(method, `/api/attendance${path}`, user.token, body));

  test.each(['resolve', 'manual', 'DELETE', 'PUT /:id', 'clock-in', 'today'])(
    '新表不存在且建表失敗：%s 照常成功',
    async (name) => {
      expect(has('attendance_fix_requests')).toBe(false);
      let res;
      if (name === 'resolve') {
        const id = rec2(V.emp, Y, '20:00');
        res = await api2('POST', `/${id}/resolve`, V.boss, { clockOut: '22:00', reason: '補' });
        expect(res.status).toBe(200);
        expect(raw2.prepare('SELECT * FROM attendance_records WHERE id = ?').get(id)).toMatchObject(
          {
            clock_out: iso(Y, '22:00'),
            clockout_missing: 0,
          }
        );
      } else if (name === 'manual') {
        res = await api2('POST', '/manual', V.boss, {
          userId: V.emp.id,
          date: Y,
          clockIn: '08:00',
          clockOut: '12:00',
          reason: '補',
        });
        expect(res.status).toBe(200);
        expect(res.body.mode).toBe('create');
        expect(raw2.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n).toBe(1);
      } else if (name === 'DELETE') {
        const id = rec2(V.emp, Y, '08:00', { out: iso(Y, '12:00'), min: 240, missing: 0 });
        res = await api2('DELETE', `/${id}`, V.boss);
        expect(res.status).toBe(200);
        expect(raw2.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n).toBe(0);
      } else if (name === 'PUT /:id') {
        const id = rec2(V.emp, Y, '20:00');
        res = await api2('PUT', `/${id}`, V.boss, { clock_out: iso(Y, '22:00') });
        expect(res.status).toBe(200);
        expect(
          raw2.prepare('SELECT * FROM attendance_records WHERE id = ?').get(id).clockout_missing
        ).toBe(0);
      } else if (name === 'clock-in') {
        res = await api2('POST', '/clock-in', V.emp, {});
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(raw2.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n).toBe(1);
      } else {
        rec2(V.emp, Y, '20:00');
        res = await api2('GET', '/today', V.boss);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
      }
      // 真的是「新表建不起來」的狀態
      expect(has('attendance_fix_requests')).toBe(false);
      if (!['clock-in', 'today'].includes(name)) expect(execSpy).toHaveBeenCalled(); // 這兩條本來就不碰補登表
    }
  );

  test('createManual 與 resolveMissing（直接呼叫）在建表失敗時照常成功', () => {
    const id = rec2(V.emp, Y, '20:00');
    const r = attendanceStore.resolveMissing(t2.db, {
      id,
      clockOut: '22:00',
      reason: '補',
      actor: V.boss,
      nowMs: NOW,
    });
    expect(r.ok).toBe(true);
    expect(r.closedFixIds).toEqual([]);
    const c = attendanceStore.createManual(t2.db, {
      userName: V.emp.name,
      date: addDays(Y, -1),
      clockIn: '08:00',
      clockOut: '09:00',
      reason: '補',
      actor: V.boss,
      nowMs: NOW,
    });
    expect(c.success).toBe(true);
    expect(has('attendance_fix_requests')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 稽核
// ---------------------------------------------------------------------------
describe('稽核', () => {
  test('確認、退回、自動結案都有對應稽核列，且申請表有處理人與時間', () => {
    const a = clockOutReq(U.empA);
    const b = clockOutReq(U.empA2);
    const c = clockOutReq(U.empPerm);

    expect(approve(U.supA, a.request).ok).toBe(true);
    expect(reject(U.supA, b.request, { reason: '不對' }).ok).toBe(true);
    expect(
      attendanceStore.resolveMissing(t.db, {
        id: c.recordId,
        clockOut: '22:00',
        reason: '直接補',
        actor: U.mgr,
        nowMs: NOW,
      }).ok
    ).toBe(true);

    const approveLog = logs('ATTENDANCE_FIX_APPROVE');
    expect(approveLog).toHaveLength(1);
    expect(approveLog[0]).toMatchObject({ user_id: U.supA.id });
    expect(JSON.parse(approveLog[0].details)).toMatchObject({
      requestId: a.request.id,
      userId: U.empA.id,
      recordId: a.recordId,
      before: { status: 'PENDING' },
      after: { status: 'APPROVED', decided_by: U.supA.id },
    });
    const rejectLog = logs('ATTENDANCE_FIX_REJECT');
    expect(rejectLog).toHaveLength(1);
    expect(JSON.parse(rejectLog[0].details)).toMatchObject({
      requestId: b.request.id,
      reason: '不對',
      after: { status: 'REJECTED', decision_note: '不對' },
    });
    const supLog = logs('ATTENDANCE_FIX_SUPERSEDE');
    expect(supLog).toHaveLength(1);
    expect(supLog[0]).toMatchObject({ user_id: U.mgr.id });
    expect(JSON.parse(supLog[0].details)).toMatchObject({ requestId: c.request.id });

    for (const r of [a, b, c]) {
      const row = reqRow(r.request.id);
      expect(row.decided_by).toBeTruthy();
      expect(row.decided_at).toBeTruthy();
    }
    expect(reqRow(a.request.id).decided_by).toBe(U.supA.id);
    expect(reqRow(c.request.id).decided_by).toBe(U.mgr.id);
  });

  test('resolveMissing、insertManual 對外回傳不變，只多一個 closedFixIds', () => {
    const { recordId } = clockOutReq(U.empA);
    const res = attendanceStore.resolveMissing(t.db, {
      id: recordId,
      clockOut: '22:00',
      reason: '補',
      actor: U.supA,
      nowMs: NOW,
    });
    expect(Object.keys(res).sort()).toEqual(['before', 'closedFixIds', 'ok', 'row']);
    const ins = attendanceStore.insertManual(t.db, {
      userId: U.empA2.id,
      date: Y,
      clockIn: '08:00',
      clockOut: '09:00',
      reason: '補',
      actor: U.supA,
      nowMs: NOW,
    });
    expect(Object.keys(ins).sort()).toEqual(['closedFixIds', 'ok', 'row']);
    expect(ins.closedFixIds).toEqual([]);
    // 失敗路徑的文字與狀態碼不變
    expect(
      attendanceStore.resolveMissing(t.db, {
        id: 'nope',
        clockOut: '22:00',
        reason: '補',
        actor: U.supA,
        nowMs: NOW,
      })
    ).toEqual({ ok: false, status: 404, error: '記錄不存在' });
  });
});
