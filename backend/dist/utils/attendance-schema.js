"use strict";
// 出勤相關的建表語句常數（零依賴）。
// 唯一一份：knex migration 與 utils/attendance-store.js 的 ensureShiftRulesTable 都引用這裡。
// 原因：正式機啟動時 migration 失敗只會警告不會擋啟動，測試環境也不跑 knex，
// 所以路由內另有一道保險；兩處必須是同一段語句才不會分叉。

const SHIFT_RULES_TABLE = 'attendance_shift_rules';

// 每個部門各自一列：上班時間（HH:mm，營業時區 UTC+8）與寬限分鐘。沒有列＝該部門不判遲到。
const CREATE_SHIFT_RULES_SQL = `CREATE TABLE IF NOT EXISTS attendance_shift_rules (
  department_id TEXT PRIMARY KEY,
  start_time TEXT NOT NULL,
  grace_minutes INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  updated_at TEXT
)`;

module.exports = { SHIFT_RULES_TABLE, CREATE_SHIFT_RULES_SQL };
