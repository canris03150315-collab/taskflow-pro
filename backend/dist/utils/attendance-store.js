"use strict";
// 出勤的資料庫寫入（計畫 4.0）：全部是「同步函式」。
//
// 為什麼同步：database-v2.js 的 runAsync 不回傳也不等待，dbCall('run') 拿不到 changes；
// 寫入出錯會變成沒人接的 rejection，而 index.js 對 unhandledRejection 會 process.exit(1)
// （整台打不了卡）。所以這裡一律取 better-sqlite3 原生連線，用 prepare(sql).run() 寫入，
// 錯誤同步拋出，由呼叫端 try/catch。禁止走 dbCall('run')、db.logAction、logSystemAction。
//
// 本檔這一步只放：getRawDb、ensureShiftRulesTable、audit、遲到規則的讀寫。
// resolveMissing / createManual 之後的 commit 才加。

const { CREATE_SHIFT_RULES_SQL, SHIFT_RULES_TABLE } = require('./attendance-schema');
const { parseHm } = require('./attendance-calc');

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
  };

// 讀全部規則（可限定某部門）。表不存在視為「沒有規則」（migration 失敗時也不影響打卡）。
function getShiftRules(db, departmentId) {
  const raw = getRawDb(db);
  try {
    const rows =
      departmentId === undefined
        ? raw.prepare(`SELECT * FROM ${SHIFT_RULES_TABLE} ORDER BY department_id`).all()
        : raw.prepare(`SELECT * FROM ${SHIFT_RULES_TABLE} WHERE department_id = ?`).all(departmentId);
    return rows.map(toRule);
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

module.exports = { getRawDb, ensureShiftRulesTable, audit, getShiftRules, setShiftRule };
