// backend/migrations/20261208000000_create_attendance_shift_rules.js
// 建立 attendance_shift_rules（各部門上班時間與寬限，遲到判定用）。Idempotent。
// 建表語句只有一份，放在零依賴的 dist/utils/attendance-schema.js（不得引用 attendance-store）。

const { SHIFT_RULES_TABLE, CREATE_SHIFT_RULES_SQL } = require('../dist/utils/attendance-schema');

exports.up = async function (knex) {
  const exists = await knex.schema.hasTable(SHIFT_RULES_TABLE);
  if (!exists) {
    await knex.raw(CREATE_SHIFT_RULES_SQL);
    console.log('[Migration] Created attendance_shift_rules table');
  } else {
    console.log('[Migration] attendance_shift_rules already exists, skipping');
  }
};

exports.down = async function (knex) {
  // 新表、沒有舊資料，可以直接移除
  await knex.schema.dropTableIfExists(SHIFT_RULES_TABLE);
};
