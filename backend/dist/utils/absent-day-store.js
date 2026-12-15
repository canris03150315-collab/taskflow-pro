"use strict";
// 整天沒打卡（補登第二期）：資料載入、狀態與員工回覆（全部同步函式，沒有 HTTP 路由）。
//
// 判定哪些人哪幾天「整天沒打卡」是 attendance-calc.findAbsentDays 的事（純函式）；本檔負責
// 把資料庫的列載進來、套上申請與回覆的狀態、寫入員工的回覆。
// 寫入規則與 punch-fix-store 相同：一律 getRawDb(db).prepare(sql).run() 同步寫入；檢查與寫入包在
// 同一個 raw.transaction 內（交易函式不得有 await）；建表只能在交易外（ensureReplyTable）。
// 時間一律用 attendance-calc（UTC+8）。
// 與 punch-fix-store 不同：查詢或建表失敗時直接丟例外，由呼叫端（路由）自己的 try/catch 處理，
// 這樣第二期壞掉時不會拖累第一期的功能。

const calc = require('./attendance-calc');
const attendanceStore = require('./attendance-store');
const schema = require('./attendance-schema');

const { getRawDb, audit } = attendanceStore;

const WINDOW_DAYS = 14; // 橫幅回看的天數
const NOTE_MAX = 200;
const REPLIES = new Set(['LEAVE', 'OFF', 'OTHER']);

const MSG_STALE = '這一天已經不需要回覆，請重新整理';

const fail = (status, error) => ({ ok: false, status, error });

// ---------------------------------------------------------------------------
// 建表（只有一句 CREATE TABLE IF NOT EXISTS）
// ---------------------------------------------------------------------------
// 已建好表的連線（WeakSet，連線被回收就跟著消失）。失敗不記，下次再試。
const readyConnections = new WeakSet();

// 在交易外建表。失敗直接丟例外（與 punch-fix-store.ensureTables 不同）。
function ensureReplyTable(db) {
  const raw = getRawDb(db);
  if (readyConnections.has(raw)) return;
  raw.exec(schema.CREATE_ABSENCE_REPLIES_SQL);
  readyConnections.add(raw);
}

// ---------------------------------------------------------------------------
// 開關 ABSENT_REMINDER（每次呼叫時讀）
//   off        -> 全部停掉
//   YYYY-MM-DD -> 只問這天（含）之後
//   其他       -> 正常回看 14 天
// ---------------------------------------------------------------------------
// 開關值先去頭尾空白；off 不分大小寫。空值＝正常；不認得的非空值照常提醒，但每個值每個行程只警告一次。
const warnedSwitchValues = new Set();
function readSwitch() {
  const raw = process.env.ABSENT_REMINDER;
  const v = typeof raw === 'string' ? raw.trim() : '';
  if (v === '') return { off: false, from: null };
  if (v.toLowerCase() === 'off') return { off: true, from: null };
  if (calc.isValidDateStr(v)) return { off: false, from: v };
  if (!warnedSwitchValues.has(v)) {
    warnedSwitchValues.add(v);
    console.warn(
      `[absent-day] ABSENT_REMINDER 只認 off 或 YYYY-MM-DD，收到「${v}」，視為未設定（照常提醒）`
    );
  }
  return { off: false, from: null };
}

// ---------------------------------------------------------------------------
// 載入資料（只讀，不建表）。listAbsentDays 與預覽腳本共用，兩邊讀到的資料才會一致。
// 每種資料只查一次，查詢次數不隨人數增加。
// ---------------------------------------------------------------------------
function loadAbsentInputs(raw, nowMs) {
  const today = calc.bizToday(nowMs);
  const firstDay = calc.addDaysStr(today, -WINDOW_DAYS); // 視窗第一天
  const lastDay = calc.addDaysStr(today, -1); // 視窗最後一天
  const from = calc.addDaysStr(firstDay, -1); // 紀錄與申請：視窗前後各多 1 天
  const to = today;

  const users = raw.prepare('SELECT * FROM users').all();
  const records = raw.prepare('SELECT * FROM attendance_records WHERE date >= ? AND date <= ?').all(from, to);
  const leaves = raw
    .prepare(
      "SELECT * FROM leave_requests WHERE status IN ('APPROVED', 'PENDING', 'CONFLICT') AND start_date <= ? AND end_date >= ?"
    )
    .all(lastDay, firstDay);

  // 排休：視窗跨到的年月
  const months = [];
  for (let day = firstDay; day <= lastDay; day = calc.addDaysStr(day, 1)) {
    const ym = [Number(day.slice(0, 4)), Number(day.slice(5, 7))];
    if (!months.some((m) => m[0] === ym[0] && m[1] === ym[1])) months.push(ym);
  }
  const monthSql = months.map(() => '(year = ? AND month = ?)').join(' OR ');
  const schedules = raw
    .prepare(`SELECT * FROM schedules WHERE status = 'APPROVED' AND (${monthSql})`)
    .all(...months.flat());

  const rules = {};
  for (const r of attendanceStore.getShiftRules(raw)) {
    rules[r.departmentId] = { startTime: r.startTime, graceMinutes: r.graceMinutes };
  }
  return { users, records, leaves, schedules, rules };
}

// ---------------------------------------------------------------------------
// 計算狀態（內部；不建表，所以可以放進交易）
// ---------------------------------------------------------------------------
// 狀態由高到低：REQUESTED（有等確認的整天申請）> REJECTED > NOT_MISSED（員工回覆過）> WAITING
function computeAbsent(raw, { userIds, nowMs } = {}) {
  const sw = readSwitch();
  if (sw.off) return [];
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();

  const inputs = loadAbsentInputs(raw, now);
  let found = calc.findAbsentDays({ ...inputs, nowMs: now, windowDays: WINDOW_DAYS });
  if (sw.from) found = found.filter((x) => x.date >= sw.from);
  if (Array.isArray(userIds)) {
    const wanted = new Set(userIds);
    found = found.filter((x) => wanted.has(x.userId));
  }

  // 申請與回覆：各查一次
  const today = calc.bizToday(now);
  const from = calc.addDaysStr(today, -WINDOW_DAYS - 1);
  const requests = raw
    .prepare(
      `SELECT user_id, date, clock_in, status FROM ${schema.FIX_REQUESTS_TABLE}
       WHERE kind = 'FULL_DAY' AND status IN ('PENDING', 'REJECTED') AND date >= ? AND date <= ?`
    )
    .all(from, today);
  const replies = raw
    .prepare(
      `SELECT user_id, date, reply, note FROM ${schema.ABSENCE_REPLIES_TABLE} WHERE date >= ? AND date <= ?`
    )
    .all(from, today);

  const requestsByUser = new Map();
  for (const r of requests) {
    if (!requestsByUser.has(r.user_id)) requestsByUser.set(r.user_id, []);
    requestsByUser.get(r.user_id).push(r);
  }
  const replyByKey = new Map(replies.map((r) => [`${r.user_id}|${r.date}`, r]));
  const deptOf = new Map(inputs.users.map((u) => [u.id, u.department]));

  return found.map(({ userId, date }) => {
    const rule = inputs.rules[deptOf.get(userId)];
    const startTime = rule ? rule.startTime : null;
    const mineOnDay = (requestsByUser.get(userId) || []).filter((r) =>
      calc.belongsToDay({ date: r.date, clockInMs: calc.parseStored(r.clock_in, r.date) }, date, startTime)
    );
    const reply = replyByKey.get(`${userId}|${date}`) || null;
    let status = 'WAITING';
    if (mineOnDay.some((r) => r.status === 'PENDING')) status = 'REQUESTED';
    else if (mineOnDay.some((r) => r.status === 'REJECTED')) status = 'REJECTED';
    else if (reply) status = 'NOT_MISSED';
    return { userId, date, status, reply: reply ? reply.reply : null, note: reply ? reply.note : null };
  });
}

// ---------------------------------------------------------------------------
// listAbsentDays（唯讀；失敗直接丟例外）
// ---------------------------------------------------------------------------
function listAbsentDays(db, { userIds, nowMs } = {}) {
  ensureReplyTable(db);
  return computeAbsent(getRawDb(db), { userIds, nowMs });
}

// ---------------------------------------------------------------------------
// replyAbsence：員工對某一天回覆「不是漏打」
// ---------------------------------------------------------------------------
function replyAbsence(db, { actor, date, reply, note, nowMs } = {}) {
  ensureReplyTable(db); // 交易外
  const now = Number.isFinite(nowMs) ? nowMs : Date.now();

  if (typeof reply !== 'string' || !REPLIES.has(reply)) return fail(400, '請選擇原因');
  let text = null;
  if (reply === 'OTHER') {
    text = typeof note === 'string' ? note.trim() : '';
    if (!text) return fail(400, '請寫下原因');
    if (text.length > NOTE_MAX) return fail(400, `原因最多 ${NOTE_MAX} 字`);
  }
  if (typeof date !== 'string' || !calc.isValidDateStr(date)) return fail(400, '日期不正確');

  const raw = getRawDb(db);
  return raw.transaction(() => {
    // 同一個交易內重算本人清單，狀態以這次為準（員工看到橫幅之後可能已被補登或送了申請）
    const item = computeAbsent(raw, { userIds: [actor.id], nowMs: now }).find((x) => x.date === date);
    if (!item) return fail(409, MSG_STALE);
    if (item.status === 'NOT_MISSED') return { ok: true, date, reply: item.reply }; // 保留第一次的回覆
    if (item.status !== 'WAITING') return fail(409, MSG_STALE);

    raw
      .prepare(`INSERT INTO ${schema.ABSENCE_REPLIES_TABLE} (user_id, date, reply, note, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(actor.id, date, reply, text, new Date(now).toISOString());
    audit(db, actor, 'ATTENDANCE_ABSENCE_REPLY', { userId: actor.id, date, reply, note: text });
    return { ok: true, date, reply };
  })();
}

module.exports = {
  WINDOW_DAYS,
  ensureReplyTable,
  loadAbsentInputs,
  listAbsentDays,
  replyAbsence,
};
