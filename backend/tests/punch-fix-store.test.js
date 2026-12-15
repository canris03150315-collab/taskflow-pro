/**
 * 補登申請的資料表與員工端規則（punch-fix-store）。
 * 只用本機暫存資料庫；時間一律用固定的 nowMs，不依賴系統時鐘。
 */
const Database = require('better-sqlite3');
const { createTestApp } = require('./helpers/testApp');
const calc = require('../dist/utils/attendance-calc');
const attendanceStore = require('../dist/utils/attendance-store');
const store = require('../dist/utils/punch-fix-store');
const migration = require('../migrations/20261215000000_create_attendance_fix_requests');

// 現在＝2026-12-15 10:00（台灣時間）
const NOW = Date.parse('2026-12-15T10:00:00+08:00');
const TODAY = '2026-12-15';
const YESTERDAY = '2026-12-14';
const H = 3600 * 1000;
const addDays = calc.addDaysStr;

let t;
let raw;
let emp;
let other;
let seq = 0;

beforeAll(async () => {
  t = await createTestApp({ mount: () => {} });
  raw = t.db.db;
});
afterAll(async () => {
  await t.close();
});
beforeEach(async () => {
  raw.prepare('DELETE FROM attendance_records').run();
  raw.prepare('DELETE FROM system_logs').run();
  raw.prepare('DELETE FROM users').run();
  store.ensureTables(t.db);
  raw.prepare('DELETE FROM attendance_fix_requests').run();
  raw.prepare('DELETE FROM attendance_fix_prompts').run();
  emp = await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: '小明' });
  other = await t.makeUser({ role: 'EMPLOYEE', department: 'A', name: '小華' });
});

// 直接寫一筆打卡紀錄（繞過 API）。clock_out 不給＝未簽退
function insertRecord(user, o = {}) {
  const id = o.id || `rec-${++seq}`;
  raw
    .prepare(
      `INSERT INTO attendance_records
       (id,user_id,date,clock_in,clock_out,duration_minutes,status,is_manual,clockout_missing)
       VALUES (?,?,?,?,?,?,?,?,?)`
    )
    .run(
      id,
      user.id,
      o.date,
      o.clock_in,
      o.clock_out === undefined ? null : o.clock_out,
      o.duration_minutes === undefined ? null : o.duration_minutes,
      o.clock_out ? 'OFFLINE' : 'ONLINE',
      0,
      o.clockout_missing ? 1 : 0
    );
  return id;
}
// 待補登：clock_out 是複製 clock_in 的佔位值
function pendingRecord(user, date, hm, extra = {}) {
  const iso = calc.toStoredIso(date, hm);
  return insertRecord(user, {
    date,
    clock_in: iso,
    clock_out: iso,
    duration_minutes: 0,
    clockout_missing: 1,
    ...extra,
  });
}
const recRow = (id) => raw.prepare('SELECT * FROM attendance_records WHERE id = ?').get(id);
const allRecords = () =>
  JSON.stringify(raw.prepare('SELECT * FROM attendance_records ORDER BY id').all());
const reqRows = () => raw.prepare('SELECT * FROM attendance_fix_requests ORDER BY id').all();
const tableState = () =>
  JSON.stringify({
    r: raw.prepare('SELECT * FROM attendance_fix_requests ORDER BY id').all(),
    p: raw.prepare('SELECT * FROM attendance_fix_prompts ORDER BY record_id').all(),
  });
const logs = (action) =>
  raw.prepare('SELECT * FROM system_logs WHERE action = ? ORDER BY rowid').all(action);

const submit = (o) => store.submit(t.db, { actor: emp, nowMs: NOW, reason: '忘記打卡', ...o });

describe('punch-fix-store', () => {
  test('migration 與 ensureTables 建出相同結構；重複執行不報錯', async () => {
    const a = new Database(':memory:');
    const b = new Database(':memory:');
    expect(store.ensureTables(a)).toBe(true);
    expect(store.ensureTables(a)).toBe(true);
    const knex = { raw: async (sql) => b.exec(sql), schema: { dropTableIfExists: async () => {} } };
    await migration.up(knex);
    await migration.up(knex);
    const dump = (d) =>
      d.prepare('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY name').all();
    expect(dump(b)).toEqual(dump(a));
    const names = dump(a).map((r) => r.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'attendance_fix_requests',
        'attendance_fix_prompts',
        'idx_fix_pending_clock_out',
        'idx_fix_pending_full_day',
      ])
    );
    a.close();
    b.close();
  });

  test('送出漏下班卡：12/14 20:00 → 隔天 08:10，minutes 730、PENDING、打卡紀錄逐欄不變', () => {
    const id = pendingRecord(emp, YESTERDAY, '20:00');
    const before = allRecords();
    const r = submit({ kind: 'CLOCK_OUT', recordId: id, clockOut: '08:10', clockOutDate: TODAY });
    expect(r.ok).toBe(true);
    expect(r.request).toMatchObject({
      userId: emp.id,
      userName: '小明',
      department: 'A',
      kind: 'CLOCK_OUT',
      recordId: id,
      date: YESTERDAY,
      clockIn: '2026-12-14T12:00:00.000Z',
      clockOut: '2026-12-15T00:10:00.000Z',
      minutes: 730,
      reason: '忘記打卡',
      status: 'PENDING',
      version: 1,
      decidedByName: null,
      decidedAt: null,
      decisionNote: null,
      selfHandled: false,
    });
    expect(Object.keys(r.request).sort()).toEqual(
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
      ].sort()
    );
    expect(reqRows()).toHaveLength(1);
    expect(reqRows()[0].orig_clock_in).toBe('2026-12-14T12:00:00.000Z');
    expect(allRecords()).toBe(before);
    expect(logs('ATTENDANCE_FIX_SUBMIT')).toHaveLength(1);
  });

  test('下班早於上班／晚於現在／超過 16 小時：400，各自文字', () => {
    const a = pendingRecord(emp, YESTERDAY, '20:00');
    let r = submit({ kind: 'CLOCK_OUT', recordId: a, clockOut: '19:00' });
    expect(r).toMatchObject({
      ok: false,
      status: 400,
      error: '下班要晚於上班（跨日請勾「隔天」）',
    });

    const b = pendingRecord(emp, TODAY, '06:00');
    r = submit({ kind: 'CLOCK_OUT', recordId: b, clockOut: '15:00' });
    expect(r).toMatchObject({ ok: false, status: 400, error: '下班時間不可晚於現在' });

    // 16 小時整可以，16:01 不行
    const c = pendingRecord(emp, '2026-12-13', '20:00');
    r = submit({ kind: 'CLOCK_OUT', recordId: c, clockOut: '12:01', clockOutDate: YESTERDAY });
    expect(r).toMatchObject({
      ok: false,
      status: 400,
      error: '一班最多 16 小時，請確認日期與時間',
    });
    r = submit({ kind: 'CLOCK_OUT', recordId: c, clockOut: '12:00', clockOutDate: YESTERDAY });
    expect(r.ok).toBe(true);
    expect(r.request.minutes).toBe(960);
    expect(reqRows()).toHaveLength(1);
  });

  test('剛好 13 小時未簽退不能申請；13 小時又 1 毫秒可以', () => {
    const exact = insertRecord(emp, {
      date: YESTERDAY,
      clock_in: new Date(NOW - 13 * H).toISOString(),
    });
    let r = submit({
      kind: 'CLOCK_OUT',
      recordId: exact,
      clockOut: '21:30',
      clockOutDate: YESTERDAY,
    });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(400);
    expect(r.error).toBe('這筆不是待補登的紀錄');
    expect(reqRows()).toHaveLength(0);

    raw.prepare('DELETE FROM attendance_records WHERE id = ?').run(exact); // 避免兩筆互相重疊
    const over = insertRecord(emp, {
      date: YESTERDAY,
      clock_in: new Date(NOW - 13 * H - 1).toISOString(),
    });
    r = submit({ kind: 'CLOCK_OUT', recordId: over, clockOut: '21:30', clockOutDate: YESTERDAY });
    expect(r.ok).toBe(true);
    expect(r.request.status).toBe('PENDING');
  });

  test('別人的紀錄 404；32 天前 400；31 天前可以', () => {
    const others = pendingRecord(other, YESTERDAY, '20:00');
    expect(submit({ kind: 'CLOCK_OUT', recordId: others, clockOut: '21:00' })).toMatchObject({
      ok: false,
      status: 404,
    });
    expect(submit({ kind: 'CLOCK_OUT', recordId: 'no-such', clockOut: '21:00' })).toMatchObject({
      ok: false,
      status: 404,
    });

    const d32 = addDays(TODAY, -32);
    const d31 = addDays(TODAY, -31);
    const old = pendingRecord(emp, d32, '20:00');
    expect(submit({ kind: 'CLOCK_OUT', recordId: old, clockOut: '21:00' })).toMatchObject({
      ok: false,
      status: 400,
      error: '只能申請 31 天內的補登',
    });
    const ok = pendingRecord(emp, d31, '20:00');
    expect(submit({ kind: 'CLOCK_OUT', recordId: ok, clockOut: '21:00' }).ok).toBe(true);
    expect(reqRows()).toHaveLength(1);
  });

  test('重複送出 409「這筆已經送出過了」，資料表仍一筆', () => {
    const id = pendingRecord(emp, YESTERDAY, '20:00');
    expect(submit({ kind: 'CLOCK_OUT', recordId: id, clockOut: '21:00' }).ok).toBe(true);
    const total = () => raw.prepare('SELECT total_changes() AS n').get().n;
    const n0 = total();
    const again = submit({ kind: 'CLOCK_OUT', recordId: id, clockOut: '21:30' });
    expect(again).toMatchObject({ ok: false, status: 409, error: '這筆已經送出過了' });
    expect(total()).toBe(n0); // 被拒絕的路徑不留任何寫入（含稽核）
    expect(reqRows()).toHaveLength(1);

    // 整天補登也一樣
    const f1 = submit({
      kind: 'FULL_DAY',
      date: '2026-12-10',
      clockIn: '09:00',
      clockOut: '12:00',
    });
    expect(f1.ok).toBe(true);
    const f2 = submit({
      kind: 'FULL_DAY',
      date: '2026-12-10',
      clockIn: '09:00',
      clockOut: '13:00',
    });
    expect(f2).toMatchObject({ ok: false, status: 409, error: '這筆已經送出過了' });
    expect(reqRows()).toHaveLength(2);
  });

  test('重疊：今天 08:30:45 進行中，昨天下班填 08:30 可以、08:31 不行', () => {
    insertRecord(emp, {
      date: TODAY,
      clock_in: new Date(Date.parse('2026-12-15T08:30:45+08:00')).toISOString(),
    });
    const id = pendingRecord(emp, YESTERDAY, '20:00');
    const bad = submit({ kind: 'CLOCK_OUT', recordId: id, clockOut: '08:31', clockOutDate: TODAY });
    expect(bad).toMatchObject({
      ok: false,
      status: 400,
      error: '12/15 08:30 已有上班卡，下班時間請填 08:30 或更早',
    });
    expect(reqRows()).toHaveLength(0);
    const good = submit({
      kind: 'CLOCK_OUT',
      recordId: id,
      clockOut: '08:30',
      clockOutDate: TODAY,
    });
    expect(good.ok).toBe(true);
  });

  test('重疊：另一筆待補登的佔位值不擋整段之外的時間', () => {
    const id = pendingRecord(emp, YESTERDAY, '20:00');
    const far = pendingRecord(emp, '2026-12-13', '09:00'); // 整段之外
    const ok = submit({ kind: 'CLOCK_OUT', recordId: id, clockOut: '23:00' });
    expect(ok.ok).toBe(true);
    expect(recRow(far).clockout_missing).toBe(1);

    // 落在整段之內就擋
    const other2 = pendingRecord(other, YESTERDAY, '20:00');
    pendingRecord(other, YESTERDAY, '22:00');
    const bad = store.submit(t.db, {
      actor: other,
      nowMs: NOW,
      reason: 'x',
      kind: 'CLOCK_OUT',
      recordId: other2,
      clockOut: '23:00',
    });
    expect(bad).toMatchObject({
      ok: false,
      status: 400,
      error: '12/14 22:00 已有上班卡，下班時間請填 22:00 或更早',
    });
  });

  test('重疊：前一天跨午夜仍進行中的班算得到；clock_in 損毀的列略過不拋錯；無時區的舊格式解析正確', () => {
    // 昨天 23:00 上班、仍在進行（11 小時，不算待補登）
    insertRecord(emp, { date: YESTERDAY, clock_in: calc.toStoredIso(YESTERDAY, '23:00') });
    const r1 = submit({ kind: 'FULL_DAY', date: TODAY, clockIn: '06:00', clockOut: '07:00' });
    expect(r1).toMatchObject({
      ok: false,
      status: 400,
      error: '和 12/14 23:00 的班重疊，請確認時間',
    });
    // 在它開始之前結束的就沒問題
    expect(
      submit({ kind: 'FULL_DAY', date: YESTERDAY, clockIn: '20:00', clockOut: '22:00' }).ok
    ).toBe(true);

    // 損毀的 clock_in（在前一天，不是同日，不會觸發 HAS_MISSING）略過
    insertRecord(emp, { date: addDays(TODAY, -2), clock_in: 'garbage', clock_out: 'garbage' });
    const skipped = submit({
      kind: 'FULL_DAY',
      date: addDays(TODAY, -2),
      clockIn: '10:00',
      clockOut: '11:00',
    });
    expect(skipped.ok).toBe(true);

    // 無時區的舊格式當 +8 牆上時間
    const u2 = other;
    insertRecord(u2, {
      date: TODAY,
      clock_in: '2026-12-15T08:30:00',
      clock_out: '2026-12-15T09:00:00',
      duration_minutes: 30,
    });
    const s = (clockOut) =>
      store.submit(t.db, {
        actor: u2,
        nowMs: NOW,
        reason: 'x',
        kind: 'FULL_DAY',
        date: TODAY,
        clockIn: '08:00',
        clockOut,
      });
    expect(s('08:31')).toMatchObject({ ok: false, status: 400 });
    expect(s('08:30').ok).toBe(true);
  });

  test('整天補登：夜班 20:00→隔天 08:00 可以，存成正確的 UTC；明天的日期 400', () => {
    const r = submit({
      kind: 'FULL_DAY',
      date: YESTERDAY,
      clockIn: '20:00',
      clockOut: '08:00',
      clockOutDate: TODAY,
    });
    expect(r.ok).toBe(true);
    expect(r.request).toMatchObject({
      kind: 'FULL_DAY',
      recordId: null,
      date: YESTERDAY,
      clockIn: '2026-12-14T12:00:00.000Z',
      clockOut: '2026-12-15T00:00:00.000Z',
      minutes: 720,
      status: 'PENDING',
    });
    expect(raw.prepare('SELECT COUNT(*) AS n FROM attendance_records').get().n).toBe(0);
    const tomorrow = submit({
      kind: 'FULL_DAY',
      date: '2026-12-16',
      clockIn: '08:00',
      clockOut: '09:00',
    });
    expect(tomorrow).toMatchObject({ ok: false, status: 400 });
  });

  test('今天 12:00 才上班：當天補 08:30–12:00 可以；補到 12:01 回「已有上班卡，下班時間請填 12:00 或更早」', () => {
    const now2 = Date.parse('2026-12-15T14:00:00+08:00');
    insertRecord(emp, { date: TODAY, clock_in: calc.toStoredIso(TODAY, '12:00') });
    const go = (clockOut) =>
      store.submit(t.db, {
        actor: emp,
        nowMs: now2,
        reason: 'x',
        kind: 'FULL_DAY',
        date: TODAY,
        clockIn: '08:30',
        clockOut,
      });
    expect(go('12:01')).toMatchObject({
      ok: false,
      status: 400,
      error: '12/15 12:00 已有上班卡，下班時間請填 12:00 或更早',
    });
    expect(go('12:00').ok).toBe(true);
  });

  test('20 天前有漏卡：FULL_DAY 回 HAS_MISSING，item 含 clockIn，接著用它送 CLOCK_OUT 成功', () => {
    const d = addDays(TODAY, -20);
    const id = pendingRecord(emp, d, '09:00');
    const r = submit({ kind: 'FULL_DAY', date: d, clockIn: '09:00', clockOut: '18:00' });
    expect(r).toMatchObject({ ok: false, status: 409, code: 'HAS_MISSING' });
    expect(r.item).toMatchObject({
      recordId: id,
      date: d,
      clockIn: calc.toStoredIso(d, '09:00'),
      promptCount: 0,
      request: null,
    });
    const next = submit({ kind: 'CLOCK_OUT', recordId: r.item.recordId, clockOut: '18:00' });
    expect(next.ok).toBe(true);
    expect(next.request.kind).toBe('CLOCK_OUT');
    expect(reqRows()).toHaveLength(1);
  });

  test('同日已有完整的一班，不重疊的第二班可以送', () => {
    insertRecord(emp, {
      date: YESTERDAY,
      clock_in: calc.toStoredIso(YESTERDAY, '08:00'),
      clock_out: calc.toStoredIso(YESTERDAY, '12:00'),
      duration_minutes: 240,
    });
    const r = submit({ kind: 'FULL_DAY', date: YESTERDAY, clockIn: '13:00', clockOut: '17:00' });
    expect(r.ok).toBe(true);
    expect(r.request.minutes).toBe(240);
    // 與完整班重疊的不行
    expect(
      submit({ kind: 'FULL_DAY', date: YESTERDAY, clockIn: '11:00', clockOut: '12:30' })
    ).toMatchObject({
      ok: false,
      status: 400,
    });
  });

  test('退回後 edit：同一列、version 加 1、回 PENDING；version 不符 409', () => {
    const id = pendingRecord(emp, YESTERDAY, '20:00');
    const first = submit({ kind: 'CLOCK_OUT', recordId: id, clockOut: '21:00' });
    raw
      .prepare(
        `UPDATE attendance_fix_requests SET status='REJECTED', decided_by=?, decided_at=?, decision_note=? WHERE id=?`
      )
      .run(other.id, new Date(NOW).toISOString(), '時間不對', first.request.id);

    const stale = store.edit(t.db, {
      actor: emp,
      nowMs: NOW,
      id: first.request.id,
      version: 5,
      clockOut: '22:00',
      reason: '改',
    });
    expect(stale).toMatchObject({ ok: false, status: 409, error: '這筆已變更，請重新整理' });

    const r = store.edit(t.db, {
      actor: emp,
      nowMs: NOW,
      id: first.request.id,
      version: 1,
      clockOut: '22:00',
      reason: '改過了',
    });
    expect(r.ok).toBe(true);
    expect(r.request).toMatchObject({
      id: first.request.id,
      status: 'PENDING',
      version: 2,
      reason: '改過了',
      clockOut: calc.toStoredIso(YESTERDAY, '22:00'),
      decidedByName: null,
      decisionNote: null,
    });
    expect(reqRows()).toHaveLength(1);
    expect(logs('ATTENDANCE_FIX_EDIT')).toHaveLength(1);
    // 版本已前進，舊版本再改一次 409
    expect(
      store.edit(t.db, {
        actor: emp,
        nowMs: NOW,
        id: first.request.id,
        version: 1,
        clockOut: '22:30',
        reason: 'x',
      }).status
    ).toBe(409);
  });

  test('edit 重新取紀錄當下的上班時間（老闆改過上班時間後仍可重送）', () => {
    const id = pendingRecord(emp, YESTERDAY, '20:00');
    const first = submit({ kind: 'CLOCK_OUT', recordId: id, clockOut: '23:00' });
    const newIn = calc.toStoredIso(YESTERDAY, '19:00');
    raw
      .prepare('UPDATE attendance_records SET clock_in = ?, clock_out = ? WHERE id = ?')
      .run(newIn, newIn, id);
    const r = store.edit(t.db, {
      actor: emp,
      nowMs: NOW,
      id: first.request.id,
      version: 1,
      clockOut: '23:00',
      reason: 'y',
    });
    expect(r.ok).toBe(true);
    expect(r.request.clockIn).toBe(newIn);
    expect(reqRows()[0].orig_clock_in).toBe(newIn);
  });

  test('撤回後重新 submit 重用同一列，稽核 before 含退回理由與處理人', () => {
    const id = pendingRecord(emp, YESTERDAY, '20:00');
    const first = submit({ kind: 'CLOCK_OUT', recordId: id, clockOut: '21:00' });
    raw
      .prepare(
        `UPDATE attendance_fix_requests SET status='REJECTED', decided_by=?, decided_at=?, decision_note=? WHERE id=?`
      )
      .run(other.id, new Date(NOW).toISOString(), '請當面說明', first.request.id);
    const w = store.withdraw(t.db, { actor: emp, nowMs: NOW, id: first.request.id, version: 1 });
    expect(w.ok).toBe(true);
    expect(w.request).toMatchObject({ status: 'WITHDRAWN', version: 2 });
    expect(logs('ATTENDANCE_FIX_WITHDRAW')).toHaveLength(1);

    const again = submit({ kind: 'CLOCK_OUT', recordId: id, clockOut: '22:00', reason: '重送' });
    expect(again.ok).toBe(true);
    expect(again.request).toMatchObject({
      id: first.request.id,
      status: 'PENDING',
      version: 3,
      decisionNote: null,
      decidedByName: null,
    });
    expect(reqRows()).toHaveLength(1);
    const row = reqRows()[0];
    expect(row.decided_by).toBeNull();
    expect(row.seen_at).toBeNull();

    const logRows = logs('ATTENDANCE_FIX_SUBMIT');
    expect(logRows).toHaveLength(2);
    const details = JSON.parse(logRows[1].details);
    expect(details.before).toMatchObject({
      status: 'WITHDRAWN',
      decision_note: '請當面說明',
      decided_by: other.id,
    });
    expect(details.after).toMatchObject({ status: 'PENDING', version: 3 });
  });

  test.each(['edit', 'withdraw', 'markSeen', 'countPrompt'])('%s：非本人 404 且資料不變', (fn) => {
    const id = pendingRecord(emp, YESTERDAY, '20:00');
    const sub = submit({ kind: 'CLOCK_OUT', recordId: id, clockOut: '21:00' });
    const before = tableState();
    const recBefore = allRecords();
    const args = {
      edit: { id: sub.request.id, version: 1, clockOut: '22:00', reason: 'x' },
      withdraw: { id: sub.request.id, version: 1 },
      markSeen: { id: sub.request.id },
      countPrompt: { recordId: id },
    }[fn];
    const r = store[fn](t.db, { actor: other, nowMs: NOW, ...args });
    expect(r).toMatchObject({ ok: false, status: 404 });
    expect(tableState()).toBe(before);
    expect(allRecords()).toBe(recBefore);
  });

  test('countPrompt 累加', () => {
    const id = pendingRecord(emp, YESTERDAY, '20:00');
    expect(store.countPrompt(t.db, { actor: emp, recordId: id, nowMs: NOW })).toEqual({
      ok: true,
      count: 1,
    });
    expect(store.countPrompt(t.db, { actor: emp, recordId: id, nowMs: NOW })).toEqual({
      ok: true,
      count: 2,
    });
    expect(
      raw.prepare('SELECT count FROM attendance_fix_prompts WHERE record_id = ?').get(id).count
    ).toBe(2);
  });

  test('建表失敗（模擬 exec 拋錯）：submit 回 503、listMine 回空，不拋例外', () => {
    let calls = 0;
    const broken = {
      prepare() {
        throw new Error('should not be used');
      },
      exec() {
        calls += 1;
        throw new Error('disk I/O error');
      },
    };
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(store.ensureTables(broken)).toBe(false);
      const r = store.submit(broken, {
        actor: emp,
        nowMs: NOW,
        kind: 'CLOCK_OUT',
        recordId: 'x',
        clockOut: '10:00',
        reason: 'x',
      });
      expect(r).toEqual({ ok: false, status: 503, error: '補登申請暫時無法使用，請稍後再試' });
      expect(store.listMine(broken, { actor: emp, nowMs: NOW })).toEqual({
        missing: [],
        requests: [],
      });
      expect(calls).toBeGreaterThan(2); // 失敗不被記住，每次都會重試
    } finally {
      spy.mockRestore();
    }
  });

  test('listMine：14 天內、不列入出勤回空、執行前後資料庫 total_changes 相同', async () => {
    const recent = pendingRecord(emp, YESTERDAY, '20:00');
    const d14 = pendingRecord(emp, addDays(TODAY, -14), '09:00');
    pendingRecord(emp, addDays(TODAY, -15), '09:00'); // 超過 14 天
    pendingRecord(other, YESTERDAY, '20:00'); // 別人的
    const withReq = submit({ kind: 'CLOCK_OUT', recordId: recent, clockOut: '21:00' });
    store.countPrompt(t.db, { actor: emp, recordId: d14, nowMs: NOW });
    // 另外幾種申請：已看過的核准不列、未看過的核准列、整天補登的 PENDING 列
    const full = submit({
      kind: 'FULL_DAY',
      date: '2026-12-10',
      clockIn: '09:00',
      clockOut: '12:00',
    });
    const ins = (id, status, extra = {}) =>
      raw
        .prepare(
          `INSERT INTO attendance_fix_requests (id,user_id,kind,record_id,date,orig_clock_in,clock_in,clock_out,reason,status,version,created_at,updated_at,self_handled,seen_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)`
        )
        .run(
          id,
          emp.id,
          'FULL_DAY',
          null,
          '2026-12-01',
          null,
          `2026-12-01T01:00:00.000Z`,
          `2026-12-01T04:00:00.000Z`,
          'r',
          status,
          'c',
          'u',
          extra.self || 0,
          extra.seen || null
        );
    ins('a-unseen', 'APPROVED');
    ins('a-seen', 'APPROVED', { seen: 's' });
    ins('a-self', 'APPROVED', { self: 1 });
    ins('s-unseen', 'SUPERSEDED');
    ins('w', 'WITHDRAWN');

    const total = () => raw.prepare('SELECT total_changes() AS n').get().n;
    const n0 = total();
    const res = store.listMine(t.db, { actor: emp, nowMs: NOW });
    expect(total()).toBe(n0);

    expect(res.missing.map((m) => m.recordId)).toEqual([recent, d14]); // 新到舊
    expect(res.missing[0]).toMatchObject({
      recordId: recent,
      date: YESTERDAY,
      clockIn: calc.toStoredIso(YESTERDAY, '20:00'),
      promptCount: 0,
    });
    expect(res.missing[0].request.id).toBe(withReq.request.id);
    expect(res.missing[1]).toMatchObject({ promptCount: 1, request: null });
    expect(res.requests.map((r) => r.id).sort()).toEqual(
      [withReq.request.id, full.request.id, 'a-unseen', 's-unseen'].sort()
    );

    raw.prepare('UPDATE users SET exclude_from_attendance = 1 WHERE id = ?').run(emp.id);
    expect(store.listMine(t.db, { actor: emp, nowMs: NOW }).missing).toEqual([]);
  });

  test('兩張待確認的整天申請互相重疊會被擋；不重疊的可以', () => {
    const full = (clockIn, clockOut) =>
      submit({ kind: 'FULL_DAY', date: YESTERDAY, clockIn, clockOut });
    expect(full('09:00', '12:00').ok).toBe(true);
    const r = full('11:00', '13:00');
    expect(r).toMatchObject({
      ok: false,
      status: 400,
      error: '和 12/14 09:00 的班重疊，請確認時間',
    });
    expect(reqRows()).toHaveLength(1);
    expect(full('12:00', '14:00').ok).toBe(true); // 首尾相接不算重疊
    expect(reqRows()).toHaveLength(2);
  });

  test('整天申請的 edit：改成與其他待確認申請重疊被擋、不重疊通過', () => {
    expect(
      submit({ kind: 'FULL_DAY', date: YESTERDAY, clockIn: '09:00', clockOut: '12:00' }).ok
    ).toBe(true);
    const b = submit({ kind: 'FULL_DAY', date: YESTERDAY, clockIn: '13:00', clockOut: '15:00' });
    expect(b.ok).toBe(true);
    const edit = (clockIn, clockOut, version) =>
      store.edit(t.db, {
        actor: emp,
        id: b.request.id,
        version,
        clockIn,
        clockOut,
        reason: '改一下',
        nowMs: NOW,
      });
    const bad = edit('11:00', '14:00', 1);
    expect(bad).toMatchObject({
      ok: false,
      status: 400,
      error: '和 12/14 09:00 的班重疊，請確認時間',
    });
    expect(
      raw.prepare('SELECT * FROM attendance_fix_requests WHERE id = ?').get(b.request.id)
    ).toMatchObject({ version: 1, clock_in: calc.toStoredIso(YESTERDAY, '13:00') });
    const good = edit('12:30', '15:00', 1);
    expect(good.ok).toBe(true);
    expect(good.request).toMatchObject({ version: 2, minutes: 150, status: 'PENDING' });
  });

  test('上班時間損毀的待補登紀錄：送出回「上班時間損毀，請找老闆處理」，不寫入', () => {
    const id = insertRecord(emp, {
      date: YESTERDAY,
      clock_in: 'garbage',
      clock_out: 'garbage',
      duration_minutes: 0,
      clockout_missing: 1,
    });
    const r = submit({ kind: 'CLOCK_OUT', recordId: id, clockOut: '21:00' });
    expect(r).toMatchObject({ ok: false, status: 400, error: '上班時間損毀，請找老闆處理' });
    expect(reqRows()).toHaveLength(0);
  });

  test('唯一索引衝突：交易內真的撞到索引，轉成 409 並整個回復', () => {
    const id = pendingRecord(emp, YESTERDAY, '20:00');
    const origPrepare = raw.prepare.bind(raw);
    // 模擬檢查之後、寫入之前冒出另一張同一筆的待確認單（真的塞進資料庫，由唯一索引擋下）
    const spy = jest.spyOn(raw, 'prepare').mockImplementation((sql) => {
      if (/^\s*INSERT INTO attendance_fix_requests/.test(sql)) {
        origPrepare(
          `INSERT INTO attendance_fix_requests
           (id,user_id,kind,record_id,date,orig_clock_in,clock_in,clock_out,reason,status,version,created_at,updated_at,self_handled)
           VALUES ('racer',?,'CLOCK_OUT',?,?,?,?,?,'x','PENDING',1,'c','u',0)`
        ).run(
          emp.id,
          id,
          YESTERDAY,
          calc.toStoredIso(YESTERDAY, '20:00'),
          calc.toStoredIso(YESTERDAY, '20:00'),
          calc.toStoredIso(YESTERDAY, '21:00')
        );
      }
      return origPrepare(sql);
    });
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    let r;
    let errCalls;
    try {
      r = submit({ kind: 'CLOCK_OUT', recordId: id, clockOut: '21:00' });
    } finally {
      errCalls = errSpy.mock.calls.length;
      spy.mockRestore();
      errSpy.mockRestore();
    }
    expect(r).toEqual({ ok: false, status: 409, error: '這筆已經送出過了' });
    expect(errCalls).toBe(0); // 走的是 409 那段，不是 500 的 console.error
    expect(reqRows()).toHaveLength(0); // 連同塞進去的那張一起回復
    expect(logs('ATTENDANCE_FIX_SUBMIT')).toHaveLength(0);
  });

  test('markSeen：只有 APPROVED、SUPERSEDED 能標已看過；其他狀態 409 且 seen_at 不寫入', () => {
    const id = pendingRecord(emp, YESTERDAY, '20:00');
    const sub = submit({ kind: 'CLOCK_OUT', recordId: id, clockOut: '21:00' });
    const seenAt = () =>
      raw.prepare('SELECT seen_at FROM attendance_fix_requests WHERE id = ?').get(sub.request.id)
        .seen_at;
    for (const status of ['PENDING', 'REJECTED', 'WITHDRAWN']) {
      raw
        .prepare('UPDATE attendance_fix_requests SET status = ? WHERE id = ?')
        .run(status, sub.request.id);
      const before = tableState();
      expect(store.markSeen(t.db, { actor: emp, id: sub.request.id, nowMs: NOW })).toEqual({
        ok: false,
        status: 409,
        error: '這筆已變更，請重新整理',
      });
      expect(seenAt()).toBeNull();
      expect(tableState()).toBe(before);
    }
    for (const status of ['APPROVED', 'SUPERSEDED']) {
      raw
        .prepare('UPDATE attendance_fix_requests SET status = ?, seen_at = NULL WHERE id = ?')
        .run(status, sub.request.id);
      expect(store.markSeen(t.db, { actor: emp, id: sub.request.id, nowMs: NOW }).ok).toBe(true);
      expect(seenAt()).toBe(new Date(NOW).toISOString());
    }
  });

  test('漏卡項目的 clockIn：解析得出來回 UTC ISO（無時區舊格式當 +8），解析不出回 null', () => {
    const legacy = insertRecord(emp, {
      date: YESTERDAY,
      clock_in: '2026-12-14T20:00:00', // 無時區 -> +8 -> 12:00Z
      clock_out: '2026-12-14T20:00:00',
      duration_minutes: 0,
      clockout_missing: 1,
    });
    const broken = insertRecord(emp, {
      date: addDays(TODAY, -2),
      clock_in: 'garbage',
      clock_out: 'garbage',
      duration_minutes: 0,
      clockout_missing: 1,
    });
    const { missing } = store.listMine(t.db, { actor: emp, nowMs: NOW });
    expect(missing.find((m) => m.recordId === legacy).clockIn).toBe('2026-12-14T12:00:00.000Z');
    expect(missing.find((m) => m.recordId === broken).clockIn).toBeNull();
  });

  test('validateTimes：沒傳 tooLongMessage 時文字不變，傳了才換', () => {
    const inMs = Date.parse('2026-12-14T00:00:00+08:00');
    const outMs = inMs + 17 * H;
    expect(attendanceStore.validateTimes(inMs, outMs, NOW)).toBe(
      '本班超過 16 小時，請確認日期與時間'
    );
    expect(attendanceStore.validateTimes(inMs, outMs, NOW, { tooLongMessage: 'X' })).toBe('X');
  });
});
