/**
 * 補登申請的 HTTP API、今日總覽新欄位與即時通知（Task 4）。
 * 走真的 express（createTestApp 掛 attendanceRoutes）＋本機暫存資料庫＋假 wsServer。
 * 時間：日期取今天（營業時區），現在固定為「今天 14:00（+8）」；HTTP 呼叫只在請求期間固定 Date.now。
 */
const { createTestApp, addDays, taipeiToday } = require('./helpers/testApp');
const { attendanceRoutes } = require('../dist/routes/attendance');
const calc = require('../dist/utils/attendance-calc');
const store = require('../dist/utils/punch-fix-store');

const T = taipeiToday();
const Y = addDays(T, -1);
const NOW = Date.parse(`${T}T14:00:00+08:00`);
const DAY = 24 * 60 * 60 * 1000;
const iso = (date, hm) => calc.toStoredIso(date, hm);
const MSG_NO_PERM = '沒有權限處理這筆';

let t;
let raw;
let U;
let calls;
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
  calls = [];
  t.setWsServer({ broadcastToAll: (type, payload) => calls.push({ type, payload }) });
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
    empB: await t.makeUser({ role: 'EMPLOYEE', department: 'B', name: '員工B' }),
  };
});
afterEach(() => t.setWsServer(null));

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
async function withNow(fn, now = NOW) {
  const spy = jest.spyOn(Date, 'now').mockReturnValue(now);
  try {
    return await fn();
  } finally {
    spy.mockRestore();
  }
}
const api = (who, method, path, body) =>
  withNow(() => t.api(method, `/api/attendance${path}`, who && who.token, body));

function insertRecord(user, o = {}) {
  const id = o.id || `rec-${++seq}`;
  raw
    .prepare(
      `INSERT INTO attendance_records
       (id,user_id,date,clock_in,clock_out,duration_minutes,status,is_manual,manual_by,manual_at,manual_reason,clockout_missing)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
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
      o.manual_at || null,
      o.manual_reason || null,
      o.clockout_missing ? 1 : 0
    );
  return id;
}
// 待補登：clock_out 是複製 clock_in 的佔位值
function pendingRecord(user, date, hm) {
  const i = iso(date, hm);
  return insertRecord(user, {
    date,
    clock_in: i,
    clock_out: i,
    duration_minutes: 0,
    clockout_missing: 1,
  });
}
// 已完整的補登紀錄
function doneManual(user, date, inHm, outHm, extra = {}) {
  return insertRecord(user, {
    date,
    clock_in: iso(date, inHm),
    clock_out: iso(date, outHm),
    duration_minutes: calc.minutesBetween(
      Date.parse(iso(date, inHm)),
      Date.parse(iso(date, outHm))
    ),
    is_manual: 1,
    manual_by: U.supA.id,
    manual_at: new Date(NOW).toISOString(),
    ...extra,
  });
}
const recRow = (id) => raw.prepare('SELECT * FROM attendance_records WHERE id = ?').get(id);
const allRecords = () =>
  JSON.stringify(raw.prepare('SELECT * FROM attendance_records ORDER BY id').all());
const reqRow = (id) => raw.prepare('SELECT * FROM attendance_fix_requests WHERE id = ?').get(id);

// 走 HTTP 送出漏下班卡申請
async function sendClockOut(user, { date = Y, inHm = '20:00', outHm = '21:00', nowMs } = {}) {
  const recordId = pendingRecord(user, date, inHm);
  const r = await withNow(
    () =>
      t.api('POST', '/api/attendance/fixes', user.token, {
        kind: 'CLOCK_OUT',
        recordId,
        clockOut: outHm,
        reason: '忘記打卡',
      }),
    nowMs === undefined ? NOW : nowMs
  );
  expect(r.status).toBe(200);
  return { recordId, request: r.body.request };
}
// 直接用 store 造申請（可指定時間）
function storeClockOut(user, { date = Y, inHm = '20:00', outHm = '21:00', nowMs = NOW } = {}) {
  const recordId = pendingRecord(user, date, inHm);
  const r = store.submit(t.db, {
    actor: user,
    kind: 'CLOCK_OUT',
    recordId,
    clockOut: outHm,
    reason: '忘記打卡',
    nowMs,
  });
  expect(r.ok).toBe(true);
  return { recordId, request: r.request };
}
function storeFullDay(user, { date = Y, inHm = '09:00', outHm = '12:00', nowMs = NOW } = {}) {
  const r = store.submit(t.db, {
    actor: user,
    kind: 'FULL_DAY',
    date,
    clockIn: inHm,
    clockOut: outHm,
    reason: '忘記打卡',
    nowMs,
  });
  expect(r.ok).toBe(true);
  return r;
}
const approveHttp = (who, req) =>
  api(who, 'POST', `/fixes/${req.id}/approve`, { version: req.version });
const rejectHttp = (who, req, reason = '時間不對') =>
  api(who, 'POST', `/fixes/${req.id}/reject`, { version: req.version, reason });
const reviewIds = async (who, status = 'pending') => {
  const r = await api(who, 'GET', `/fixes/review?status=${status}`);
  expect(r.status).toBe(200);
  return r.body.requests.map((x) => x.id).sort();
};
const sorted = (arr) => [...arr].sort();

// ---------------------------------------------------------------------------
describe('補登申請 API', () => {
  test('送出→主管 review 看得到→確認→員工 mine 出現 APPROVED→seen 後消失', async () => {
    const recordId = pendingRecord(U.empA, Y, '20:00');
    const sent = await api(U.empA, 'POST', '/fixes', {
      kind: 'CLOCK_OUT',
      recordId,
      clockOut: '21:00',
      reason: '忘記打卡',
    });
    expect(sent.status).toBe(200);
    expect(sent.body.success).toBe(true);
    expect(sent.body.request).toMatchObject({
      status: 'PENDING',
      version: 1,
      userId: U.empA.id,
      recordId,
    });
    const id = sent.body.request.id;

    // 主管 review 看得到；員工的 mine 也看得到（含漏卡項目上掛的申請）
    expect(await reviewIds(U.supA)).toEqual([id]);
    const mine1 = await api(U.empA, 'GET', '/fixes/mine');
    expect(mine1.body.success).toBe(true);
    expect(mine1.body.nowIso).toBe(new Date(NOW).toISOString());
    expect(mine1.body.requests.map((r) => r.id)).toEqual([id]);
    expect(mine1.body.missing[0].recordId).toBe(recordId);
    expect(mine1.body.missing[0].request.id).toBe(id);

    const ok = await approveHttp(U.supA, sent.body.request);
    expect(ok.status).toBe(200);
    expect(ok.body.success).toBe(true);
    expect(ok.body.request).toMatchObject({
      id,
      status: 'APPROVED',
      version: 2,
      selfHandled: false,
      decidedByName: '主管A',
    });
    // 打卡紀錄真的寫入
    expect(recRow(recordId)).toMatchObject({
      clockout_missing: 0,
      is_manual: 1,
      manual_by: U.supA.id,
      duration_minutes: 60,
    });

    const mine2 = await api(U.empA, 'GET', '/fixes/mine');
    expect(mine2.body.requests.map((r) => [r.id, r.status])).toEqual([[id, 'APPROVED']]);
    expect(mine2.body.missing).toEqual([]);

    const seen = await api(U.empA, 'POST', `/fixes/${id}/seen`);
    expect(seen.status).toBe(200);
    expect(seen.body).toEqual({ success: true });
    const mine3 = await api(U.empA, 'GET', '/fixes/mine');
    expect(mine3.body.requests).toEqual([]);
    // 確認後不再出現在待確認清單，出現在已處理清單
    expect(await reviewIds(U.supA)).toEqual([]);
    expect(await reviewIds(U.supA, 'done')).toEqual([id]);
  });

  test('未確認不影響數字：送出、修改、退回、撤回前後，/today 既有欄位、/days、GET /、/status 的 week 完全相同', async () => {
    pendingRecord(U.empA, Y, '20:00'); // 待補登
    doneManual(U.empA2, addDays(T, -3), '08:00', '17:00');
    const recordId = (await api(U.empA, 'GET', '/fixes/mine')).body.missing[0].recordId;

    const snapshot = async () => {
      const td = (await api(U.boss, 'GET', '/today')).body;
      const existing = { ...td };
      delete existing.fixReview;
      delete existing.bossSelfCount;
      existing.pendingFixes = td.pendingFixes.map(({ requestStatus, daysAgo, ...rest }) => rest);
      return {
        today: existing,
        days: (await api(U.boss, 'GET', `/days?from=${addDays(T, -20)}&to=${T}`)).body,
        history: (await api(U.boss, 'GET', '/')).body,
        status: (await api(U.empA, 'GET', '/status')).body,
        records: allRecords(),
      };
    };
    const before = await snapshot();
    expect(before.today.pendingFixes.length).toBe(1);

    const sent = await api(U.empA, 'POST', '/fixes', {
      kind: 'CLOCK_OUT',
      recordId,
      clockOut: '21:00',
      reason: '忘記打卡',
    });
    expect(sent.status).toBe(200);
    expect(await snapshot()).toEqual(before);

    const edited = await api(U.empA, 'PUT', `/fixes/${sent.body.request.id}`, {
      version: 1,
      clockOut: '22:00',
      reason: '改一下',
    });
    expect(edited.status).toBe(200);
    expect(await snapshot()).toEqual(before);

    const rejected = await rejectHttp(U.supA, edited.body.request);
    expect(rejected.status).toBe(200);
    expect(rejected.body.request.status).toBe('REJECTED');
    expect(await snapshot()).toEqual(before);

    const again = await api(U.empA, 'PUT', `/fixes/${rejected.body.request.id}`, {
      version: rejected.body.request.version,
      clockOut: '21:30',
      reason: '重送',
    });
    expect(again.status).toBe(200);
    expect(again.body.request.status).toBe('PENDING');
    expect(await snapshot()).toEqual(before);

    const withdrawn = await api(U.empA, 'POST', `/fixes/${again.body.request.id}/withdraw`, {
      version: again.body.request.version,
    });
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body.request.status).toBe('WITHDRAWN');
    expect(await snapshot()).toEqual(before);
  });

  test('/:id/resolve 與 /fixes/:id/approve 各自走到正確的處理', async () => {
    const a = await sendClockOut(U.empA, { date: Y });
    const b = await sendClockOut(U.empA2, { date: Y });

    // /:id/resolve：處理的是打卡紀錄，別人的申請不受影響
    const resolved = await api(U.supA, 'POST', `/${b.recordId}/resolve`, {
      clockOut: '22:00',
      reason: '主管補',
    });
    expect(resolved.status).toBe(200);
    expect(resolved.body.record.id).toBe(b.recordId);
    expect(reqRow(a.request.id).status).toBe('PENDING');
    expect(recRow(a.recordId).clockout_missing).toBe(1);
    // 被直接處理的那張結案
    expect(reqRow(b.request.id).status).toBe('SUPERSEDED');

    // /fixes/:id/approve：確認的是申請，寫進申請對應的紀錄
    const ok = await approveHttp(U.supA, a.request);
    expect(ok.status).toBe(200);
    expect(ok.body.request.id).toBe(a.request.id);
    expect(recRow(a.recordId)).toMatchObject({ clockout_missing: 0, duration_minutes: 60 });
    // 已結案的申請不能再確認
    const late = await approveHttp(U.supA, {
      id: b.request.id,
      version: reqRow(b.request.id).version,
    });
    expect(late.status).toBe(409);
  });

  test('review：主管只看到同部門一般員工；經理看不到經理與老闆；員工 403', async () => {
    const eA = await sendClockOut(U.empA);
    const eB = await sendClockOut(U.empB);
    const sA = await sendClockOut(U.supA2);
    const m2 = await sendClockOut(U.mgr2);

    expect(await reviewIds(U.supA)).toEqual([eA.request.id]);
    expect(await reviewIds(U.supB)).toEqual([eB.request.id]);
    // 經理：看得到一般員工與主管，看不到經理（含自己）；老闆沒有送單（老闆送出即生效）
    expect(await reviewIds(U.mgr)).toEqual(sorted([eA.request.id, eB.request.id, sA.request.id]));
    // 老闆：全部都看得到，包含經理
    expect(await reviewIds(U.boss)).toEqual(
      sorted([eA.request.id, eB.request.id, sA.request.id, m2.request.id])
    );
    // 自己的單不在自己的清單；同部門另一位主管看得到同部門員工
    expect(await reviewIds(U.supA2)).toEqual([eA.request.id]);
    expect(await reviewIds(U.mgr2)).toEqual(sorted([eA.request.id, eB.request.id, sA.request.id]));

    // 員工 403
    const denied = await api(U.empA, 'GET', '/fixes/review?status=pending');
    expect(denied.status).toBe(403);
    expect(denied.body).toEqual({ success: false, error: MSG_NO_PERM });
    const deniedApprove = await api(U.empA, 'POST', `/fixes/${eA.request.id}/approve`, {
      version: 1,
    });
    expect(deniedApprove.status).toBe(403);
    expect(deniedApprove.body).toEqual({ success: false, error: MSG_NO_PERM });
    const deniedReject = await api(U.empA, 'POST', `/fixes/${eA.request.id}/reject`, {
      version: 1,
      reason: 'x',
    });
    expect(deniedReject.status).toBe(403);
    expect(deniedReject.body).toEqual({ success: false, error: MSG_NO_PERM });
    expect(reqRow(eA.request.id).status).toBe('PENDING');
    // 其他部門的主管確認不了
    const wrongDept = await approveHttp(U.supB, eA.request);
    expect(wrongDept.status).toBe(403);
  });

  test('flags：14 小時整無 LONG，14:01 有；全天假、排休有 DAY_CONFLICT，半天假沒有', async () => {
    const users = {};
    for (const k of [
      'long840',
      'long841',
      'leaveFull',
      'offDuty',
      'leaveHalf',
      'none',
      'unapproved',
    ]) {
      users[k] = await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: k });
    }
    const out = {};
    out.long840 = (await sendClockOut(users.long840, { inHm: '06:00', outHm: '20:00' })).request;
    out.long841 = (await sendClockOut(users.long841, { inHm: '06:00', outHm: '20:01' })).request;
    out.leaveFull = (
      await sendClockOut(users.leaveFull, { inHm: '08:00', outHm: '17:00' })
    ).request;
    out.offDuty = (await sendClockOut(users.offDuty, { inHm: '08:00', outHm: '17:00' })).request;
    out.leaveHalf = (
      await sendClockOut(users.leaveHalf, { inHm: '08:00', outHm: '17:00' })
    ).request;
    out.none = (await sendClockOut(users.none, { inHm: '08:00', outHm: '17:00' })).request;
    out.unapproved = (
      await sendClockOut(users.unapproved, { inHm: '08:00', outHm: '17:00' })
    ).request;

    await t.insertLeave(users.leaveFull, { status: 'APPROVED', start: Y });
    // 同一天、未核准的假與排休都不算
    await t.insertLeave(users.unapproved, { status: 'PENDING', start: Y });
    await t.insertSchedule(users.unapproved, {
      dept: 'A',
      year: Number(Y.slice(0, 4)),
      month: Number(Y.slice(5, 7)),
      days: [Number(Y.slice(8, 10))],
      status: 'PENDING',
    });
    const halfId = await t.insertLeave(users.leaveHalf, { status: 'APPROVED', start: Y });
    raw.prepare("UPDATE leave_requests SET start_period = 'AM' WHERE id = ?").run(halfId);
    await t.insertSchedule(users.offDuty, {
      dept: 'A',
      year: Number(Y.slice(0, 4)),
      month: Number(Y.slice(5, 7)),
      days: [Number(Y.slice(8, 10))],
      status: 'APPROVED',
    });

    const r = await api(U.supA, 'GET', '/fixes/review?status=pending');
    expect(r.status).toBe(200);
    const by = (k) => r.body.requests.find((x) => x.id === out[k].id);
    expect(by('long840')).toMatchObject({ minutes: 840, flags: [], dayInfo: null });
    expect(by('long841')).toMatchObject({ minutes: 841, flags: ['LONG'], dayInfo: null });
    expect(by('leaveFull')).toMatchObject({ dayInfo: 'LEAVE_FULL', flags: ['DAY_CONFLICT'] });
    expect(by('offDuty')).toMatchObject({ dayInfo: 'OFF_DUTY', flags: ['DAY_CONFLICT'] });
    expect(by('leaveHalf')).toMatchObject({ dayInfo: 'LEAVE_HALF', flags: [] });
    expect(by('none')).toMatchObject({ dayInfo: null, flags: [] });
    expect(by('unapproved')).toMatchObject({ dayInfo: null, flags: [] });
  });

  test('recentCount 含主管直接補登，不含退回與撤回', async () => {
    // 直接補登（主管走 /manual）
    const direct = await api(U.supA, 'POST', '/manual', {
      userId: U.empA.id,
      date: addDays(Y, -10),
      clockIn: '08:00',
      clockOut: '17:00',
      reason: '直接補',
    });
    expect(direct.status).toBe(200);
    // 邊界：剛好 30 天前算，31 天前不算
    doneManual(U.empA, addDays(T, -30), '08:00', '17:00');
    doneManual(U.empA, addDays(T, -31), '08:00', '17:00');
    // 不算：還沒簽退的、仍標待補登的、不是補登的
    insertRecord(U.empA, {
      date: addDays(T, -8),
      clock_in: iso(addDays(T, -8), '08:00'),
      is_manual: 1,
    });
    doneManual(U.empA, addDays(T, -9), '08:00', '17:00', { clockout_missing: 1 });
    insertRecord(U.empA, {
      date: addDays(T, -12),
      clock_in: iso(addDays(T, -12), '08:00'),
      clock_out: iso(addDays(T, -12), '17:00'),
      duration_minutes: 540,
    });
    // 別人的補登不算
    doneManual(U.empA2, addDays(T, -7), '08:00', '17:00');

    const r1 = storeClockOut(U.empA, { date: addDays(Y, -1) });
    const r2 = storeClockOut(U.empA, { date: addDays(Y, -2) });
    const r3 = storeClockOut(U.empA, { date: addDays(Y, -3) });
    const r4 = storeClockOut(U.empA, { date: addDays(Y, -4) });
    expect((await approveHttp(U.supA, r1.request)).status).toBe(200); // 生效 +1
    expect((await rejectHttp(U.supA, r2.request)).status).toBe(200); // 退回不算
    expect(
      (
        await api(U.empA, 'POST', `/fixes/${r3.request.id}/withdraw`, {
          version: r3.request.version,
        })
      ).status
    ).toBe(200); // 撤回不算

    const r = await api(U.supA, 'GET', '/fixes/review?status=pending');
    expect(r.body.requests.map((x) => x.id)).toEqual([r4.request.id]);
    // 直接補登 1 ＋ 剛好 30 天前 1 ＋ 剛確認的 1
    expect(r.body.requests[0].recentCount).toBe(3);
  });

  test('bossSelfCount：老闆走申請與直接補登各一筆 → 2；替別人補的不算；員工看不到此欄', async () => {
    // 申請（老闆送出即生效）
    const viaRequest = await api(U.boss, 'POST', '/fixes', {
      kind: 'FULL_DAY',
      date: T,
      clockIn: '08:00',
      clockOut: '12:00',
      reason: '老闆自己補',
    });
    expect(viaRequest.status).toBe(200);
    expect(viaRequest.body.request).toMatchObject({ status: 'APPROVED', selfHandled: true });
    // 直接補登自己
    const direct = await api(U.boss, 'POST', '/manual', {
      userId: U.boss.id,
      date: Y,
      clockIn: '08:00',
      clockOut: '12:00',
      reason: '老闆直接補',
    });
    expect(direct.status).toBe(200);
    // 替別人補（不算）
    const other = await api(U.boss, 'POST', '/manual', {
      userId: U.empA.id,
      date: Y,
      clockIn: '08:00',
      clockOut: '12:00',
      reason: '替員工補',
    });
    expect(other.status).toBe(200);

    expect((await api(U.boss, 'GET', '/today')).body.bossSelfCount).toBe(2);
    expect((await api(U.mgr, 'GET', '/today')).body.bossSelfCount).toBe(2);
    // 主管、員工看不到
    const sup = await api(U.supA, 'GET', '/today');
    expect(sup.status).toBe(200);
    expect('bossSelfCount' in sup.body).toBe(false);
    expect((await api(U.empA, 'GET', '/today')).status).toBe(403);

    // 月界線（台灣日期）：本月 1 日 00:00 算本月，前 1 毫秒算上月
    const first = `${T.slice(0, 7)}-01`;
    const firstMs = Date.parse(`${first}T00:00:00+08:00`);
    const d1 = addDays(first, -40);
    doneManual(U.boss, d1, '08:00', '09:00', {
      manual_by: U.boss.id,
      manual_at: new Date(firstMs).toISOString(),
    });
    doneManual(U.boss, addDays(d1, 1), '08:00', '09:00', {
      manual_by: U.boss.id,
      manual_at: new Date(firstMs - 1).toISOString(),
    });
    expect((await api(U.boss, 'GET', '/today')).body.bossSelfCount).toBe(3);
  });

  test('申請人停用：仍列出且可確認；申請人已刪除：不列出且不報錯', async () => {
    const a = await sendClockOut(U.empA);
    const b = await sendClockOut(U.empA2);
    await t.deactivate(U.empA.id);
    expect(await reviewIds(U.supA)).toEqual(sorted([a.request.id, b.request.id]));
    const td = await api(U.supA, 'GET', '/today');
    expect(td.status).toBe(200);
    expect(td.body.fixReview.pending).toBe(2);
    const ok = await approveHttp(U.supA, a.request);
    expect(ok.status).toBe(200);
    expect(ok.body.request.status).toBe('APPROVED');

    raw.prepare('DELETE FROM users WHERE id = ?').run(U.empA2.id);
    const list = await api(U.supA, 'GET', '/fixes/review?status=pending');
    expect(list.status).toBe(200);
    expect(list.body.requests).toEqual([]);
    expect((await api(U.boss, 'GET', '/fixes/review?status=done')).status).toBe(200);
    const td2 = await api(U.supA, 'GET', '/today');
    expect(td2.status).toBe(200);
    expect(td2.body.fixReview).toEqual({ pending: 0, overdue: 0 });
  });

  test('today：既有欄位與修改前相同；新欄位正確；overdue 在滿 3 天整時為否、超過 1 毫秒為是', async () => {
    const old = storeClockOut(U.empA, { date: addDays(Y, -5), nowMs: NOW - 3 * DAY }); // 剛好 3 天
    const older = storeClockOut(U.empA2, { date: addDays(Y, -6), nowMs: NOW - 3 * DAY - 1 }); // 多 1 毫秒
    const rejected = storeClockOut(U.empA, { date: addDays(Y, -2) });
    expect(
      store.reject(t.db, {
        actor: U.supA,
        id: rejected.request.id,
        version: 1,
        reason: '不對',
        nowMs: NOW,
      }).ok
    ).toBe(true);
    const noRequest = pendingRecord(U.empA2, addDays(Y, -3), '20:00');

    const td = await api(U.supA, 'GET', '/today');
    expect(td.status).toBe(200);
    expect(td.body.fixReview).toEqual({ pending: 2, overdue: 1 });
    const fixBy = (id) => td.body.pendingFixes.find((p) => p.recordId === id);
    expect(fixBy(old.recordId)).toMatchObject({ requestStatus: 'PENDING', daysAgo: 6 });
    expect(fixBy(older.recordId)).toMatchObject({ requestStatus: 'PENDING', daysAgo: 7 });
    expect(fixBy(rejected.recordId)).toMatchObject({ requestStatus: null, daysAgo: 3 });
    expect(fixBy(noRequest)).toMatchObject({ requestStatus: null, daysAgo: 4 });
    // 既有欄位仍在且形狀未變
    for (const k of ['success', 'date', 'nowIso', 'summary', 'rows', 'pendingFixes', 'rules'])
      expect(td.body).toHaveProperty(k);
    expect(td.body.date).toBe(T);
    expect(td.body.summary.missing).toBe(4);
    expect('bossSelfCount' in td.body).toBe(false);

    // 其他部門的主管看不到這些
    expect((await api(U.supB, 'GET', '/today')).body.fixReview).toEqual({ pending: 0, overdue: 0 });
    expect((await api(U.boss, 'GET', '/today')).body.fixReview).toEqual({ pending: 2, overdue: 1 });

    // review 清單的等待天數與逾期，邊界同上
    const list = await api(U.supA, 'GET', '/fixes/review?status=pending');
    const by = (id) => list.body.requests.find((x) => x.id === id);
    expect(by(old.request.id)).toMatchObject({ waitingDays: 3, overdue: false, recentCount: 0 });
    expect(by(older.request.id)).toMatchObject({ waitingDays: 3, overdue: true });
    // 舊的在前
    expect(list.body.requests.map((x) => x.id)).toEqual([older.request.id, old.request.id]);
  });

  test('today：新欄位的查詢失敗時 /today 仍回 200，fixReview 為 0，其餘新欄位省略', async () => {
    storeClockOut(U.empA);
    const spy = jest.spyOn(store, 'countForReview').mockImplementation(() => {
      throw new Error('boom');
    });
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const td = await api(U.boss, 'GET', '/today');
      expect(td.status).toBe(200);
      expect(td.body.fixReview).toEqual({ pending: 0, overdue: 0 });
      expect('bossSelfCount' in td.body).toBe(false);
      expect(td.body.pendingFixes.length).toBe(1);
      expect(Object.keys(td.body.pendingFixes[0]).sort()).toEqual(
        [
          'canManage',
          'clockIn',
          'clockInAt',
          'date',
          'department',
          'name',
          'recordId',
          'userId',
        ].sort()
      );
      expect(JSON.stringify(td.body)).not.toMatch(/boom/);
    } finally {
      spy.mockRestore();
      errSpy.mockRestore();
    }
  });

  test('超過 13 小時才按下班：回應有 attemptedAt 與新的 message', async () => {
    const ci = new Date(NOW - 15 * 3600e3).toISOString();
    const id = insertRecord(U.empA, { date: Y, clock_in: ci });
    const r = await api(U.empA, 'POST', '/clock-out', {});
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    expect(r.body.message).toBe('已超過 13 小時沒有下班卡，請補上下班時間');
    expect(r.body.attemptedAt).toBe(new Date(NOW).toISOString());
    expect(r.body.record).toMatchObject({ id, clockout_missing: 1 });
    // 正常簽退不帶 attemptedAt
    const ok = insertRecord(U.empA2, { date: T, clock_in: new Date(NOW - 3600e3).toISOString() });
    const r2 = await api(U.empA2, 'POST', '/clock-out', {});
    expect(r2.body.message).toBe('簽退成功');
    expect('attemptedAt' in r2.body).toBe(false);
    expect(recRow(ok).clock_out).not.toBeNull();
  });

  test('未登入 401；缺 version 400', async () => {
    const a = storeClockOut(U.empA);
    for (const [method, path] of [
      ['GET', '/fixes/mine'],
      ['POST', '/fixes'],
      ['PUT', `/fixes/${a.request.id}`],
      ['POST', `/fixes/${a.request.id}/withdraw`],
      ['POST', `/fixes/${a.request.id}/seen`],
      ['POST', '/fixes/prompt'],
      ['GET', '/fixes/review?status=pending'],
      ['POST', `/fixes/${a.request.id}/approve`],
      ['POST', `/fixes/${a.request.id}/reject`],
    ]) {
      const r = await api(null, method, path, {});
      expect([method, path, r.status]).toEqual([method, path, 401]);
    }
    const noVersion = [
      [U.empA, 'PUT', `/fixes/${a.request.id}`, { clockOut: '22:00', reason: 'x' }],
      [U.empA, 'POST', `/fixes/${a.request.id}/withdraw`, {}],
      [U.supA, 'POST', `/fixes/${a.request.id}/approve`, {}],
      [U.supA, 'POST', `/fixes/${a.request.id}/reject`, { reason: 'x' }],
      [U.supA, 'POST', `/fixes/${a.request.id}/approve`, { version: 'abc' }],
      [U.supA, 'POST', `/fixes/${a.request.id}/approve`, { version: 1.5 }],
    ];
    for (const [who, method, path, body] of noVersion) {
      const r = await api(who, method, path, body);
      expect([method, path, r.status]).toEqual([method, path, 400]);
      expect(r.body.success).toBe(false);
      expect(typeof r.body.error).toBe('string');
    }
    expect(reqRow(a.request.id)).toMatchObject({ status: 'PENDING', version: 1 });
    // 其他輸入檢查
    expect((await api(U.empA, 'POST', '/fixes/prompt', {})).status).toBe(400);
    expect((await api(U.supA, 'GET', '/fixes/review?status=other')).status).toBe(400);
    expect(
      (
        await api(U.empA, 'POST', '/fixes', {
          kind: 'CLOCK_OUT',
          recordId: a.recordId,
          clockOut: '22:00',
        })
      ).status
    ).toBe(400);
  });
});

// ---------------------------------------------------------------------------
describe('補登申請 回應形狀與錯誤', () => {
  test('錯誤回應只有 success、error，必要時才有 code、item；沒有內部欄位', async () => {
    const recordId = pendingRecord(U.empA, Y, '20:00');
    // 這天有漏卡時，整天申請回 HAS_MISSING 與 item
    const has = await api(U.empA, 'POST', '/fixes', {
      kind: 'FULL_DAY',
      date: Y,
      clockIn: '08:00',
      clockOut: '09:00',
      reason: 'x',
    });
    expect(has.status).toBe(409);
    expect(has.body).toMatchObject({ success: false, code: 'HAS_MISSING', item: { recordId } });
    expect(Object.keys(has.body).sort()).toEqual(['code', 'error', 'item', 'success']);

    const first = await api(U.empA, 'POST', '/fixes', {
      kind: 'CLOCK_OUT',
      recordId,
      clockOut: '21:00',
      reason: 'x',
    });
    const dup = await api(U.empA, 'POST', '/fixes', {
      kind: 'CLOCK_OUT',
      recordId,
      clockOut: '21:00',
      reason: 'x',
    });
    expect(dup.status).toBe(409);
    expect(dup.body).toEqual({ success: false, error: '這筆已經送出過了' });
    // 舊版本
    const stale = await api(U.empA, 'PUT', `/fixes/${first.body.request.id}`, {
      version: 9,
      clockOut: '22:00',
      reason: 'x',
    });
    expect(stale.status).toBe(409);
    expect(stale.body).toEqual({ success: false, error: '這筆已變更，請重新整理' });
    // 找不到
    const nf = await api(U.empA, 'POST', '/fixes/nope/withdraw', { version: 1 });
    expect(nf.status).toBe(404);
    expect(nf.body.success).toBe(false);
  });

  test('500 不回內部錯誤訊息', async () => {
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const spy = jest.spyOn(store, 'listMine').mockImplementation(() => {
      throw new Error('secret internal detail');
    });
    try {
      const r = await api(U.empA, 'GET', '/fixes/mine');
      expect(r.status).toBe(500);
      expect(r.body).toEqual({ success: false, error: '伺服器內部錯誤' });
    } finally {
      spy.mockRestore();
      errSpy.mockRestore();
    }
  });

  test('老闆送出即生效：回應只有 request，狀態 APPROVED、selfHandled', async () => {
    const recordId = pendingRecord(U.boss, Y, '20:00');
    const r = await api(U.boss, 'POST', '/fixes', {
      kind: 'CLOCK_OUT',
      recordId,
      clockOut: '21:00',
      reason: '自己補',
    });
    expect(r.status).toBe(200);
    expect(Object.keys(r.body).sort()).toEqual(['request', 'success']);
    expect(r.body.request).toMatchObject({
      status: 'APPROVED',
      selfHandled: true,
      decidedByName: '老闆',
    });
    expect(recRow(recordId).clockout_missing).toBe(0);
  });

  test('prompt 計數、mine 帶出 promptCount', async () => {
    const recordId = pendingRecord(U.empA, Y, '20:00');
    const p1 = await api(U.empA, 'POST', '/fixes/prompt', { recordId });
    expect(p1.body).toEqual({ success: true, count: 1 });
    const p2 = await api(U.empA, 'POST', '/fixes/prompt', { recordId });
    expect(p2.body.count).toBe(2);
    expect((await api(U.empA2, 'POST', '/fixes/prompt', { recordId })).status).toBe(404);
    const mine = await api(U.empA, 'GET', '/fixes/mine');
    expect(mine.body.missing[0].promptCount).toBe(2);
  });

  test('review done：近 60 天、最多 100 筆、新的在前；不含撤回', async () => {
    const mk = (n) => storeClockOut(U.empA, { date: addDays(T, -n), nowMs: NOW });
    const old = mk(25);
    const mid = mk(26);
    const wd = mk(27);
    expect(
      store.approve(t.db, { actor: U.supA, id: old.request.id, version: 1, nowMs: NOW }).ok
    ).toBe(true);
    const longAgo = new Date(NOW - 70 * DAY).toISOString();
    raw
      .prepare('UPDATE attendance_fix_requests SET decided_at = ?, updated_at = ? WHERE id = ?')
      .run(longAgo, longAgo, old.request.id);
    expect(
      store.reject(t.db, {
        actor: U.supA,
        id: mid.request.id,
        version: 1,
        reason: 'r',
        nowMs: NOW - 1000,
      }).ok
    ).toBe(true);
    expect(
      store.withdraw(t.db, { actor: U.empA, id: wd.request.id, version: 1, nowMs: NOW }).ok
    ).toBe(true);
    const fresh = mk(2);
    expect((await approveHttp(U.supA, fresh.request)).status).toBe(200);

    const done = await api(U.supA, 'GET', '/fixes/review?status=done');
    // old 是 70 天前處理的，超出 60 天；撤回的不列
    expect(done.body.requests.map((x) => x.id)).toEqual([fresh.request.id, mid.request.id]);
    expect(done.body.requests.map((x) => x.status)).toEqual(['APPROVED', 'REJECTED']);
    expect(done.body.requests.every((x) => x.overdue === false && x.waitingDays === 0)).toBe(true);
  });

  test('review sameDayShifts：同一天其他紀錄的上班時間（不含自己這筆）', async () => {
    const a = await sendClockOut(U.empA, { date: Y, inHm: '20:00' });
    doneManual(U.empA, Y, '08:00', '12:00');
    doneManual(U.empA, addDays(Y, -1), '08:00', '12:00'); // 別天不算
    doneManual(U.empA2, Y, '09:00', '12:00'); // 別人不算
    const r = await api(U.supA, 'GET', '/fixes/review?status=pending');
    const row = r.body.requests.find((x) => x.id === a.request.id);
    expect(row.sameDayShifts).toEqual([iso(Y, '08:00')].map((s) => new Date(s).toISOString()));
  });

  test('review 一筆完整的回應含全部欄位', async () => {
    const a = await sendClockOut(U.empA, { date: Y, inHm: '20:00', outHm: '21:00' });
    const r = await api(U.supA, 'GET', '/fixes/review?status=pending');
    expect(Object.keys(r.body).sort()).toEqual(['requests', 'success']);
    expect(Object.keys(r.body.requests[0]).sort()).toEqual(
      [
        'id',
        'userId',
        'userName',
        'department',
        'kind',
        'recordId',
        'date',
        'clockIn',
        'clockOut',
        'minutes',
        'reason',
        'status',
        'version',
        'createdAt',
        'updatedAt',
        'decidedByName',
        'decidedAt',
        'decisionNote',
        'selfHandled',
        'waitingDays',
        'overdue',
        'recentCount',
        'dayInfo',
        'flags',
        'sameDayShifts',
      ].sort()
    );
    expect(r.body.requests[0]).toMatchObject({
      id: a.request.id,
      userName: '員工A',
      department: 'A',
      waitingDays: 0,
      overdue: false,
      recentCount: 0,
      dayInfo: null,
      flags: [],
      sameDayShifts: [],
    });
  });

  test('清單查詢的資料庫查詢次數不隨筆數增加', async () => {
    for (let i = 0; i < 12; i++) {
      const u = await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: `批量${i}` });
      storeClockOut(u, { date: addDays(Y, -(i % 5)) });
    }
    const count = (n) => {
      const spy = jest.spyOn(raw, 'prepare');
      try {
        const r = store.listForReview(t.db, { actor: U.supA, status: 'pending', nowMs: NOW });
        expect(r.requests.length).toBe(n);
        return spy.mock.calls.length;
      } finally {
        spy.mockRestore();
      }
    };
    const withTwelve = count(12);
    // 排休表按月份各查一次：上限隨資料跨越的月份數計算，不受執行日期影響
    const months = new Set([0, 1, 2, 3, 4].map((k) => addDays(Y, -k).slice(0, 7))).size;
    const cap = 4 + months; // 固定 4 次查詢 + 每個月份一次
    expect(withTwelve).toBeLessThanOrEqual(cap);
    raw.prepare('DELETE FROM attendance_fix_requests WHERE rowid % 2 = 0').run();
    const fewer = count(raw.prepare('SELECT COUNT(*) AS n FROM attendance_fix_requests').get().n);
    expect(fewer).toBeLessThanOrEqual(cap);
    expect(fewer).toBeGreaterThanOrEqual(withTwelve - months);
  });
});

// ---------------------------------------------------------------------------
describe('補登申請 即時通知', () => {
  const only = (id, status) => [
    { type: 'ATTENDANCE_FIX_UPDATED', payload: { requestId: id, status } },
  ];

  test('推播內容只有 requestId 與 status', async () => {
    const recordId = pendingRecord(U.empA, Y, '20:00');
    const sent = await api(U.empA, 'POST', '/fixes', {
      kind: 'CLOCK_OUT',
      recordId,
      clockOut: '21:00',
      reason: '含個資的原因',
    });
    const id = sent.body.request.id;
    expect(calls).toEqual(only(id, 'PENDING'));
    expect(Object.keys(calls[0].payload).sort()).toEqual(['requestId', 'status']);
    expect(JSON.stringify(calls)).not.toMatch(/含個資的原因|員工A|20:00/);

    calls.length = 0;
    const edited = await api(U.empA, 'PUT', `/fixes/${id}`, {
      version: 1,
      clockOut: '22:00',
      reason: '改',
    });
    expect(calls).toEqual(only(id, 'PENDING'));

    calls.length = 0;
    const rej = await rejectHttp(U.supA, edited.body.request);
    expect(calls).toEqual(only(id, 'REJECTED'));

    calls.length = 0;
    const again = await api(U.empA, 'PUT', `/fixes/${id}`, {
      version: rej.body.request.version,
      clockOut: '21:00',
      reason: '重送',
    });
    expect(calls).toEqual(only(id, 'PENDING'));

    calls.length = 0;
    const wd = await api(U.empA, 'POST', `/fixes/${id}/withdraw`, {
      version: again.body.request.version,
    });
    expect(calls).toEqual(only(id, 'WITHDRAWN'));

    calls.length = 0;
    // 撤回後對同一筆紀錄重新送出（沿用同一張單）
    const again2 = await api(U.empA, 'POST', '/fixes', {
      kind: 'CLOCK_OUT',
      recordId,
      clockOut: '21:00',
      reason: '再送',
    });
    expect(again2.body.request.id).toBe(id);
    expect(calls).toEqual(only(id, 'PENDING'));
    calls.length = 0;
    const ok = await approveHttp(U.supA, again2.body.request);
    expect(ok.status).toBe(200);
    expect(calls).toEqual(only(id, 'APPROVED'));

    // seen、mine、review 都不推播；失敗的請求也不推播
    calls.length = 0;
    await api(U.empA, 'POST', `/fixes/${id}/seen`);
    await api(U.empA, 'GET', '/fixes/mine');
    await api(U.supA, 'GET', '/fixes/review?status=done');
    await approveHttp(U.supA, again2.body.request); // 舊版本 409
    expect(calls).toEqual([]);
  });

  test('推播失敗或沒有 wsServer 都不影響請求', async () => {
    t.setWsServer({
      broadcastToAll: () => {
        throw new Error('ws down');
      },
    });
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const a = await sendClockOut(U.empA);
      expect((await approveHttp(U.supA, a.request)).status).toBe(200);
    } finally {
      errSpy.mockRestore();
    }
    t.setWsServer(null);
    const b = await sendClockOut(U.empA2);
    expect((await approveHttp(U.supA, b.request)).status).toBe(200);
  });

  test('主管直接處理紀錄：六個入口各自把對應申請以 SUPERSEDED 推播，HTTP 回應不含 closedFixIds', async () => {
    const bodies = [];
    const run = async (label, fn, expectIds) => {
      calls.length = 0;
      const r = await fn();
      expect([label, r.status]).toEqual([label, 200]);
      bodies.push(JSON.stringify(r.body));
      expect([label, calls]).toEqual([
        label,
        expectIds.map((id) => ({
          type: 'ATTENDANCE_FIX_UPDATED',
          payload: { requestId: id, status: 'SUPERSEDED' },
        })),
      ]);
      for (const id of expectIds) expect(reqRow(id).status).toBe('SUPERSEDED');
    };

    // 1. POST /:id/resolve
    const a = await sendClockOut(U.empA, { date: addDays(Y, -1) });
    await run(
      'resolve',
      () => api(U.supA, 'POST', `/${a.recordId}/resolve`, { clockOut: '22:00', reason: '補' }),
      [a.request.id]
    );

    // 2. POST /manual 補既有待補登（resolveMissing）
    const b = await sendClockOut(U.empA, { date: addDays(Y, -2) });
    await run(
      'manual-update',
      () =>
        api(U.supA, 'POST', '/manual', {
          userId: U.empA.id,
          date: addDays(Y, -2),
          clockIn: '20:00',
          clockOut: '22:00',
          reason: '補',
        }),
      [b.request.id]
    );

    // 3. POST /manual 建立整天紀錄，完整涵蓋整天申請（insertManual）
    const c = storeFullDay(U.empA, { date: addDays(Y, -3), inHm: '09:00', outHm: '12:00' });
    await run(
      'manual-create',
      () =>
        api(U.supA, 'POST', '/manual', {
          userId: U.empA.id,
          date: addDays(Y, -3),
          clockIn: '08:00',
          clockOut: '13:00',
          reason: '補',
        }),
      [c.request.id]
    );

    // 4. PUT /:id（老闆）把待補登紀錄補上下班
    const d = await sendClockOut(U.empA2, { date: addDays(Y, -4) });
    await run(
      'put-id',
      () => api(U.boss, 'PUT', `/${d.recordId}`, { clock_out: iso(addDays(Y, -4), '22:00') }),
      [d.request.id]
    );

    // 5. DELETE /:id
    const e = await sendClockOut(U.empA2, { date: addDays(Y, -5) });
    await run('delete', () => api(U.supA, 'DELETE', `/${e.recordId}`), [e.request.id]);

    // 6. PUT /manual/:id 把補登紀錄延長，完整涵蓋整天申請
    const base = doneManual(U.empA, addDays(Y, -6), '08:00', '12:00');
    const f = storeFullDay(U.empA, { date: addDays(Y, -6), inHm: '13:00', outHm: '15:00' });
    await run(
      'put-manual',
      () => api(U.supA, 'PUT', `/manual/${base}`, { clockOut: '15:00', reason: '延長' }),
      [f.request.id]
    );

    expect(bodies.join('')).not.toMatch(/closedFixIds/);
  });

  test('確認時順便結案的申請也推播：先 APPROVED，再 SUPERSEDED；回應不含 closedFixIds', async () => {
    const day = addDays(Y, -1);
    const covered = storeFullDay(U.empA, { date: day, inHm: '09:00', outHm: '10:00' });
    expect(
      store.reject(t.db, {
        actor: U.supA,
        id: covered.request.id,
        version: 1,
        reason: 'r',
        nowMs: NOW,
      }).ok
    ).toBe(true);
    const wide = storeFullDay(U.empA, { date: day, inHm: '08:00', outHm: '17:00' });
    calls.length = 0;
    const ok = await approveHttp(U.supA, wide.request);
    expect(ok.status).toBe(200);
    expect(JSON.stringify(ok.body)).not.toMatch(/closedFixIds/);
    expect(calls.map((c) => c.payload)).toEqual([
      { requestId: wide.request.id, status: 'APPROVED' },
      { requestId: covered.request.id, status: 'SUPERSEDED' },
    ]);
  });

  test('確認時發現原紀錄已被直接處理（409）或帳號已刪（404）：申請被結案，要推播 SUPERSEDED', async () => {
    const a = await sendClockOut(U.empA);
    // 舊版後端直接改了紀錄，沒結案
    raw
      .prepare(
        'UPDATE attendance_records SET clock_out = ?, clockout_missing = 0, duration_minutes = 100 WHERE id = ?'
      )
      .run(iso(Y, '22:00'), a.recordId);
    calls.length = 0;
    const r = await approveHttp(U.supA, a.request);
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ success: false, error: '這筆已由主管直接處理' });
    expect(calls).toEqual(only(a.request.id, 'SUPERSEDED'));
    expect(reqRow(a.request.id).status).toBe('SUPERSEDED');
    // 已經結案，再按一次不重複推播
    calls.length = 0;
    const again = await approveHttp(U.supA, {
      id: a.request.id,
      version: reqRow(a.request.id).version,
    });
    expect(again.status).toBe(409);
    expect(calls).toEqual([]);

    const b = await sendClockOut(U.empA2);
    raw.prepare('DELETE FROM users WHERE id = ?').run(U.empA2.id);
    calls.length = 0;
    const gone = await approveHttp(U.supA, b.request);
    expect(gone.status).toBe(404);
    expect(gone.body).toEqual({ success: false, error: '申請人帳號已不存在' });
    expect(calls).toEqual(only(b.request.id, 'SUPERSEDED'));
    expect(reqRow(b.request.id).status).toBe('SUPERSEDED');
  });

  test('其他失敗（權限、重疊、版本）不推播', async () => {
    const a = await sendClockOut(U.empA);
    calls.length = 0;
    expect((await approveHttp(U.supB, a.request)).status).toBe(403);
    expect(
      (await api(U.supA, 'POST', `/fixes/${a.request.id}/approve`, { version: 99 })).status
    ).toBe(409);
    expect((await rejectHttp(U.supA, a.request, '  ')).status).toBe(400);
    expect(calls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
describe('補登申請 申請人帳號已刪除', () => {
  test('老闆的待確認清單與筆數都不含已刪帳號的申請', () => {
    const live = storeClockOut(U.empA, { date: Y });
    const gone = storeClockOut(U.empA2, { date: addDays(Y, -1) });
    const before = store.listForReview(t.db, { actor: U.boss, status: 'pending', nowMs: NOW });
    expect(before.requests.map((x) => x.id).sort()).toEqual(
      [live.request.id, gone.request.id].sort()
    );
    expect(store.countForReview(t.db, { actor: U.boss, nowMs: NOW }).pending).toBe(2);

    raw.prepare('DELETE FROM users WHERE id = ?').run(U.empA2.id);

    const after = store.listForReview(t.db, { actor: U.boss, status: 'pending', nowMs: NOW });
    expect(after.requests.map((x) => x.id)).toEqual([live.request.id]);
    expect(store.countForReview(t.db, { actor: U.boss, nowMs: NOW }).pending).toBe(1);
    // 已處理清單也一樣
    const done = store.listForReview(t.db, { actor: U.boss, status: 'done', nowMs: NOW });
    expect(done.requests.map((x) => x.id)).not.toContain(gone.request.id);
  });
});
