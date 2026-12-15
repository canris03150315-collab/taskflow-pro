// backend/migrations/20261215000000_create_attendance_fix_requests.js
// 建立 attendance_fix_requests（補登申請）與 attendance_fix_prompts（提醒次數）。Idempotent。
// 建表語句只有一份，放在零依賴的 dist/utils/attendance-schema.js（與 punch-fix-store.ensureTables 共用）。

const {
  FIX_REQUESTS_TABLE,
  FIX_PROMPTS_TABLE,
  FIX_REQUESTS_STATEMENTS,
} = require('../dist/utils/attendance-schema');

exports.up = async function (knex) {
  // 每一句都是 IF NOT EXISTS，已存在就什麼都不做；逐句執行（knex.raw 不保證一次吃多句）
  for (const sql of FIX_REQUESTS_STATEMENTS) {
    await knex.raw(sql);
  }
  console.log('[Migration] Ensured attendance_fix_requests / attendance_fix_prompts');
};

exports.down = async function (knex) {
  // 新表；若已有申請資料，回滾會一併刪除
  await knex.schema.dropTableIfExists(FIX_PROMPTS_TABLE);
  await knex.schema.dropTableIfExists(FIX_REQUESTS_TABLE);
};
