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

// ---------------------------------------------------------------------------
// 補登申請（員工送出、主管確認後才寫進打卡紀錄）
// 全部是 IF NOT EXISTS，可重複執行；migration 與 punch-fix-store.ensureTables 共用這一份。
// 時間欄位（orig_clock_in、clock_in、clock_out）皆存 UTC ISO。
// ---------------------------------------------------------------------------
const FIX_REQUESTS_TABLE = 'attendance_fix_requests';
const FIX_PROMPTS_TABLE = 'attendance_fix_prompts';

const CREATE_FIX_REQUESTS_SQL = `CREATE TABLE IF NOT EXISTS attendance_fix_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('CLOCK_OUT', 'FULL_DAY')),
  record_id TEXT,
  date TEXT NOT NULL,
  orig_clock_in TEXT,
  clock_in TEXT NOT NULL,
  clock_out TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'SUPERSEDED')),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  decision_note TEXT,
  result_record_id TEXT,
  self_handled INTEGER NOT NULL DEFAULT 0,
  seen_at TEXT
)`;

const CREATE_FIX_PROMPTS_SQL = `CREATE TABLE IF NOT EXISTS attendance_fix_prompts (
  record_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0
)`;

// 部分唯一索引：同一筆待補登紀錄只能有一張等確認的單；整天補登以（員工、上班時間）限制
const CREATE_FIX_INDEX_SQLS = [
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_fix_pending_clock_out
   ON attendance_fix_requests (record_id) WHERE status = 'PENDING' AND kind = 'CLOCK_OUT'`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_fix_pending_full_day
   ON attendance_fix_requests (user_id, clock_in) WHERE status = 'PENDING' AND kind = 'FULL_DAY'`,
  `CREATE INDEX IF NOT EXISTS idx_fix_user_status ON attendance_fix_requests (user_id, status)`,
];

// 依序執行的全部建表語句（每一句都可獨立重複執行）
const FIX_REQUESTS_STATEMENTS = [CREATE_FIX_REQUESTS_SQL, ...CREATE_FIX_INDEX_SQLS, CREATE_FIX_PROMPTS_SQL];

// ---------------------------------------------------------------------------
// 整天沒打卡的回覆（補登第二期）：員工對某一天回覆「不是漏打」。一人一天一筆。
// migration 與 absent-day-store.ensureReplyTable 共用這一句。
// ---------------------------------------------------------------------------
const ABSENCE_REPLIES_TABLE = 'attendance_absence_replies';

const CREATE_ABSENCE_REPLIES_SQL = `CREATE TABLE IF NOT EXISTS attendance_absence_replies (
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  reply TEXT NOT NULL CHECK (reply IN ('LEAVE', 'OFF', 'OTHER')),
  note TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, date)
)`;

module.exports = {
  ABSENCE_REPLIES_TABLE,
  CREATE_ABSENCE_REPLIES_SQL,
  SHIFT_RULES_TABLE,
  CREATE_SHIFT_RULES_SQL,
  FIX_REQUESTS_TABLE,
  FIX_PROMPTS_TABLE,
  CREATE_FIX_REQUESTS_SQL,
  CREATE_FIX_PROMPTS_SQL,
  CREATE_FIX_INDEX_SQLS,
  FIX_REQUESTS_STATEMENTS,
};
