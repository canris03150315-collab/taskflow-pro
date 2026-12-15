"use strict";
// 補登申請：資料表與員工端規則（全部同步函式，沒有 HTTP 路由）。
//
// 員工漏打下班卡時自己送出申請，主管確認後才會寫進打卡紀錄；本檔只負責「申請」本身：
// 送出、修改、撤回、已看過、提醒次數、自己的清單。申請未確認前，attendance_records 不得有任何變動。
// 確認／退回／自動結案（Task 3）、API 與推播（Task 4）不在這裡。
//
// 寫入規則（與 attendance-store.js 相同）：一律 getRawDb(db).prepare(sql).run() 同步寫入，
// 禁止 dbCall('run')；檢查與寫入包在同一個 raw.transaction 內（交易函式不得有 await）；
// 建表只能在交易外（ensureTables）。時間一律用 attendance-calc（UTC+8），先 parseStored 轉毫秒再比。

const calc = require('./attendance-calc');
const attendanceStore = require('./attendance-store');
const schema = require('./attendance-schema');

const { getRawDb, audit, validateTimes, snapshot } = attendanceStore;

const REQ_TABLE = schema.FIX_REQUESTS_TABLE;
const PROMPT_TABLE = schema.FIX_PROMPTS_TABLE;

const MSG_UNAVAILABLE = '補登申請暫時無法使用，請稍後再試';
const MSG_STALE = '這筆已變更，請重新整理';
const MSG_DUP = '這筆已經送出過了';
const MSG_TOO_LONG = '一班最多 16 小時，請確認日期與時間';
const APPLY_WINDOW_DAYS = 31; // 員工可申請的天數
const BANNER_WINDOW_DAYS = 14; // 橫幅回看的天數

const fail = (status, error, extra) => ({ ok: false, status, error, ...(extra || {}) });

// ---------------------------------------------------------------------------
// 建表
// ---------------------------------------------------------------------------
// 已建好表的連線（WeakSet，連線被回收就跟著消失）。失敗不記，下次再試。
const readyConnections = new WeakSet();

// 在交易外建表。成功回 true；失敗只 console.error 並回 false。
function ensureTables(db) {
  let raw;
  try {
    raw = getRawDb(db);
  } catch (err) {
    console.error('[PunchFix] ensureTables: no database connection:', err && err.message);
    return false;
  }
  if (readyConnections.has(raw)) return true;
  try {
    for (const sql of schema.FIX_REQUESTS_STATEMENTS) raw.exec(sql);
    readyConnections.add(raw);
    return true;
  } catch (err) {
    console.error('[PunchFix] ensureTables failed:', err && err.message);
    return false;
  }
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------
const nowOf = (nowMs) => (Number.isFinite(nowMs) ? nowMs : Date.now());
const floorMin = (ms) => Math.floor(ms / 60000) * 60000;
const pad2 = (n) => String(n).padStart(2, '0');
// 兩段 [a,b) 與 [c,d)（毫秒，已取到分鐘）是否重疊。findOverlap、checkRequestTimes、自動結案共用這一個。
const intervalsOverlap = (a, b, c, d) => a < d && c < b;

// 毫秒 -> '12/15 08:30'（台灣時間）
function fmtMdHm(ms) {
  const day = calc.bizDate(ms);
  const min = calc.bizMinutesOfDay(ms);
  return `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))} ${pad2(Math.floor(min / 60))}:${pad2(min % 60)}`;
}
const fmtHm = (ms) => fmtMdHm(ms).split(' ')[1];

function cleanReason(reason) {
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (!text) return { error: fail(400, '請填寫補登原因') };
  if (text.length > 200) return { error: fail(400, '補登原因最多 200 字') };
  return { text };
}

// 申請的下班日期：只能是上班當天或隔天，預設當天
function resolveOutDate(day, clockOutDate) {
  const d = clockOutDate === undefined || clockOutDate === null || clockOutDate === '' ? day : clockOutDate;
  if (!calc.isValidDateStr(d) || (d !== day && d !== calc.addDaysStr(day, 1))) return null;
  return d;
}

// ---------------------------------------------------------------------------
// 申請列 -> camelCase（Task 4 沿用並加欄位）
// ---------------------------------------------------------------------------
const REQUEST_SELECT = `SELECT r.*, u.name AS user_name, u.department AS user_department, u.role AS user_role, d.name AS decided_by_name
  FROM ${REQ_TABLE} r
  LEFT JOIN users u ON u.id = r.user_id
  LEFT JOIN users d ON d.id = r.decided_by`;

function formatRequest(row) {
  if (!row) return null;
  const inMs = calc.parseStored(row.clock_in, row.date);
  const outMs = calc.parseStored(row.clock_out, row.date);
  return {
    id: row.id,
    userId: row.user_id,
    userName: row.user_name === undefined ? null : row.user_name,
    department: row.user_department === undefined ? null : row.user_department,
    kind: row.kind,
    recordId: row.record_id === undefined ? null : row.record_id,
    date: row.date,
    clockIn: row.clock_in,
    clockOut: row.clock_out,
    minutes: calc.minutesBetween(inMs, outMs),
    reason: row.reason,
    status: row.status,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    decidedByName: row.decided_by_name === undefined ? null : row.decided_by_name,
    decidedAt: row.decided_at === undefined ? null : row.decided_at,
    decisionNote: row.decision_note === undefined ? null : row.decision_note,
    selfHandled: Number(row.self_handled) === 1,
  };
}

const getRequestRow = (raw, id) => raw.prepare(`${REQUEST_SELECT} WHERE r.id = ?`).get(id);

// ---------------------------------------------------------------------------
// 重疊檢查
// ---------------------------------------------------------------------------
// 查本人 inMs 所在日前後 2 天內的全部紀錄，回第一筆（依上班時間）與 [inMs, outMs) 重疊的紀錄，沒有回 null。
// 時間先取到分鐘；已簽退＝[in, out)；進行中＝[in, ∞)；待補登＝單一時間點 in；
// 上班時間解析不出來的略過。待補登判斷需要現在時間：opts.nowMs（沒給用系統時間）。
function findOverlap(raw, { userId, inMs, outMs, excludeRecordId, nowMs }) {
  const day = calc.bizDate(inMs);
  if (day === null || !Number.isFinite(outMs)) return null;
  const now = nowOf(nowMs);
  const a = floorMin(inMs);
  const b = floorMin(outMs);
  const rows = raw
    .prepare('SELECT * FROM attendance_records WHERE user_id = ? AND date >= ? AND date <= ?')
    .all(userId, calc.addDaysStr(day, -2), calc.addDaysStr(day, 2));

  const hits = [];
  for (const row of rows) {
    if (excludeRecordId && row.id === excludeRecordId) continue;
    const rowIn = calc.parseStored(row.clock_in, row.date);
    if (rowIn === null) continue;
    const c = floorMin(rowIn);
    let d; // null＝點；Infinity＝進行中
    if (calc.isPendingFix(row, now)) {
      d = null;
    } else if (row.clock_out === null || row.clock_out === undefined) {
      d = Infinity;
    } else {
      const rowOut = calc.parseStored(row.clock_out, row.date);
      d = rowOut === null || floorMin(rowOut) <= c ? null : floorMin(rowOut);
    }
    const overlap = d === null ? a <= c && c < b : intervalsOverlap(a, b, c, d);
    if (overlap) hits.push({ row, c });
  }
  hits.sort((x, y) => x.c - y.c);
  return hits.length ? hits[0].row : null;
}

// 重疊的文字：撞到的班晚於申請的上班時間，提示下班要填多早；否則說重疊
function overlapMessage(inMs, conflictInMs) {
  const c = floorMin(conflictInMs);
  if (c > floorMin(inMs)) {
    return `${fmtMdHm(c)} 已有上班卡，下班時間請填 ${fmtHm(c)} 或更早`;
  }
  return `和 ${fmtMdHm(c)} 的班重疊，請確認時間`;
}

// 送出與修改共用的時間檢查（Task 3 的確認也要跑同一套）：
// validateTimes（含 16 小時、不晚於現在）＋與本人其他紀錄重疊＋與本人其他 PENDING 申請重疊。
// 通過回 null，否則回錯誤訊息。excludeRecordId／excludeRequestId 排除申請自己。
function checkRequestTimes(raw, { userId, inMs, outMs, nowMs, excludeRecordId, excludeRequestId }) {
  const bad = validateTimes(inMs, outMs, nowMs, { tooLongMessage: MSG_TOO_LONG });
  if (bad) return bad;

  const hit = findOverlap(raw, { userId, inMs, outMs, excludeRecordId, nowMs });
  if (hit) {
    const hitIn = calc.parseStored(hit.clock_in, hit.date);
    return overlapMessage(inMs, hitIn);
  }

  const a = floorMin(inMs);
  const b = floorMin(outMs);
  const pendings = raw
    .prepare(`SELECT id, record_id, date, clock_in, clock_out FROM ${REQ_TABLE} WHERE user_id = ? AND status = 'PENDING'`)
    .all(userId);
  let found = null;
  for (const p of pendings) {
    if (excludeRequestId && p.id === excludeRequestId) continue;
    if (excludeRecordId && p.record_id === excludeRecordId) continue;
    const pIn = calc.parseStored(p.clock_in, p.date);
    const pOut = calc.parseStored(p.clock_out, p.date);
    if (pIn === null || pOut === null) continue;
    const c = floorMin(pIn);
    const d = floorMin(pOut);
    if (intervalsOverlap(a, b, c, d) && (!found || c < found)) found = c;
  }
  if (found !== null) return overlapMessage(inMs, found);
  return null;
}

// ---------------------------------------------------------------------------
// 漏卡項目
// ---------------------------------------------------------------------------
function openRequestForRecord(raw, recordId) {
  return raw
    .prepare(
      `${REQUEST_SELECT} WHERE r.kind = 'CLOCK_OUT' AND r.record_id = ? AND r.status IN ('PENDING', 'REJECTED')
       ORDER BY r.updated_at DESC LIMIT 1`
    )
    .get(recordId);
}

function promptCountOf(raw, recordId) {
  const row = raw.prepare(`SELECT count FROM ${PROMPT_TABLE} WHERE record_id = ?`).get(recordId);
  return row ? row.count : 0;
}

// 漏卡項目的上班時間：解析得出來就回 UTC ISO（舊格式沒有時區，前端會誤判），解析不出回 null
function missingClockIn(rec) {
  const ms = calc.parseStored(rec.clock_in, calc.recordDay(rec));
  return ms === null ? null : new Date(ms).toISOString();
}

// MissingItem：{ recordId, date, clockIn, promptCount, request }
function buildMissingItem(raw, rec) {
  return {
    recordId: rec.id,
    date: calc.recordDay(rec),
    clockIn: missingClockIn(rec),
    promptCount: promptCountOf(raw, rec.id),
    request: formatRequest(openRequestForRecord(raw, rec.id)) || null,
  };
}

// ---------------------------------------------------------------------------
// 交易包裝：唯一索引衝突 -> 409；其他錯誤 -> 500（不讓例外漏出去，且交易已整個回滾）
// ---------------------------------------------------------------------------
function runTx(db, label, fn) {
  const raw = getRawDb(db);
  try {
    return raw.transaction(fn)();
  } catch (err) {
    // 確認時寫入打卡紀錄失敗：哨兵讓整個交易回復，這裡回寫入函式的結果
    if (err && err.punchFixAbort === true) return err.result;
    if (err && (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint failed/i.test(err.message || ''))) {
      return fail(409, MSG_DUP);
    }
    console.error(`[PunchFix] ${label} failed:`, err && err.message);
    return fail(500, '補登申請失敗，未做任何變更');
  }
}

const unavailable = () => fail(503, MSG_UNAVAILABLE);

// 比照 SELF_FLAG_ABORT：在交易內丟出，整個交易回復（申請狀態一併回復）
const abortTx = (result) => ({ punchFixAbort: true, result });

function newId(now) {
  return 'fixreq-' + now + '-' + Math.random().toString(36).slice(2, 10);
}

// ---------------------------------------------------------------------------
// submit
// ---------------------------------------------------------------------------
function submit(db, { actor, kind, recordId, date, clockIn, clockOut, clockOutDate, reason, nowMs } = {}) {
  if (!ensureTables(db)) return unavailable();
  const now = nowOf(nowMs);
  const raw = getRawDb(db);

  const rs = cleanReason(reason);
  if (rs.error) return rs.error;
  if (kind !== 'CLOCK_OUT' && kind !== 'FULL_DAY') return fail(400, '申請類型不正確');
  if (typeof clockOut !== 'string' || calc.parseHm(clockOut) === null) return fail(400, '下班時間格式需為 HH:mm');
  if (kind === 'FULL_DAY') {
    if (typeof clockIn !== 'string' || calc.parseHm(clockIn) === null) return fail(400, '上班時間格式需為 HH:mm');
    if (!calc.isValidDateStr(date)) return fail(400, '日期格式需為 YYYY-MM-DD');
  }

  return runTx(db, 'submit', () => {
    const today = calc.bizToday(now);
    const earliest = calc.addDaysStr(today, -APPLY_WINDOW_DAYS);
    const nowIso = new Date(now).toISOString();
    let day;
    let inMs;
    let rec = null;
    let reuse = null;

    if (kind === 'CLOCK_OUT') {
      rec = raw.prepare('SELECT * FROM attendance_records WHERE id = ? AND user_id = ?').get(recordId, actor.id);
      if (!rec) return fail(404, '找不到這筆打卡紀錄');
      if (!calc.isPendingFix(rec, now)) return fail(400, '這筆不是待補登的紀錄');
      day = calc.recordDay(rec);
      if (!day) return fail(400, '上班時間損毀，請找老闆處理');
      inMs = calc.parseStored(rec.clock_in, day);
      if (inMs === null) return fail(400, '上班時間損毀，請找老闆處理');
      if (day < earliest) return fail(400, `只能申請 ${APPLY_WINDOW_DAYS} 天內的補登`);

      const dup = raw
        .prepare(`SELECT id FROM ${REQ_TABLE} WHERE kind = 'CLOCK_OUT' AND record_id = ? AND status = 'PENDING'`)
        .get(rec.id);
      if (dup) return fail(409, MSG_DUP);
      reuse = raw
        .prepare(
          `SELECT * FROM ${REQ_TABLE} WHERE kind = 'CLOCK_OUT' AND record_id = ? AND status IN ('REJECTED', 'WITHDRAWN')
           ORDER BY updated_at DESC LIMIT 1`
        )
        .get(rec.id);
    } else {
      day = date;
      if (day > today) return fail(400, '日期不可晚於今天');
      if (day < earliest) return fail(400, `只能申請 ${APPLY_WINDOW_DAYS} 天內的補登`);
      const missing = raw
        .prepare('SELECT * FROM attendance_records WHERE user_id = ? AND date = ?')
        .all(actor.id, day)
        .find((r) => calc.isPendingFix(r, now));
      if (missing) {
        return fail(409, '這天有一筆漏打的下班卡，請直接補登下班時間', {
          code: 'HAS_MISSING',
          item: buildMissingItem(raw, missing),
        });
      }
      const inIso0 = calc.toStoredIso(day, clockIn);
      inMs = inIso0 ? Date.parse(inIso0) : null;
      if (inMs === null) return fail(400, '上班時間格式需為 HH:mm');
      const dup = raw
        .prepare(`SELECT id FROM ${REQ_TABLE} WHERE kind = 'FULL_DAY' AND user_id = ? AND clock_in = ? AND status = 'PENDING'`)
        .get(actor.id, inIso0);
      if (dup) return fail(409, MSG_DUP);
    }

    const outDate = resolveOutDate(day, clockOutDate);
    if (!outDate) return fail(400, '下班日期只能是上班當天或隔天');
    const outIso = calc.toStoredIso(outDate, clockOut.trim());
    const outMs = outIso ? Date.parse(outIso) : null;
    if (outMs === null) return fail(400, '下班時間格式需為 HH:mm');

    const msg = checkRequestTimes(raw, {
      userId: actor.id,
      inMs,
      outMs,
      nowMs: now,
      excludeRecordId: rec ? rec.id : null,
      excludeRequestId: reuse ? reuse.id : null,
    });
    if (msg) return fail(400, msg);

    const inIso = new Date(inMs).toISOString();
    let id;
    let before = null;
    if (reuse) {
      id = reuse.id;
      before = reuse;
      const info = raw
        .prepare(
          `UPDATE ${REQ_TABLE}
           SET status = 'PENDING', version = version + 1, orig_clock_in = ?, clock_in = ?, clock_out = ?, reason = ?,
               updated_at = ?, decided_by = NULL, decided_at = NULL, decision_note = NULL, result_record_id = NULL,
               self_handled = 0, seen_at = NULL
           WHERE id = ? AND status IN ('REJECTED', 'WITHDRAWN')`
        )
        .run(inIso, inIso, outIso, rs.text, nowIso, id);
      if (info.changes === 0) return fail(409, MSG_STALE);
    } else {
      id = newId(now);
      raw
        .prepare(
          `INSERT INTO ${REQ_TABLE}
           (id, user_id, kind, record_id, date, orig_clock_in, clock_in, clock_out, reason, status, version, created_at, updated_at, self_handled)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 1, ?, ?, 0)`
        )
        .run(id, actor.id, kind, rec ? rec.id : null, day, inIso, inIso, outIso, rs.text, nowIso, nowIso);
    }
    const after = raw.prepare(`SELECT * FROM ${REQ_TABLE} WHERE id = ?`).get(id);
    audit(db, actor, 'ATTENDANCE_FIX_SUBMIT', {
      requestId: id,
      kind,
      userId: actor.id,
      recordId: rec ? rec.id : null,
      date: day,
      before,
      after,
      recordBefore: rec ? snapshot(rec) : null,
    });
    // 老闆送出自己的申請：不需確認，同一交易內直接套用（與確認走同一段寫入）
    if (actor.role === 'BOSS') {
      return applyRequest(db, raw, after, { actor, rec, inMs, outMs, now, self: true });
    }
    return { ok: true, request: formatRequest(getRequestRow(raw, id)) };
  });
}

// ---------------------------------------------------------------------------
// edit
// ---------------------------------------------------------------------------
function edit(db, { actor, id, version, clockIn, clockOut, clockOutDate, reason, nowMs } = {}) {
  if (!ensureTables(db)) return unavailable();
  const now = nowOf(nowMs);
  const raw = getRawDb(db);

  return runTx(db, 'edit', () => {
    const row = raw.prepare(`SELECT * FROM ${REQ_TABLE} WHERE id = ? AND user_id = ?`).get(id, actor.id);
    if (!row) return fail(404, '找不到這筆申請');
    if ((row.status !== 'PENDING' && row.status !== 'REJECTED') || Number(version) !== row.version) {
      return fail(409, MSG_STALE);
    }

    const rs = cleanReason(reason);
    if (rs.error) return rs.error;
    if (typeof clockOut !== 'string' || calc.parseHm(clockOut) === null) return fail(400, '下班時間格式需為 HH:mm');

    let inMs;
    let rec = null;
    if (row.kind === 'CLOCK_OUT') {
      // 忽略傳入的 clockIn；一律重新取紀錄當下的上班時間
      rec = raw.prepare('SELECT * FROM attendance_records WHERE id = ? AND user_id = ?').get(row.record_id, actor.id);
      if (!rec || !calc.isPendingFix(rec, now)) return fail(409, MSG_STALE);
      inMs = calc.parseStored(rec.clock_in, calc.recordDay(rec));
      if (inMs === null) return fail(400, '上班時間損毀，請找老闆處理');
    } else {
      if (typeof clockIn !== 'string' || calc.parseHm(clockIn) === null) return fail(400, '上班時間格式需為 HH:mm');
      const iso = calc.toStoredIso(row.date, clockIn.trim());
      inMs = iso ? Date.parse(iso) : null;
      if (inMs === null) return fail(400, '上班時間格式需為 HH:mm');
    }
    const inIso = new Date(inMs).toISOString();

    const outDate = resolveOutDate(row.date, clockOutDate);
    if (!outDate) return fail(400, '下班日期只能是上班當天或隔天');
    const outIso = calc.toStoredIso(outDate, clockOut.trim());
    const outMs = outIso ? Date.parse(outIso) : null;
    if (outMs === null) return fail(400, '下班時間格式需為 HH:mm');

    if (row.kind === 'FULL_DAY') {
      const dup = raw
        .prepare(
          `SELECT id FROM ${REQ_TABLE} WHERE kind = 'FULL_DAY' AND user_id = ? AND clock_in = ? AND status = 'PENDING' AND id <> ?`
        )
        .get(actor.id, inIso, row.id);
      if (dup) return fail(409, MSG_DUP);
    }

    const msg = checkRequestTimes(raw, {
      userId: actor.id,
      inMs,
      outMs,
      nowMs: now,
      excludeRecordId: rec ? rec.id : null,
      excludeRequestId: row.id,
    });
    if (msg) return fail(400, msg);

    const nowIso = new Date(now).toISOString();
    const info = raw
      .prepare(
        `UPDATE ${REQ_TABLE}
         SET status = 'PENDING', version = version + 1, orig_clock_in = ?, clock_in = ?, clock_out = ?, reason = ?,
             updated_at = ?, decided_by = NULL, decided_at = NULL, decision_note = NULL, result_record_id = NULL,
             self_handled = 0, seen_at = NULL
         WHERE id = ? AND version = ? AND status IN ('PENDING', 'REJECTED')`
      )
      .run(row.kind === 'CLOCK_OUT' ? inIso : row.orig_clock_in, inIso, outIso, rs.text, nowIso, row.id, row.version);
    if (info.changes === 0) return fail(409, MSG_STALE);

    const after = raw.prepare(`SELECT * FROM ${REQ_TABLE} WHERE id = ?`).get(row.id);
    audit(db, actor, 'ATTENDANCE_FIX_EDIT', {
      requestId: row.id,
      kind: row.kind,
      userId: actor.id,
      recordId: row.record_id,
      date: row.date,
      before: row,
      after,
    });
    if (actor.role === 'BOSS') {
      return applyRequest(db, raw, after, { actor, rec, inMs, outMs, now, self: true });
    }
    return { ok: true, request: formatRequest(getRequestRow(raw, row.id)) };
  });
}

// ---------------------------------------------------------------------------
// withdraw
// ---------------------------------------------------------------------------
function withdraw(db, { actor, id, version, nowMs } = {}) {
  if (!ensureTables(db)) return unavailable();
  const now = nowOf(nowMs);
  const raw = getRawDb(db);

  return runTx(db, 'withdraw', () => {
    const row = raw.prepare(`SELECT * FROM ${REQ_TABLE} WHERE id = ? AND user_id = ?`).get(id, actor.id);
    if (!row) return fail(404, '找不到這筆申請');
    if ((row.status !== 'PENDING' && row.status !== 'REJECTED') || Number(version) !== row.version) {
      return fail(409, MSG_STALE);
    }
    const info = raw
      .prepare(
        `UPDATE ${REQ_TABLE} SET status = 'WITHDRAWN', version = version + 1, updated_at = ?
         WHERE id = ? AND version = ? AND status IN ('PENDING', 'REJECTED')`
      )
      .run(new Date(now).toISOString(), row.id, row.version);
    if (info.changes === 0) return fail(409, MSG_STALE);

    const after = raw.prepare(`SELECT * FROM ${REQ_TABLE} WHERE id = ?`).get(row.id);
    audit(db, actor, 'ATTENDANCE_FIX_WITHDRAW', {
      requestId: row.id,
      kind: row.kind,
      userId: actor.id,
      recordId: row.record_id,
      date: row.date,
      before: row,
      after,
    });
    return { ok: true, request: formatRequest(getRequestRow(raw, row.id)) };
  });
}

// ---------------------------------------------------------------------------
// 確認、退回、自動結案（Task 3）
// ---------------------------------------------------------------------------
const MSG_NO_PERM = '沒有權限處理這筆';
// 最前面的角色閘門：只有老闆、經理、主管可能是確認人；其他人（含一般員工）不得觸發任何寫入。
const isReviewerRole = (actor) =>
  Boolean(actor) && (actor.role === 'BOSS' || actor.role === 'MANAGER' || actor.role === 'SUPERVISOR');

// 誰能確認這筆：申請人存在、不是自己，且通過 checkManagePermission（權限規則只寫在那裡）。
// 獨立判斷，不看「審核假期」之類的權限。
function canReview(actor, owner) {
  if (!actor || !owner) return false;
  if (owner.id === actor.id) return false;
  return attendanceStore.checkManagePermission(actor, owner).ok === true;
}

// 把還在等的申請（PENDING／REJECTED）改成 SUPERSEDED（主管已直接處理）並寫稽核。交易內呼叫。
// 處理人、時間、結果存在申請表，因為 audit() 失敗時會被吞掉。成功回 true。
function supersede(raw, row, { actor, nowMs, resultRecordId }) {
  const nowIso = new Date(nowOf(nowMs)).toISOString();
  const info = raw
    .prepare(
      `UPDATE ${REQ_TABLE}
       SET status = 'SUPERSEDED', version = version + 1, updated_at = ?, decided_by = ?, decided_at = ?,
           result_record_id = ?, seen_at = NULL
       WHERE id = ? AND status IN ('PENDING', 'REJECTED')`
    )
    .run(nowIso, (actor && actor.id) || null, nowIso, resultRecordId || null, row.id);
  if (info.changes === 0) return false;
  audit(raw, actor, 'ATTENDANCE_FIX_SUPERSEDE', {
    requestId: row.id,
    kind: row.kind,
    userId: row.user_id,
    recordId: row.record_id,
    date: row.date,
    resultRecordId: resultRecordId || null,
    before: row,
    after: raw.prepare(`SELECT * FROM ${REQ_TABLE} WHERE id = ?`).get(row.id),
  });
  return true;
}

// 唯一的結案入口：打卡紀錄寫入、修改、刪除之後，在「同一個交易內」呼叫。回被結案的申請 id。
//  1. 該紀錄已不存在，或已不是待補登 -> 對應的 CLOCK_OUT 申請（PENDING、REJECTED）結案。
//  2. 該紀錄已有完整上下班 -> 同一員工「時段被這筆完整涵蓋」的 FULL_DAY 申請（PENDING、REJECTED）結案；
//     部分重疊不動（沒被涵蓋的那段沒有寫進任何紀錄，確認時會因重疊被擋，由員工改時間）。
// 呼叫端要先 ensureTables（在交易外）；這條連線沒建好表就直接回 []，既有流程照常。
function afterRecordWrite(raw, { recordId, userId, actor, nowMs } = {}) {
  if (!readyConnections.has(raw)) return [];
  const now = nowOf(nowMs);
  const closed = [];
  const rec = recordId ? raw.prepare('SELECT * FROM attendance_records WHERE id = ?').get(recordId) : null;
  const pending = rec ? calc.isPendingFix(rec, now) : false;

  if (recordId && (!rec || !pending)) {
    const rows = raw
      .prepare(`SELECT * FROM ${REQ_TABLE} WHERE kind = 'CLOCK_OUT' AND record_id = ? AND status IN ('PENDING', 'REJECTED')`)
      .all(recordId);
    for (const row of rows) {
      if (supersede(raw, row, { actor, nowMs: now, resultRecordId: rec ? rec.id : null })) closed.push(row.id);
    }
  }

  if (rec && !pending && rec.clock_out !== null && rec.clock_out !== undefined) {
    const day = calc.recordDay(rec);
    const recIn = calc.parseStored(rec.clock_in, day);
    const recOut = calc.parseStored(rec.clock_out, day);
    if (recIn !== null && recOut !== null && floorMin(recOut) > floorMin(recIn)) {
      const c = floorMin(recIn);
      const d = floorMin(recOut);
      const rows = raw
        .prepare(`SELECT * FROM ${REQ_TABLE} WHERE kind = 'FULL_DAY' AND user_id = ? AND status IN ('PENDING', 'REJECTED')`)
        .all(rec.user_id || userId);
      for (const row of rows) {
        const pIn = calc.parseStored(row.clock_in, row.date);
        const pOut = calc.parseStored(row.clock_out, row.date);
        if (pIn === null || pOut === null) continue;
        // 取到分鐘後：紀錄上班 <= 申請上班，且紀錄下班 >= 申請下班（剛好相等算涵蓋）
        if (!(c <= floorMin(pIn) && d >= floorMin(pOut))) continue;
        if (supersede(raw, row, { actor, nowMs: now, resultRecordId: rec.id })) closed.push(row.id);
      }
    }
  }
  return closed;
}

// 把一張 PENDING 申請套用到打卡紀錄（一般確認與老闆自行處理共用這一段）。交易內呼叫，檢查已在呼叫端做完。
// 先把申請改成 APPROVED 再寫入，afterRecordWrite 才不會把自己結案；寫入失敗丟哨兵讓整個交易回復。
function applyRequest(db, raw, row, { actor, rec, inMs, outMs, now, self }) {
  const nowIso = new Date(now).toISOString();
  const info = raw
    .prepare(
      `UPDATE ${REQ_TABLE}
       SET status = 'APPROVED', version = version + 1, updated_at = ?, decided_by = ?, decided_at = ?,
           decision_note = NULL, self_handled = ?, seen_at = NULL
       WHERE id = ? AND version = ? AND status = 'PENDING'`
    )
    .run(nowIso, actor.id, nowIso, self ? 1 : 0, row.id, row.version);
  if (info.changes === 0) throw abortTx(fail(409, MSG_STALE));

  const written =
    row.kind === 'CLOCK_OUT'
      ? attendanceStore.writeClockOut(raw, { rec, outMs, reason: row.reason, actor, nowMs: now })
      : attendanceStore.insertShift(raw, {
          userId: row.user_id,
          date: row.date,
          inMs,
          outMs,
          reason: row.reason,
          actor,
          nowMs: now,
        });
  if (!written.ok) throw abortTx(written);

  raw.prepare(`UPDATE ${REQ_TABLE} SET result_record_id = ? WHERE id = ?`).run(written.row.id, row.id);
  audit(raw, actor, self ? 'ATTENDANCE_FIX_SELF' : 'ATTENDANCE_FIX_APPROVE', {
    requestId: row.id,
    kind: row.kind,
    userId: row.user_id,
    recordId: row.record_id,
    date: row.date,
    resultRecordId: written.row.id,
    before: row,
    after: raw.prepare(`SELECT * FROM ${REQ_TABLE} WHERE id = ?`).get(row.id),
    recordBefore: written.before || null,
  });
  return {
    ok: true,
    request: formatRequest(getRequestRow(raw, row.id)),
    record: attendanceStore.formatRecord(written.row),
    closedFixIds: written.closedFixIds || [],
  };
}

// 確認、退回共用的前段：找申請、找申請人（帳號已刪就結案並回 404）、權限、狀態與版本號。
// 通過回 { row, owner }，否則回 { error }（呼叫端直接 return）。
function loadForDecision(raw, { actor, id, version, now }) {
  const row = raw.prepare(`SELECT * FROM ${REQ_TABLE} WHERE id = ?`).get(id);
  if (!row) return { error: fail(404, '找不到這筆申請') };
  const owner = raw.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
  if (!owner) {
    supersede(raw, row, { actor, nowMs: now });
    return { error: fail(404, '申請人帳號已不存在') };
  }
  if (!canReview(actor, owner)) return { error: fail(403, MSG_NO_PERM) };
  if (row.status !== 'PENDING' || Number(version) !== row.version) return { error: fail(409, MSG_STALE) };
  return { row, owner };
}

// 確認：全部在一個同步交易內。
// 權限 -> 版本 -> 原紀錄仍待補登且上班時間沒變 -> 重跑時間與重疊檢查 -> 申請改 APPROVED -> 寫入打卡紀錄。
// 成功回 { ok:true, request, record, closedFixIds }。
function approve(db, { actor, id, version, nowMs } = {}) {
  if (!isReviewerRole(actor)) return fail(403, MSG_NO_PERM);
  if (!ensureTables(db)) return unavailable();
  const now = nowOf(nowMs);
  const raw = getRawDb(db);

  return runTx(db, 'approve', () => {
    const loaded = loadForDecision(raw, { actor, id, version, now });
    if (loaded.error) return loaded.error;
    const { row } = loaded;

    let rec = null;
    let inMs;
    if (row.kind === 'CLOCK_OUT') {
      rec = raw.prepare('SELECT * FROM attendance_records WHERE id = ? AND user_id = ?').get(row.record_id, row.user_id);
      if (!rec || !calc.isPendingFix(rec, now)) {
        // 原紀錄已被處理（含舊版後端直接改紀錄、沒結案的單）：結案，讓員工看到結果
        supersede(raw, row, { actor, nowMs: now, resultRecordId: rec ? rec.id : null });
        return fail(409, '這筆已由主管直接處理');
      }
      inMs = calc.parseStored(rec.clock_in, calc.recordDay(rec));
      const origMs = calc.parseStored(row.orig_clock_in, row.date);
      if (inMs === null || origMs === null || inMs !== origMs) {
        return fail(409, '上班時間已被修改，請退回讓員工重送', { code: 'CLOCK_IN_CHANGED' });
      }
    } else {
      inMs = calc.parseStored(row.clock_in, row.date);
    }
    const outMs = calc.parseStored(row.clock_out, row.date);

    const msg = checkRequestTimes(raw, {
      userId: row.user_id,
      inMs,
      outMs,
      nowMs: now,
      excludeRecordId: rec ? rec.id : null,
      excludeRequestId: row.id,
    });
    if (msg) return fail(400, msg);

    return applyRequest(db, raw, row, { actor, rec, inMs, outMs, now, self: false });
  });
}

// 退回：理由去空白後 1–200 字必填；不碰打卡紀錄。成功回 { ok:true, request }。
function reject(db, { actor, id, version, reason, nowMs } = {}) {
  if (!isReviewerRole(actor)) return fail(403, MSG_NO_PERM);
  if (!ensureTables(db)) return unavailable();
  const now = nowOf(nowMs);
  const raw = getRawDb(db);
  const text = typeof reason === 'string' ? reason.trim() : '';
  if (!text) return fail(400, '請填寫退回理由');
  if (text.length > 200) return fail(400, '退回理由最多 200 字');

  return runTx(db, 'reject', () => {
    const loaded = loadForDecision(raw, { actor, id, version, now });
    if (loaded.error) return loaded.error;
    const { row } = loaded;

    const nowIso = new Date(now).toISOString();
    const info = raw
      .prepare(
        `UPDATE ${REQ_TABLE}
         SET status = 'REJECTED', version = version + 1, updated_at = ?, decided_by = ?, decided_at = ?,
             decision_note = ?, self_handled = 0, seen_at = NULL
         WHERE id = ? AND version = ? AND status = 'PENDING'`
      )
      .run(nowIso, actor.id, nowIso, text, row.id, row.version);
    if (info.changes === 0) return fail(409, MSG_STALE);

    audit(raw, actor, 'ATTENDANCE_FIX_REJECT', {
      requestId: row.id,
      kind: row.kind,
      userId: row.user_id,
      recordId: row.record_id,
      date: row.date,
      reason: text,
      before: row,
      after: raw.prepare(`SELECT * FROM ${REQ_TABLE} WHERE id = ?`).get(row.id),
    });
    return { ok: true, request: formatRequest(getRequestRow(raw, row.id)) };
  });
}

// ---------------------------------------------------------------------------
// markSeen／countPrompt
// ---------------------------------------------------------------------------
// 員工看過處理結果。只動 seen_at，不改版本與更新時間。
// 只有 APPROVED、SUPERSEDED（已有結果）才能標已看過；待確認時先標，之後主管確認了員工會看不到結果通知。
function markSeen(db, { actor, id, nowMs } = {}) {
  if (!ensureTables(db)) return unavailable();
  const now = nowOf(nowMs);
  const raw = getRawDb(db);
  return runTx(db, 'markSeen', () => {
    const row = raw.prepare(`SELECT id, status FROM ${REQ_TABLE} WHERE id = ? AND user_id = ?`).get(id, actor.id);
    if (!row) return fail(404, '找不到這筆申請');
    if (row.status !== 'APPROVED' && row.status !== 'SUPERSEDED') return fail(409, MSG_STALE);
    raw
      .prepare(`UPDATE ${REQ_TABLE} SET seen_at = ? WHERE id = ? AND seen_at IS NULL`)
      .run(new Date(now).toISOString(), row.id);
    return { ok: true, request: formatRequest(getRequestRow(raw, row.id)) };
  });
}

// 提醒跳出一次就加 1（還沒有申請時也要計數，所以另存一張表）
function countPrompt(db, { actor, recordId, nowMs } = {}) {
  if (!ensureTables(db)) return unavailable();
  void nowMs;
  const raw = getRawDb(db);
  return runTx(db, 'countPrompt', () => {
    const rec = raw.prepare('SELECT id FROM attendance_records WHERE id = ? AND user_id = ?').get(recordId, actor.id);
    if (!rec) return fail(404, '找不到這筆打卡紀錄');
    raw
      .prepare(
        `INSERT INTO ${PROMPT_TABLE} (record_id, user_id, count) VALUES (?, ?, 1)
         ON CONFLICT(record_id) DO UPDATE SET count = count + 1`
      )
      .run(rec.id, actor.id);
    return { ok: true, count: promptCountOf(raw, rec.id) };
  });
}

// ---------------------------------------------------------------------------
// listMine（唯讀）
// ---------------------------------------------------------------------------
function listMine(db, { actor, nowMs } = {}) {
  const empty = { missing: [], requests: [] };
  if (!ensureTables(db)) return empty;
  const now = nowOf(nowMs);
  const raw = getRawDb(db);

  const user = raw.prepare('SELECT exclude_from_attendance FROM users WHERE id = ?').get(actor.id);
  const excluded = user && Number(user.exclude_from_attendance) === 1;

  const missing = [];
  if (!excluded) {
    const from = calc.addDaysStr(calc.bizToday(now), -BANNER_WINDOW_DAYS);
    const rows = raw.prepare('SELECT * FROM attendance_records WHERE user_id = ? AND date >= ?').all(actor.id, from);
    const pending = rows.filter((r) => calc.isPendingFix(r, now));
    pending.sort((x, y) => {
      const dx = calc.recordDay(x) || '';
      const dy = calc.recordDay(y) || '';
      if (dx !== dy) return dx < dy ? 1 : -1;
      return (calc.parseStored(y.clock_in, dy) || 0) - (calc.parseStored(x.clock_in, dx) || 0);
    });
    for (const rec of pending) missing.push(buildMissingItem(raw, rec));
  }

  const requests = raw
    .prepare(
      `${REQUEST_SELECT}
       WHERE r.user_id = ?
         AND (r.status IN ('PENDING', 'REJECTED')
              OR (r.status IN ('APPROVED', 'SUPERSEDED') AND r.seen_at IS NULL AND r.self_handled = 0))
       ORDER BY r.updated_at DESC, r.id`
    )
    .all(actor.id)
    .map(formatRequest);

  return { missing, requests };
}

// ---------------------------------------------------------------------------
// 主管端清單與今日總覽數字（Task 4，全部唯讀）
// ---------------------------------------------------------------------------
const DAY_MS = 24 * 60 * 60 * 1000;
const OVERDUE_MS = 3 * DAY_MS; // 等超過 3 天（嚴格大於）算逾期
const LONG_MINUTES = 840; // 超過 14 小時標黃
const DONE_WINDOW_DAYS = 60;
const DONE_LIMIT = 100;
const RECENT_DAYS = 30;

const placeholders = (n) => new Array(n).fill('?').join(',');

// 目前申請的狀態（給路由判斷「這次呼叫有沒有把申請結案」）；查不到回 null
function statusOf(db, id) {
  if (!ensureTables(db)) return null;
  const row = getRawDb(db).prepare(`SELECT status FROM ${REQ_TABLE} WHERE id = ?`).get(id);
  return row ? row.status : null;
}

// 先用 SQL 縮小到「可能能確認」的申請（只是縮小範圍，最後仍逐筆用 canReview 判斷）。
// 申請人帳號已刪除的不列出（REQUEST_SELECT 是 LEFT JOIN，所以明確加 u.id IS NOT NULL）；停用的照列。
function reviewCandidates(raw, actor, { statuses, sinceIso }) {
  const where = [`r.status IN (${placeholders(statuses.length)})`, 'u.id IS NOT NULL'];
  const params = [...statuses];
  if (sinceIso) {
    where.push('COALESCE(r.decided_at, r.updated_at) >= ?');
    params.push(sinceIso);
  }
  if (actor.role === 'MANAGER') {
    where.push("u.role NOT IN ('MANAGER', 'BOSS')", 'r.user_id != ?');
    params.push(actor.id);
  } else if (actor.role === 'SUPERVISOR') {
    where.push("u.role = 'EMPLOYEE'");
    if (actor.department) {
      where.push('u.department = ?');
      params.push(actor.department);
    }
  } else if (actor.role === 'BOSS') {
    where.push('r.user_id != ?');
    params.push(actor.id);
  }
  const rows = raw
    .prepare(`${REQUEST_SELECT} WHERE ${where.join(' AND ')} ORDER BY COALESCE(r.decided_at, r.updated_at), r.id`)
    .all(...params);
  return rows.filter((row) =>
    canReview(actor, { id: row.user_id, role: row.user_role, department: row.user_department })
  );
}

// 今日總覽用：目前登入者可確認的待確認筆數與逾期筆數。
function countForReview(db, { actor, nowMs } = {}) {
  const none = { pending: 0, overdue: 0 };
  if (!isReviewerRole(actor) || !ensureTables(db)) return none;
  const now = nowOf(nowMs);
  const rows = reviewCandidates(getRawDb(db), actor, { statuses: ['PENDING'] });
  let overdue = 0;
  for (const row of rows) {
    const updated = calc.parseStored(row.updated_at, row.date);
    if (updated !== null && now - updated > OVERDUE_MS) overdue += 1;
  }
  return { pending: rows.length, overdue };
}

// 「待我審核」清單。status：'pending'（等確認，舊的在前）｜'done'（近 60 天已處理，最多 100 筆，新的在前）。
// 回 { ok:true, requests }；每筆是 formatRequest 加 waitingDays、overdue、recentCount、dayInfo、flags、sameDayShifts。
function listForReview(db, { actor, status, nowMs } = {}) {
  if (!isReviewerRole(actor)) return fail(403, MSG_NO_PERM);
  if (!ensureTables(db)) return { ok: true, requests: [] };
  const now = nowOf(nowMs);
  const raw = getRawDb(db);
  const isDone = status === 'done';

  let rows = reviewCandidates(
    raw,
    actor,
    isDone
      ? { statuses: ['APPROVED', 'REJECTED', 'SUPERSEDED'], sinceIso: new Date(now - DONE_WINDOW_DAYS * DAY_MS).toISOString() }
      : { statuses: ['PENDING'] }
  );
  if (isDone) rows = rows.reverse().slice(0, DONE_LIMIT);
  if (!rows.length) return { ok: true, requests: [] };

  const userIds = [...new Set(rows.map((r) => r.user_id))];
  const dates = [...new Set(rows.map((r) => r.date))];
  const minDate = dates.reduce((a, b) => (a < b ? a : b));
  const maxDate = dates.reduce((a, b) => (a > b ? a : b));
  const inUsers = placeholders(userIds.length);

  // 近 30 天已生效的補登（含主管直接補登；退回與撤回的申請沒有寫進紀錄，自然不算）
  const recentFrom = calc.addDaysStr(calc.bizToday(now), -RECENT_DAYS);
  const recentRows = raw
    .prepare(
      `SELECT user_id, COUNT(*) AS n FROM attendance_records
       WHERE is_manual = 1 AND clock_out IS NOT NULL AND COALESCE(clockout_missing, 0) = 0
         AND date >= ? AND user_id IN (${inUsers}) GROUP BY user_id`
    )
    .all(recentFrom, ...userIds);
  const recentOf = new Map(recentRows.map((r) => [r.user_id, r.n]));

  const leaves = raw
    .prepare(
      `SELECT * FROM leave_requests WHERE status = 'APPROVED' AND user_id IN (${inUsers})
       AND start_date <= ? AND end_date >= ?`
    )
    .all(...userIds, maxDate, minDate);
  const monthKeys = [...new Set(dates.map((d) => d.slice(0, 7)))];
  const schedules = [];
  for (const key of monthKeys) {
    schedules.push(
      ...raw
        .prepare(
          `SELECT * FROM schedules WHERE status = 'APPROVED' AND year = ? AND month = ? AND user_id IN (${inUsers})`
        )
        .all(Number(key.slice(0, 4)), Number(key.slice(5, 7)), ...userIds)
    );
  }
  const sameDay = raw
    .prepare(
      `SELECT id, user_id, date, clock_in FROM attendance_records
       WHERE user_id IN (${inUsers}) AND date >= ? AND date <= ?`
    )
    .all(...userIds, minDate, maxDate);

  const dayInfoOf = (userId, date) => {
    let half = false;
    for (const l of leaves) {
      if (l.user_id !== userId || l.start_date > date || l.end_date < date) continue;
      const isHalf =
        (l.start_date === date && !calc.isFullPeriod(l.start_period)) ||
        (l.end_date === date && !calc.isFullPeriod(l.end_period));
      if (!isHalf) return 'LEAVE_FULL';
      half = true;
    }
    const dayOfMonth = Number(date.slice(8, 10));
    for (const s of schedules) {
      if (s.user_id !== userId || Number(s.year) !== Number(date.slice(0, 4)) || Number(s.month) !== Number(date.slice(5, 7))) continue;
      if (calc.parseSelectedDays(s.selected_days).includes(dayOfMonth)) return 'OFF_DUTY';
    }
    return half ? 'LEAVE_HALF' : null;
  };

  const requests = rows.map((row) => {
    const req = formatRequest(row);
    const pendingRow = row.status === 'PENDING';
    const updated = calc.parseStored(row.updated_at, row.date);
    const waited = pendingRow && updated !== null ? Math.max(0, now - updated) : 0;
    const dayInfo = dayInfoOf(row.user_id, row.date);
    const flags = [];
    if (req.minutes > LONG_MINUTES) flags.push('LONG');
    if (dayInfo === 'LEAVE_FULL' || dayInfo === 'OFF_DUTY') flags.push('DAY_CONFLICT');
    const skip = new Set([row.record_id, row.result_record_id].filter(Boolean));
    const sameDayShifts = sameDay
      .filter((r) => r.user_id === row.user_id && r.date === row.date && !skip.has(r.id))
      .map((r) => calc.parseStored(r.clock_in, r.date))
      .filter((ms) => ms !== null)
      .sort((a, b) => a - b)
      .map((ms) => new Date(ms).toISOString());
    return {
      ...req,
      waitingDays: Math.floor(waited / DAY_MS),
      overdue: pendingRow && waited > OVERDUE_MS,
      recentCount: recentOf.get(row.user_id) || 0,
      dayInfo,
      flags,
      sameDayShifts,
    };
  });
  return { ok: true, requests };
}

// 今日總覽：這些待補登紀錄裡，哪些已有「等確認」的申請。回 Set<recordId>
function pendingRecordIds(db, recordIds) {
  if (!recordIds.length || !ensureTables(db)) return new Set();
  const rows = getRawDb(db)
    .prepare(
      `SELECT record_id FROM ${REQ_TABLE} WHERE kind = 'CLOCK_OUT' AND status = 'PENDING'
       AND record_id IN (${placeholders(recordIds.length)})`
    )
    .all(...recordIds);
  return new Set(rows.map((r) => r.record_id));
}

// 本月（台灣日期，依 manual_at）老闆自己補自己的筆數：申請與直接補登都算。
function bossSelfCount(db, { nowMs } = {}) {
  const raw = getRawDb(db);
  const first = calc.bizToday(nowOf(nowMs)).slice(0, 7) + '-01';
  const next = calc.addDaysStr(first, 32).slice(0, 7) + '-01';
  const fromIso = new Date(calc.parseStored(first + 'T00:00:00', first)).toISOString();
  const toIso = new Date(calc.parseStored(next + 'T00:00:00', next)).toISOString();
  const row = raw
    .prepare(
      `SELECT COUNT(*) AS n FROM attendance_records a JOIN users u ON u.id = a.user_id
       WHERE a.is_manual = 1 AND a.manual_by = a.user_id AND u.role = 'BOSS'
         AND a.manual_at >= ? AND a.manual_at < ?`
    )
    .get(fromIso, toIso);
  return row ? row.n : 0;
}

module.exports = {
  statusOf,
  countForReview,
  listForReview,
  pendingRecordIds,
  bossSelfCount,
  ensureTables,
  submit,
  edit,
  withdraw,
  markSeen,
  countPrompt,
  listMine,
  findOverlap,
  checkRequestTimes,
  canReview,
  approve,
  reject,
  afterRecordWrite,
  formatRequest,
  getRequestRow,
  REQUEST_SELECT,
};
