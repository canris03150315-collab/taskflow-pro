// backend/migrations/20261216000000_create_attendance_absence_replies.js
// 建立 attendance_absence_replies（員工對「整天沒打卡」的回覆）。Idempotent。
// 建表語句只有一份，放在零依賴的 dist/utils/attendance-schema.js（與 absent-day-store.ensureReplyTable 共用）。

const {
  ABSENCE_REPLIES_TABLE,
  CREATE_ABSENCE_REPLIES_SQL,
} = require('../dist/utils/attendance-schema');

exports.up = async function (knex) {
  await knex.raw(CREATE_ABSENCE_REPLIES_SQL);
  console.log('[Migration] Ensured attendance_absence_replies');
};

exports.down = async function (knex) {
  // 新表；若已有回覆資料，回滾會一併刪除
  await knex.schema.dropTableIfExists(ABSENCE_REPLIES_TABLE);
};
