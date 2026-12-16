"use strict";
// 出勤的資料庫寫入（計畫 4.0）：全部是「同步函式」。
//
// 為什麼同步：database-v2.js 的 runAsync 不回傳也不等待，dbCall('run') 拿不到 changes；
// 寫入出錯會變成沒人接的 rejection，而 index.js 對 unhandledRejection 會 process.exit(1)
// （整台打不了卡）。所以這裡一律取 better-sqlite3 原生連線，用 prepare(sql).run() 寫入，
// 錯誤同步拋出，由呼叫端 try/catch。禁止走 dbCall('run')、db.logAction、logSystemAction。
//
// 內容：getRawDb、ensureShiftRulesTable、audit、遲到規則的讀寫、
// 補登（resolveMissing、insertManual）、權限與時間驗證共用函式。

const { CREATE_SHIFT_RULES_SQL, SHIFT_RULES_TABLE } = require('./attendance-schema');
const calc = require('./attendance-calc');
const { parseHm } = calc;

// SecureDatabase 包著原生連線在 .db；傳進來若已是原生連線就直接用
function getRawDb(db) {
  const raw = (db && db.db) || db;
  if (!raw || typeof raw.prepare !== 'function') throw new Error('Database connection missing');
  return raw;
}

function ensureShiftRulesTable(db) {
  getRawDb(db).exec(CREATE_SHIFT_RULES_SQL);
}

// 稽核：寫進既有 system_logs（details 為 JSON 字串；level 只能 INFO/WARNING/DANGER）。
// 自己包 try/catch：失敗只 console.error，不影響主要操作、不拋出。
function audit(db, actor, action, details, level = 'WARNING') {
  try {
    const raw = getRawDb(db);
    const now = new Date().toISOString();
    const id = `log-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
    const text = typeof details === 'string' ? details : JSON.stringify(details === undefined ? {} : details);
    raw
      .prepare(
        'INSERT INTO system_logs (id, timestamp, user_id, user_name, action, details, level) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        id,
        now,
        (actor && actor.id) || 'system',
        (actor && actor.name) || 'system',
        action,
        text,
        ['INFO', 'WARNING', 'DANGER'].includes(level) ? level : 'WARNING'
      );
    return true;
  } catch (err) {
    console.error('[Attendance] audit write failed:', action, err && err.message);
    return false;
  }
}

const toRule = (row) =>
  row && {
    departmentId: row.department_id,
    startTime: row.start_time,
    graceMinutes: row.grace_minutes,
    updatedBy: row.updated_by,
    updatedAt: row.updated_at,
    // 「不用設時間」標記：start_time 嚴格等於空字串（grace_minutes 固定 0）
    noFixedHours: row.start_time === '',
  };

// 讀全部規則（可限定某部門）。表不存在視為「沒有規則」（migration 失敗時也不影響打卡）。
// 只回時間格式正確的列：標記列（start_time=''）與手改資料庫造成的壞字串都當作沒設，
// 所以今日名單、月報、整天沒打卡三個用途不用改，結果與「沒設」相同。
function getShiftRules(db, departmentId) {
  const raw = getRawDb(db);
  try {
    const rows =
      departmentId === undefined
        ? raw.prepare(`SELECT * FROM ${SHIFT_RULES_TABLE} ORDER BY department_id`).all()
        : raw.prepare(`SELECT * FROM ${SHIFT_RULES_TABLE} WHERE department_id = ?`).all(departmentId);
    return rows.filter((row) => parseHm(row.start_time) !== null).map(toRule);
  } catch (err) {
    if (/no such table/i.test(err && err.message)) return [];
    throw err;
  }
}

// 讀「不用設時間」的部門 id（依 id 排序）。不傳 departmentId＝不限部門；傳空字串＝回 []。
// 表不存在回 []，其他錯誤照拋。
function getNoFixedDepts(db, departmentId) {
  const raw = getRawDb(db);
  if (departmentId !== undefined && (typeof departmentId !== 'string' || departmentId === '')) return [];
  try {
    const rows =
      departmentId === undefined
        ? raw.prepare(`SELECT department_id FROM ${SHIFT_RULES_TABLE} WHERE start_time = '' ORDER BY department_id`).all()
        : raw
            .prepare(`SELECT department_id FROM ${SHIFT_RULES_TABLE} WHERE start_time = '' AND department_id = ? ORDER BY department_id`)
            .all(departmentId);
    return rows.map((r) => r.department_id);
  } catch (err) {
    if (/no such table/i.test(err && err.message)) return [];
    throw err;
  }
}

// 設定或取消某部門的上班時間。startTime 為 null＝取消設定。
// 驗證失敗回 { ok:false, error }，不寫入；成功回 { ok:true, before, after }。
function setShiftRule(db, { departmentId, startTime, graceMinutes, actor }) {
  if (typeof departmentId !== 'string' || !departmentId.trim() || departmentId.length > 100) {
    return { ok: false, error: '部門不正確' };
  }
  const raw = getRawDb(db);
  ensureShiftRulesTable(raw);
  const before = toRule(raw.prepare(`SELECT * FROM ${SHIFT_RULES_TABLE} WHERE department_id = ?`).get(departmentId)) || null;

  if (startTime === null) {
    raw.prepare(`DELETE FROM ${SHIFT_RULES_TABLE} WHERE department_id = ?`).run(departmentId);
    return { ok: true, before, after: null };
  }
  if (typeof startTime !== 'string' || parseHm(startTime) === null) {
    return { ok: false, error: '上班時間格式需為 HH:mm（00:00–23:59）' };
  }
  const grace = graceMinutes === undefined ? 0 : graceMinutes;
  if (!Number.isInteger(grace) || grace < 0 || grace > 120) {
    return { ok: false, error: '寬限分鐘需為 0 到 120 的整數' };
  }
  raw
    .prepare(
      `INSERT INTO ${SHIFT_RULES_TABLE} (department_id, start_time, grace_minutes, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(department_id) DO UPDATE SET
         start_time = excluded.start_time,
         grace_minutes = excluded.grace_minutes,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    )
    .run(departmentId, startTime.trim(), grace, (actor && actor.id) || null, new Date().toISOString());
  const after = toRule(raw.prepare(`SELECT * FROM ${SHIFT_RULES_TABLE} WHERE department_id = ?`).get(departmentId));
  return { ok: true, before, after };
}

// 標記或復原某部門的「不用設時間」。讀取、檢查、寫入在同一個 immediate 交易內，
// 所以舊畫面不會蓋掉別人剛設的時間。稽核由呼叫端在交易外寫（changed:true 才寫）。
// 成功回 { ok:true, changed, before, after }；失敗回 { ok:false, status:400|409, error, rule? }。
function setNoFixedHours(db, { departmentId, noFixedHours, replaceTime, actor }) {
  if (typeof departmentId !== 'string' || !departmentId.trim() || departmentId.length > 100) {
    return { ok: false, status: 400, error: '部門不正確' };
  }
  if (typeof noFixedHours !== 'boolean') {
    return { ok: false, status: 400, error: 'noFixedHours 必須是布林值' };
  }
  // replaceTime 只要出現就必須是 true，且必須搭配 noFixedHours: true
  if (replaceTime !== undefined && (replaceTime !== true || noFixedHours !== true)) {
    return { ok: false, status: 400, error: 'replaceTime 只能搭配 noFixedHours: true 且值為 true' };
  }
  const raw = getRawDb(db);
  ensureShiftRulesTable(raw);
  const actorId = (actor && actor.id) || null;

  const run = raw.transaction(() => {
    const row = raw.prepare(`SELECT * FROM ${SHIFT_RULES_TABLE} WHERE department_id = ?`).get(departmentId);
    const before = toRule(row) || null;
    const kind = !row ? 'NONE' : row.start_time === '' ? 'FLAG' : parseHm(row.start_time) !== null ? 'TIME' : 'BAD';
    const conflict = () => ({
      ok: false,
      status: 409,
      error: `這個部門剛才已設定為 ${row.start_time}`,
      rule: before,
    });
    const writeFlag = () => {
      raw
        .prepare(
          `INSERT INTO ${SHIFT_RULES_TABLE} (department_id, start_time, grace_minutes, updated_by, updated_at)
           VALUES (?, '', 0, ?, ?)
           ON CONFLICT(department_id) DO UPDATE SET
             start_time = '',
             grace_minutes = 0,
             updated_by = excluded.updated_by,
             updated_at = excluded.updated_at`
        )
        .run(departmentId, actorId, new Date().toISOString());
      const after = toRule(raw.prepare(`SELECT * FROM ${SHIFT_RULES_TABLE} WHERE department_id = ?`).get(departmentId));
      return { ok: true, changed: true, before, after };
    };

    if (noFixedHours) {
      if (kind === 'FLAG') return { ok: true, changed: false, before, after: before };
      if (kind === 'TIME' && replaceTime !== true) return conflict();
      return writeFlag(); // NONE、BAD，或 TIME＋replaceTime
    }
    // 復原
    if (kind === 'TIME') return conflict();
    if (kind === 'FLAG') {
      raw.prepare(`DELETE FROM ${SHIFT_RULES_TABLE} WHERE department_id = ?`).run(departmentId);
      return { ok: true, changed: true, before, after: null };
    }
    return { ok: true, changed: false, before, after: before }; // NONE、BAD：成功、不寫
  });
  return run.immediate();
}

// ---------------------------------------------------------------------------
// 補登（計畫 4.4）
// ---------------------------------------------------------------------------
const MAX_SHIFT_MINUTES = 960; // 16 小時，沿用下班打卡的警告值

const fail = (status, error) => ({ ok: false, status, error });

// 補登申請（punch-fix-store 頂端引用本檔，所以這裡只在函式內引用，避免循環）。
const punchFix = () => require('./punch-fix-store');

// 呼叫端在開交易「之前」呼叫：確保補登申請的表存在。回 false＝表建不起來，
// 這時 afterRecordWrite 會略過結案，既有的打卡、補登、修改、刪除照常運作。永不拋出。
function ensureFixTables(db) {
  try {
    return punchFix().ensureTables(db) === true;
  } catch (err) {
    console.error('[Attendance] ensureFixTables failed:', err && err.message);
    return false;
  }
}

// 打卡紀錄寫完後、同一個交易內呼叫：把因此失效的補登申請結案。回被結案的申請 id。
const closeFixRequests = (raw, o) => punchFix().afterRecordWrite(raw, o);

const AUDIT_FIELDS = [
  'id',
  'user_id',
  'date',
  'clock_in',
  'clock_out',
  'duration_minutes',
  'work_hours',
  'status',
  'clockout_missing',
  'is_manual',
  'manual_by',
  'manual_reason',
  'manual_at',
];
// 稽核用快照（只取關鍵欄位）
function snapshot(row) {
  if (!row) return null;
  const out = {};
  for (const k of AUDIT_FIELDS) out[k] = row[k] === undefined ? null : row[k];
  return out;
}

// 資料列 -> 前端慣用的 camelCase（與既有 /manual 回應一致，只增不減）
function formatRecord(row) {
  return {
    id: row.id,
    userId: row.user_id,
    date: row.date,
    clockIn: row.clock_in,
    clockOut: row.clock_out,
    durationMinutes: row.duration_minutes,
    workHours: row.work_hours,
    status: row.status,
    isManual: Boolean(row.is_manual),
    manualBy: row.manual_by,
    manualReason: row.manual_reason,
    manualAt: row.manual_at,
    clockoutMissing: Number(row.clockout_missing) === 1,
  };
}

// 補登／編輯／刪除權限：BOSS 任何人；MANAGER 只限一般員工與主管（不能動自己、其他經理、老闆；
// 查不到對象＝帳號已刪，仍可）；SUPERVISOR 只限同部門「一般員工」
// （主管不能動自己的，也不能動其他主管的）；其他角色一律不行。
function checkManagePermission(actor, target) {
  const role = actor && actor.role;
  if (role === 'BOSS') return { ok: true };
  if (role === 'MANAGER') {
    if (target && target.id === actor.id) return fail(403, '不能處理自己的打卡紀錄');
    if (target && (target.role === 'MANAGER' || target.role === 'BOSS')) return fail(403, '請由老闆處理');
    return { ok: true };
  }
  if (role === 'SUPERVISOR') {
    if (!target || target.department !== actor.department) return fail(403, '只能處理同部門下屬的紀錄');
    if (target.role !== 'EMPLOYEE') return fail(403, '只能處理一般員工的紀錄');
    return { ok: true };
  }
  return fail(403, '權限不足');
}

// 上下班時間驗證：下班要晚於上班、不超過 16 小時、不可晚於現在。通過回 null，否則回錯誤訊息。
// opts.tooLongMessage：超過 16 小時時改用的文字（沒傳時文字與原本完全相同）
function validateTimes(inMs, outMs, nowMs, opts) {
  if (!Number.isFinite(inMs) || !Number.isFinite(outMs)) return '時間格式不正確';
  if (outMs <= inMs) return '下班要晚於上班（跨日請勾「隔天」）';
  if (calc.minutesBetween(inMs, outMs) > MAX_SHIFT_MINUTES) return (opts && opts.tooLongMessage) || '本班超過 16 小時，請確認日期與時間';
  if (outMs > nowMs) return '下班時間不可晚於現在';
  return null;
}

// 兩個毫秒是否在同一分鐘
const sameMinute = (a, b) =>
  Number.isFinite(a) && Number.isFinite(b) && Math.floor(a / 60000) === Math.floor(b / 60000);

// 佔位值判斷：待補登紀錄（clockout_missing=1）的 clock_out 是複製 clock_in 的佔位值。
// 送來的下班時間空白，或與該筆「原本的 clock_in」同一分鐘，都視為「沒提供下班」。
// outMs 為 null 代表沒送（或空白）。
function isPlaceholderOut(existing, outMs) {
  if (Number(existing.clockout_missing) !== 1) return false;
  if (outMs === null || outMs === undefined) return true;
  // 也比對「目前存的 clock_out」（佔位值本身）：只改過上班時間的待補登紀錄，clock_out 仍是舊佔位值
  return (
    sameMinute(outMs, calc.parseStored(existing.clock_in, existing.date)) ||
    sameMinute(outMs, calc.parseStored(existing.clock_out, existing.date))
  );
}

// 把一筆待補登／未簽退的紀錄補上下班時間（只動下班欄位）＋稽核。
// 不開交易、不驗證；呼叫端（resolveMissing、確認申請）負責驗證與交易（交易函式必須同步）。
// 寫完在同一個交易內呼叫 afterRecordWrite（結案失效的補登申請）。
// 回 { ok:true, row, before, closedFixIds } 或 { ok:false, status:409 }（這筆剛好被別人處理）。
function writeClockOut(raw, { rec, outMs, reason, actor, nowMs }) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const inMs = calc.parseStored(rec.clock_in, calc.recordDay(rec));
  const outIso = new Date(outMs).toISOString();
  const minutes = calc.minutesBetween(inMs, outMs);
  const nowIso = new Date(now).toISOString();
  const info = raw
    .prepare(
      `UPDATE attendance_records
       SET clock_out = ?, duration_minutes = ?, work_hours = ?, status = 'OFFLINE', clockout_missing = 0,
           is_manual = 1, manual_by = ?, manual_at = ?, manual_reason = ?
       WHERE id = ? AND (clockout_missing = 1 OR clock_out IS NULL)`
    )
    .run(outIso, minutes, (minutes / 60).toFixed(2), actor.id, nowIso, reason, rec.id);
  if (info.changes === 0) return fail(409, '這筆已被處理，請重新整理');

  const row = raw.prepare('SELECT * FROM attendance_records WHERE id = ?').get(rec.id);
  audit(raw, actor, 'ATTENDANCE_RESOLVE', {
    recordId: rec.id,
    userId: rec.user_id,
    date: rec.date,
    before: snapshot(rec),
    after: snapshot(row),
    reason,
  });
  const closedFixIds = closeFixRequests(raw, { recordId: rec.id, userId: rec.user_id, actor, nowMs: now });
  return { ok: true, row, before: snapshot(rec), closedFixIds };
}

// 補登一筆待補登／未簽退的紀錄（只動這一筆的下班欄位，clock_in 絕不改）。
// 同步函式；回 { ok:true, row, before } 或 { ok:false, status, error }。
function resolveMissing(db, { id, clockOut, clockOutDate, reason, actor, nowMs }) {
  const raw = getRawDb(db);
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const rec = raw.prepare('SELECT * FROM attendance_records WHERE id = ?').get(id);
  if (!rec) return fail(404, '記錄不存在');

  const target = raw.prepare('SELECT * FROM users WHERE id = ?').get(rec.user_id);
  const perm = checkManagePermission(actor, target);
  if (!perm.ok) return perm;

  const eligible = Number(rec.clockout_missing) === 1 || rec.clock_out === null || rec.clock_out === undefined;
  if (!eligible) return fail(400, '這筆已有下班時間');
  const day = calc.recordDay(rec);
  const inMs = calc.parseStored(rec.clock_in, day);
  if (inMs === null) return fail(400, '上班時間損毀，請老闆用編輯修正');

  if (typeof reason !== 'string' || !reason.trim()) return fail(400, '請填寫補登原因');
  if (typeof clockOut !== 'string' || calc.parseHm(clockOut) === null) {
    return fail(400, '下班時間格式需為 HH:mm');
  }
  const outDate = clockOutDate === undefined || clockOutDate === null || clockOutDate === '' ? day : clockOutDate;
  if (!calc.isValidDateStr(outDate) || (outDate !== day && outDate !== calc.addDaysStr(day, 1))) {
    return fail(400, '下班日期只能是上班當天或隔天');
  }
  const outIso = calc.toStoredIso(outDate, clockOut.trim());
  const outMs = outIso ? Date.parse(outIso) : null;
  const bad = validateTimes(inMs, outMs, now);
  if (bad) return fail(400, bad);

  ensureFixTables(db); // 在交易外；失敗只是略過結案
  return raw.transaction(() => writeClockOut(raw, { rec, outMs, reason: reason.trim(), actor, nowMs: now }))();
}

// 新增一筆完整的補登紀錄（INSERT）＋稽核＋結案重疊的整天申請（同一個交易內）。
// 不開交易、不驗證；呼叫端負責驗證與交易（交易函式必須同步）。回 { ok:true, row, closedFixIds }。
function insertShift(raw, { userId, date, inMs, outMs, reason, actor, nowMs }) {
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const minutes = calc.minutesBetween(inMs, outMs);
  const id = 'attendance-' + now + '-' + Math.random().toString(36).slice(2, 11);
  const nowIso = new Date(now).toISOString();
  raw
    .prepare(
      'INSERT INTO attendance_records (id, user_id, date, clock_in, clock_out, duration_minutes, work_hours, status, is_manual, manual_by, manual_reason, manual_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      id,
      userId,
      date,
      new Date(inMs).toISOString(),
      new Date(outMs).toISOString(),
      minutes,
      (minutes / 60).toFixed(2),
      'OFFLINE',
      1,
      actor.id,
      reason,
      nowIso,
      nowIso
    );
  const row = raw.prepare('SELECT * FROM attendance_records WHERE id = ?').get(id);
  audit(raw, actor, 'ATTENDANCE_CREATE', {
    recordId: id,
    userId,
    date,
    mode: 'create',
    before: null,
    after: snapshot(row),
    reason,
  });
  const closedFixIds = closeFixRequests(raw, { recordId: id, userId, actor, nowMs: now });
  return { ok: true, row, closedFixIds };
}

// 新增一筆完整的補登紀錄（日期＋上班 HH:mm＋下班 HH:mm，營業時區），同步。
// 呼叫端負責權限與「該日是否已有紀錄」的判斷。回 { ok:true, row } 或 { ok:false, status, error }。
function insertManual(db, { userId, date, clockIn, clockOut, reason, actor, nowMs }) {
  const raw = getRawDb(db);
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();
  const toMs = (v) => (typeof v === 'string' ? calc.parseStored(`${date}T${v.trim()}`, date) : null);
  const inMs = toMs(clockIn);
  const outMs = toMs(clockOut);
  if (inMs === null || outMs === null) return fail(400, '時間格式不正確');
  const bad = validateTimes(inMs, outMs, now);
  if (bad) return fail(400, bad);

  ensureFixTables(db); // 在交易外；失敗只是略過結案
  return raw.transaction(() => insertShift(raw, { userId, date, inMs, outMs, reason, actor, nowMs: now }))();
}

// AI／service-api／super-ai 三條補登共用（計畫 4.6）。同步函式，永不拋出。
// 一律回 { success, message }；失敗時 success=false。
// 檢查：①缺上班或下班時間就失敗（不捏造 09:00／18:00）②日期須為 YYYY-MM-DD 且不在未來
// ③對象只接受姓名完全相同且唯一（模糊比對到、或同名多人 → 失敗並請給全名；
//   這裡自己查詢，不使用各檔共用的 findUserByName）④SUPERVISOR 只能補同部門一般員工
// ⑤當天有未簽退或待補登的那筆就轉 resolveMissing，已有完整紀錄就失敗 ⑥寫稽核。
function createManual(db, { userName, date, clockIn, clockOut, reason, actor, nowMs } = {}) {
  try {
    const raw = getRawDb(db);
    const now = Number.isFinite(nowMs) ? nowMs : Date.now();
    const pad = (v) => (typeof v === 'string' && /^\d:\d{2}$/.test(v.trim()) ? `0${v.trim()}` : v);
    const inHm = pad(clockIn);
    const outHm = pad(clockOut);
    if (typeof inHm !== 'string' || typeof outHm !== 'string' || !inHm.trim() || !outHm.trim()) {
      return { success: false, message: '請提供上下班時間' };
    }
    if (calc.parseHm(inHm) === null || calc.parseHm(outHm) === null) {
      return { success: false, message: '上下班時間格式需為 HH:mm' };
    }
    const today = calc.bizToday(now);
    const day = date === undefined || date === null || date === '' ? today : date;
    if (!calc.isValidDateStr(day)) return { success: false, message: '日期格式需為 YYYY-MM-DD' };
    if (day > today) return { success: false, message: '日期不可晚於今天' };

    if (typeof userName !== 'string' || !userName.trim()) return { success: false, message: '請提供員工姓名' };
    const name = userName.trim();
    const exact = raw.prepare('SELECT * FROM users WHERE name = ?').all(name);
    if (exact.length > 1) return { success: false, message: `有多位同名的「${name}」，請提供全名或其他可辨識資訊` };
    if (exact.length === 0) {
      const like = raw.prepare('SELECT id FROM users WHERE name LIKE ? LIMIT 1').get(`%${name}%`);
      return {
        success: false,
        message: like ? `找不到姓名完全相同的「${name}」，請提供全名` : `找不到用戶「${name}」`,
      };
    }
    const target = exact[0];

    const perm = checkManagePermission(actor, target);
    if (!perm.ok) return { success: false, message: perm.error };

    const note = typeof reason === 'string' && reason.trim() ? reason.trim() : 'AI 補登';
    const existing = raw
      .prepare(
        'SELECT * FROM attendance_records WHERE user_id = ? AND date = ? ORDER BY (clock_out IS NULL OR clockout_missing = 1) DESC, clock_in DESC'
      )
      .get(target.id, day);
    if (existing) {
      if (existing.clock_out && Number(existing.clockout_missing) !== 1) {
        return { success: false, message: `${target.name} 在 ${day} 已有完整的打卡紀錄` };
      }
      const r = resolveMissing(db, { id: existing.id, clockOut: outHm.trim(), reason: note, actor, nowMs: now });
      if (!r.ok) return { success: false, message: r.error };
      return {
        success: true,
        message: `已為 ${target.name} 補登 ${day} 的下班時間`,
        recordId: r.row.id,
        closedFixIds: r.closedFixIds,
      };
    }
    const r = insertManual(db, {
      userId: target.id,
      date: day,
      clockIn: inHm.trim(),
      clockOut: outHm.trim(),
      reason: note,
      actor,
      nowMs: now,
    });
    if (!r.ok) return { success: false, message: r.error };
    return {
      success: true,
      message: `已為 ${target.name} 補登 ${day} 的出勤紀錄`,
      recordId: r.row.id,
      closedFixIds: r.closedFixIds,
    };
  } catch (err) {
    console.error('[Attendance] createManual failed:', err && err.message);
    return { success: false, message: '補登寫入失敗，未做任何變更' };
  }
}

module.exports = {
  createManual,
  getRawDb,
  ensureShiftRulesTable,
  audit,
  getShiftRules,
  getNoFixedDepts,
  setShiftRule,
  setNoFixedHours,
  MAX_SHIFT_MINUTES,
  snapshot,
  formatRecord,
  checkManagePermission,
  validateTimes,
  sameMinute,
  isPlaceholderOut,
  resolveMissing,
  insertManual,
  writeClockOut,
  insertShift,
  ensureFixTables,
};
