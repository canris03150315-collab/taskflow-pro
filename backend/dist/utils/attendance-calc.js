"use strict";
// 出勤計算：單一事實來源（純函式、零依賴、`now` 一律由參數傳入）。
//
// 時間規則（計畫 4.1）：
// - 營業時區固定 UTC+8。一律用「毫秒 + 8 小時後取 UTC 欄位」，
//   不使用 getDay / getDate / getHours / toLocale* / getTimezoneOffset 等受本機時區影響的 API，
//   所以容器是 UTC 還是 Asia/Taipei 結果都一樣。
// - 一筆紀錄算哪一天＝它的 date 欄位；跨午夜班算上班那天，不拆。
// - 只讀、不寫、不回填：本檔不碰資料庫。

const TW_OFFSET_MS = 8 * 3600 * 1000;
// 忘記簽退門檻：與 routes/attendance.js 的 FORGOT_CLOCKOUT_MS 同值、同運算子（嚴格大於）。
const FORGOT_CLOCKOUT_MS = 13 * 3600 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

const pad2 = (n) => String(n).padStart(2, '0');

// 'YYYY-MM-DD' 且是真的存在的日期（2026-02-31 不算）
function isValidDateStr(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

// 毫秒 -> 營業日 'YYYY-MM-DD'；非有限數字回 null
function bizDate(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  const d = new Date(ms + TW_OFFSET_MS);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function bizToday(nowMs) {
  return bizDate(nowMs);
}

// 毫秒 -> 營業日當天的第幾分鐘（0..1439）；非有限數字回 null
function bizMinutesOfDay(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  const d = new Date(ms + TW_OFFSET_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

// 'YYYY-MM-DD' 加減天數（純日期運算）
function addDaysStr(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

// 該營業日所在週的週日（週日起算，維持現行行為，但不受容器時區影響）
function weekStartSunday(dateStr) {
  if (!isValidDateStr(dateStr)) return null;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDaysStr(dateStr, -dow);
}

// 'HH:mm' -> 當天分鐘數；格式不對回 null
function parseHm(hhmm) {
  if (typeof hhmm !== 'string') return null;
  const m = HM_RE.exec(hhmm.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

// 讀取資料庫裡各種格式的時間字串 -> 絕對毫秒；解析不出來回 null。
// 認得：
//  (1) 含時區的 ISO（'Z' 或 ±hh:mm / ±hhmm）            -> 原樣當絕對時間
//  (2) 'YYYY-MM-DDTHH:mm' / 'YYYY-MM-DDTHH:mm:ss[.fff]'（也容忍空白分隔）
//      無時區                                           -> 一律當 +8 牆上時間
//  (3) 只有 'HH:mm' 或 'H:mm'                           -> 配 dateFallback（須為有效 YYYY-MM-DD），當 +8
//  (4) 空值、壞字串、不存在的日期或時間                  -> null
function parseStored(value, dateFallback) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s) return null;

  let m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  if (m) {
    const [, date, hh, mi, ss = '00', frac = '', tz] = m;
    if (!isValidDateStr(date) || Number(hh) > 23 || Number(mi) > 59 || Number(ss) > 59) return null;
    let zone = '+08:00';
    if (tz) {
      zone = tz === 'Z' ? 'Z' : tz.length === 5 ? `${tz.slice(0, 3)}:${tz.slice(3)}` : tz;
    }
    const ms = Date.parse(`${date}T${hh}:${mi}:${ss}${frac}${zone}`);
    return Number.isFinite(ms) ? ms : null;
  }

  m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (m) {
    if (!isValidDateStr(dateFallback)) return null;
    const hh = Number(m[1]);
    const mi = Number(m[2]);
    if (hh > 23 || mi > 59) return null;
    const ms = Date.parse(`${dateFallback}T${pad2(hh)}:${pad2(mi)}:00+08:00`);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

// 新寫入用：營業日 + 'HH:mm'（+8）-> UTC ISO 字串；任一不合法回 null
function toStoredIso(dateStr, hhmm) {
  if (!isValidDateStr(dateStr)) return null;
  if (parseHm(hhmm) === null) return null;
  const ms = Date.parse(`${dateStr}T${hhmm.trim()}:00+08:00`);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

// 兩個毫秒之間的分鐘數；與下班打卡一致用 Math.round。任一不是有限數字回 null
function minutesBetween(inMs, outMs) {
  if (!Number.isFinite(inMs) || !Number.isFinite(outMs)) return null;
  return Math.round((outMs - inMs) / 60000);
}

// 一筆紀錄算哪一天：date 欄位格式正確就用它；否則退回上班時間的營業日；都不行回 null
function recordDay(rec) {
  if (rec && isValidDateStr(rec.date)) return rec.date;
  const ms = rec ? parseStored(rec.clock_in, null) : null;
  return ms === null ? null : bizDate(ms);
}

const isOpen = (rec) => rec.clock_out === null || rec.clock_out === undefined;

// 「待補登」唯一定義（計畫 4.0）：
//  clockout_missing=1，或「未簽退且開卡超過 13 小時」；
//  未簽退但上班時間解析不出來 → 一律算待補登。
//  13 小時的比較用嚴格大於，與 flagStaleOpenRecords 一致（剛好 13 小時不算）。
function isPendingFix(rec, nowMs) {
  if (!rec) return false;
  if (Number(rec.clockout_missing) === 1) return true;
  if (!isOpen(rec)) return false;
  const inMs = parseStored(rec.clock_in, rec.date);
  if (inMs === null) return true;
  return nowMs - inMs > FORGOT_CLOCKOUT_MS;
}

// 一人一天一列（只在記憶體彙整，不寫回）。records 為 attendance_records 的資料列。
// 回傳依 date、userId 排序的陣列；date 判不出來的紀錄略過（不報錯）。
function groupUserDays(records, nowMs) {
  const groups = new Map();
  for (const rec of records || []) {
    const day = recordDay(rec);
    if (!day) continue;
    const key = `${rec.user_id}|${day}`;
    if (!groups.has(key)) {
      groups.set(key, {
        userId: rec.user_id,
        date: day,
        firstInMs: null,
        lastOutMs: null,
        minutes: 0,
        pending: false,
        pendingCount: 0,
        manualCount: 0,
        hasManual: false,
        working: false,
        done: false,
        mismatch: false,
        timeError: false,
        shifts: [],
      });
    }
    const g = groups.get(key);

    const inMs = parseStored(rec.clock_in, day);
    const open = isOpen(rec);
    const outMs = open ? null : parseStored(rec.clock_out, day);
    const pending = isPendingFix(rec, nowMs);
    const dur = Number.isFinite(Number(rec.duration_minutes)) && rec.duration_minutes !== null
      ? Number(rec.duration_minutes)
      : null;

    let timeError = false;
    if (inMs === null) timeError = true;
    if (!open && outMs === null) timeError = true;

    // 工時與時間不符：只標記、不修改（既有舊列可能因時區算錯多算 8 小時）
    let mismatch = false;
    if (!pending && !open && inMs !== null && outMs !== null && dur !== null) {
      mismatch = Math.abs(dur - minutesBetween(inMs, outMs)) > 1;
    }

    g.shifts.push({
      id: rec.id,
      clockIn: rec.clock_in,
      clockOut: rec.clock_out === undefined ? null : rec.clock_out,
      clockInMs: inMs,
      clockOutMs: outMs,
      minutes: pending ? 0 : dur,
      open,
      pending,
      manual: Boolean(Number(rec.is_manual)),
      mismatch,
      timeError,
    });

    if (inMs !== null && (g.firstInMs === null || inMs < g.firstInMs)) g.firstInMs = inMs;
    if (pending) {
      g.pending = true;
      g.pendingCount += 1;
    } else if (open) {
      g.working = true;
    } else {
      g.done = true;
      if (dur !== null) g.minutes += dur;
      if (outMs !== null && (g.lastOutMs === null || outMs > g.lastOutMs)) g.lastOutMs = outMs;
    }
    if (Number(rec.is_manual)) {
      g.manualCount += 1;
      g.hasManual = true;
    }
    if (mismatch) g.mismatch = true;
    if (timeError) g.timeError = true;
  }

  const out = Array.from(groups.values());
  for (const g of out) {
    g.shifts.sort((a, b) => (a.clockInMs ?? Infinity) - (b.clockInMs ?? Infinity));
    g.firstClockIn = g.firstInMs === null ? null : new Date(g.firstInMs).toISOString();
    g.lastClockOut = g.lastOutMs === null ? null : new Date(g.lastOutMs).toISOString();
  }
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
  return out;
}

// 規則可以是 { startTime, graceMinutes } 或資料庫列 { start_time, grace_minutes }
function normalizeRule(rule) {
  if (!rule || typeof rule !== 'object') return null;
  const start = parseHm(rule.startTime !== undefined ? rule.startTime : rule.start_time);
  if (start === null) return null;
  const graceRaw = rule.graceMinutes !== undefined ? rule.graceMinutes : rule.grace_minutes;
  const grace = Number.isFinite(Number(graceRaw)) ? Math.max(0, Number(graceRaw)) : 0;
  return { startMin: start, graceMin: grace };
}

// 當日第一次打卡是否晚於「上班時間 + 寬限」。沒有（或壞掉的）規則一律不判遲到。
function isLate(firstInMs, rule) {
  const r = normalizeRule(rule);
  const mod = bizMinutesOfDay(firstInMs);
  if (!r || mod === null) return false;
  return mod > r.startMin + r.graceMin;
}

// 遲到分鐘數（從上班時間起算，不扣寬限）；沒遲到回 null
function lateMinutes(firstInMs, rule) {
  if (!isLate(firstInMs, rule)) return null;
  return bizMinutesOfDay(firstInMs) - normalizeRule(rule).startMin;
}

function parseSelectedDays(value) {
  if (Array.isArray(value)) return value.map(Number);
  if (typeof value !== 'string') return [];
  try {
    const v = JSON.parse(value || '[]');
    return Array.isArray(v) ? v.map(Number) : [];
  } catch (e) {
    return [];
  }
}

const isFullPeriod = (p) => p === undefined || p === null || p === '' || p === 'FULL';

// 今日出勤名單（計畫 4.3）。純函式：呼叫端負責查詢並把資料列傳進來。
//  users     : users 列（id,name,department,role,is_active,exclude_from_attendance）
//  records   : attendance_records 列（呼叫端須含「今天」「昨天仍未簽退」與近 30 天待補登候選）
//  leaves    : 已批准的假單列（status、start_date、end_date、start_period、end_period、leave_type、user_id）
//  schedules : 本月已批准的排休列（user_id、year、month、selected_days、status）
//  rules     : { [部門 id]: 規則 }，見 normalizeRule
//  nowMs     : 現在（毫秒）
function buildRoster({ users = [], records = [], leaves = [], schedules = [], rules = {}, nowMs } = {}) {
  const today = bizToday(nowMs);
  const nowMin = bizMinutesOfDay(nowMs);
  const [ty, tm, td] = today.split('-').map(Number);
  const fixFrom = addDaysStr(today, -30);

  const population = (users || []).filter(
    (u) => Number(u.is_active) !== 0 && Number(u.exclude_from_attendance) !== 1
  );
  const popIds = new Set(population.map((u) => u.id));
  const nameOf = new Map(population.map((u) => [u.id, u.name]));

  // 待補登清單：近 30 天、母集內的人、依唯一定義判斷
  const pendingFixes = [];
  const byUser = new Map();
  for (const rec of records || []) {
    if (!popIds.has(rec.user_id)) continue;
    if (!byUser.has(rec.user_id)) byUser.set(rec.user_id, []);
    byUser.get(rec.user_id).push(rec);
    const day = recordDay(rec);
    if (day && day >= fixFrom && isPendingFix(rec, nowMs)) {
      pendingFixes.push({
        recordId: rec.id,
        userId: rec.user_id,
        name: nameOf.get(rec.user_id),
        date: day,
        clockIn: rec.clock_in,
        clockInMs: parseStored(rec.clock_in, day),
      });
    }
  }
  pendingFixes.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.userId < b.userId ? -1 : 1));

  const leaveByUser = new Map();
  for (const l of leaves || []) {
    if (l.status !== 'APPROVED') continue;
    if (!(l.start_date <= today && today <= l.end_date)) continue;
    if (!leaveByUser.has(l.user_id)) leaveByUser.set(l.user_id, []);
    leaveByUser.get(l.user_id).push(l);
  }
  const offByUser = new Set();
  for (const s of schedules || []) {
    if (s.status !== 'APPROVED') continue;
    if (Number(s.year) !== ty || Number(s.month) !== tm) continue;
    if (parseSelectedDays(s.selected_days).includes(td)) offByUser.add(s.user_id);
  }

  const rows = [];
  for (const u of population) {
    const mine = byUser.get(u.id) || [];
    // 算進今天的紀錄：date 是今天的；或前幾天開卡、尚未簽退且「不是」待補登的（跨午夜進行中的班）
    const todays = [];
    for (const rec of mine) {
      const day = recordDay(rec);
      if (!day) continue;
      if (day === today) todays.push({ rec, fromPrevDay: false });
      else if (day < today && isOpen(rec) && !isPendingFix(rec, nowMs)) todays.push({ rec, fromPrevDay: true });
    }

    let firstInMs = null;
    let lastOutMs = null;
    let minutes = 0;
    let openRecordId = null;
    let missingRecordId = null;
    let working = false;
    let done = false;
    let missing = false;
    let fromPrevDay = false;
    for (const { rec, fromPrevDay: prev } of todays) {
      const inMs = parseStored(rec.clock_in, recordDay(rec));
      if (inMs !== null && (firstInMs === null || inMs < firstInMs)) firstInMs = inMs;
      if (isPendingFix(rec, nowMs)) {
        missing = true;
        if (!missingRecordId) missingRecordId = rec.id;
      } else if (isOpen(rec)) {
        working = true;
        openRecordId = rec.id;
        if (prev) fromPrevDay = true;
      } else {
        done = true;
        const outMs = parseStored(rec.clock_out, recordDay(rec));
        if (outMs !== null && (lastOutMs === null || outMs > lastOutMs)) lastOutMs = outMs;
        const d = Number(rec.duration_minutes);
        if (rec.duration_minutes !== null && rec.duration_minutes !== undefined && Number.isFinite(d)) minutes += d;
      }
    }

    // 假：整天假與半天假
    const myLeaves = leaveByUser.get(u.id) || [];
    let fullLeave = null;
    let halfLeave = null;
    for (const l of myLeaves) {
      const half =
        (l.start_date === today && !isFullPeriod(l.start_period)) ||
        (l.end_date === today && !isFullPeriod(l.end_period));
      if (half) halfLeave = halfLeave || l;
      else fullLeave = fullLeave || l;
    }
    const isOffDuty = offByUser.has(u.id);

    const rule = rules ? rules[u.department] : null;
    const normalized = normalizeRule(rule);

    let state;
    if (working) state = 'WORKING';
    else if (done) state = 'DONE';
    else if (missing) state = 'MISSING';
    else if (fullLeave) state = 'ON_LEAVE';
    else if (isOffDuty) state = 'OFF_DUTY';
    else state = 'NOT_YET';

    let notDue = false;
    let overdue = false;
    if (state === 'NOT_YET' && normalized && !halfLeave) {
      if (nowMin < normalized.startMin) notDue = true;
      else if (nowMin > normalized.startMin + normalized.graceMin) overdue = true;
    }

    // 遲到：半天假不判；第一次打卡不是今天（前一天開卡的班）也不判；沒設定規則不判（回 null）
    let late = null;
    let lateMin = null;
    if (normalized && !halfLeave && firstInMs !== null && bizDate(firstInMs) === today) {
      late = isLate(firstInMs, rule);
      lateMin = late ? lateMinutes(firstInMs, rule) : null;
    }

    const leaveInfo = fullLeave || halfLeave;
    rows.push({
      userId: u.id,
      name: u.name,
      department: u.department || '',
      state,
      firstClockInAt: firstInMs === null ? null : new Date(firstInMs).toISOString(),
      lastClockOutAt: lastOutMs === null ? null : new Date(lastOutMs).toISOString(),
      minutes,
      hasRule: Boolean(normalized),
      late,
      lateMinutes: lateMin,
      notDue,
      overdue,
      halfLeave: Boolean(halfLeave && !fullLeave),
      leave: leaveInfo ? { type: leaveInfo.leave_type || null, half: !fullLeave } : null,
      offDuty: isOffDuty,
      fromPrevDay,
      openRecordId,
      missingRecordId,
    });
  }

  const count = (pred) => rows.filter(pred).length;
  const summary = {
    expected: rows.length,
    working: count((r) => r.state === 'WORKING'),
    done: count((r) => r.state === 'DONE'),
    onLeave: count((r) => r.state === 'ON_LEAVE'),
    offDuty: count((r) => r.state === 'OFF_DUTY'),
    notYet: count((r) => r.state === 'NOT_YET'),
    notDue: count((r) => r.notDue),
    overdue: count((r) => r.overdue),
    late: count((r) => r.late === true),
    // 待補登只有一個定義（isPendingFix）：計數＝近 30 天待補登紀錄筆數，與橫幅清單一致
    missing: pendingFixes.length,
    missingToday: count((r) => r.state === 'MISSING'),
  };

  return { date: today, rows, summary, pendingFixes };
}

// 「整天沒打卡」判定（補登第二期）。原則：寧可漏提醒，不可誤報。
const ABSENT_SPAN_MS = 12 * 3600 * 1000;
// 排休、假單的狀態：這三種都算「已經有交代」，不再追問
const LEAVE_COVER_STATUS = new Set(['APPROVED', 'PENDING', 'CONFLICT']);

// 某筆打卡紀錄算不算屬於 day：date 欄位就是那天，或上班時間與「day 的上班時間」相差小於 12 小時
// （夜班、00:00 上班前一晚打卡、離線補卡的 date 是同步日）。clockInMs 為 null 時只看 date。
function belongsToDay({ date, clockInMs }, day, startTime) {
  if (date === day) return true;
  if (typeof clockInMs !== 'number' || !Number.isFinite(clockInMs)) return false;
  const startMin = parseHm(startTime);
  if (startMin === null || !isValidDateStr(day)) return false;
  const startMs = Date.parse(`${day}T00:00:00+08:00`) + startMin * 60000;
  return Math.abs(clockInMs - startMs) < ABSENT_SPAN_MS;
}

// 排休表的 selected_days 嚴格解析：只有真的是陣列才回陣列，壞 JSON／非陣列回 null
// （parseSelectedDays 對壞資料也回 []，無法分辨「沒排休」與「資料壞掉」）
function strictSelectedDays(value) {
  let v = value;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch (e) {
      return null;
    }
  }
  return Array.isArray(v) ? v.map(Number) : null;
}

// 帳號建立日（台灣日期）。空值＝舊帳號回 ''（任何日期都晚於它）；有值但解析不出來回 null。
// 沒有時區標記的字串是 SQLite 的 UTC 時間，先補 Z。
// 只有日期、沒有時間的 created_at（例如 2026-01-01）解析不出來，這個人不會被問。
function accountCreatedDay(createdAt) {
  if (createdAt === null || createdAt === undefined || createdAt === '') return '';
  if (typeof createdAt !== 'string') return null;
  const s = createdAt.trim();
  const hasZone = /[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(s);
  const ms = parseStored(hasZone ? s : `${s}Z`, null);
  return ms === null ? null : bizDate(ms);
}

// 找出「過完一天卻整天沒打卡」的人與日期。純函式，呼叫端負責查資料。
//  users     : 全公司名單（規則 8 要用）
//  records   : attendance_records 列
//  leaves    : 假單列（任何狀態都可傳，內部只認 APPROVED／PENDING／CONFLICT）
//  schedules : 排休列（user_id、year、month、selected_days、status）
//  rules     : { [部門 id]: 規則 }，同 buildRoster
// 回傳 [{ userId, date }]，依日期、userId 排序，舊的在前。
function findAbsentDays({ users = [], records = [], leaves = [], schedules = [], rules = {}, nowMs, windowDays = 14 } = {}) {
  const today = bizToday(nowMs);
  if (!today) return [];

  const recordsByUser = new Map();
  for (const rec of records || []) {
    if (!recordsByUser.has(rec.user_id)) recordsByUser.set(rec.user_id, []);
    recordsByUser.get(rec.user_id).push(rec);
  }
  const leavesByUser = new Map();
  for (const l of leaves || []) {
    if (!LEAVE_COVER_STATUS.has(l.status)) continue;
    if (!leavesByUser.has(l.user_id)) leavesByUser.set(l.user_id, []);
    leavesByUser.get(l.user_id).push(l);
  }
  // 只收 APPROVED 且可解析成陣列的排休表；鍵＝「使用者|年-月」。壞掉的視為沒有排休表
  const offDaysByUserMonth = new Map();
  for (const s of schedules || []) {
    if (s.status !== 'APPROVED') continue;
    const days = strictSelectedDays(s.selected_days);
    if (days === null) continue;
    const key = `${s.user_id}|${Number(s.year)}-${Number(s.month)}`;
    offDaysByUserMonth.set(key, (offDaysByUserMonth.get(key) || []).concat(days));
  }

  // 規則 1、2、3 與每人的上班規則不隨日期變，先備好（規則 2 的建立日要逐日比，所以只先算建立日）
  const people = [];
  for (const u of users || []) {
    if (Number(u.is_active) === 0 || Number(u.exclude_from_attendance) === 1) continue;
    const createdDay = accountCreatedDay(u.created_at);
    if (createdDay === null) continue;
    const rule = normalizeRule(rules ? rules[u.department] : null);
    if (!rule) continue;
    const startTime = `${pad2(Math.floor(rule.startMin / 60))}:${pad2(rule.startMin % 60)}`;
    people.push({ id: u.id, department: u.department, createdDay, rule, startTime, recs: recordsByUser.get(u.id) || [] });
  }

  const out = [];
  for (let i = windowDays; i >= 1; i--) {
    const day = addDaysStr(today, -i);
    const [y, m, d] = day.split('-').map(Number);
    const midnightMs = Date.parse(`${day}T00:00:00+08:00`);

    // 通過規則 1–6 的人＝「那天應到」
    const due = [];
    for (const p of people) {
      if (!(day > p.createdDay)) continue;
      if (!(nowMs >= midnightMs + p.rule.startMin * 60000 + ABSENT_SPAN_MS)) continue;
      const offDays = offDaysByUserMonth.get(`${p.id}|${y}-${m}`);
      if (!offDays || offDays.includes(d)) continue;
      if ((leavesByUser.get(p.id) || []).some((l) => l.start_date <= day && day <= l.end_date)) continue;
      const attended = p.recs.some((rec) =>
        belongsToDay({ date: recordDay(rec), clockInMs: parseStored(rec.clock_in, recordDay(rec)) }, day, p.startTime)
      );
      due.push({ id: p.id, department: p.department, attended });
    }

    // 規則 8：休息日保險。先看部門，再看全公司；到的人不超過兩成就當休息日或系統異常
    const tally = (list) => ({ e: list.length, p: list.filter((x) => x.attended).length });
    const looksLikeRestDay = ({ e, p }) => e >= 3 && p * 5 <= e;
    if (looksLikeRestDay(tally(due))) continue;
    const byDept = new Map();
    for (const x of due) {
      if (!byDept.has(x.department)) byDept.set(x.department, []);
      byDept.get(x.department).push(x);
    }
    const restDepts = new Set([...byDept].filter(([, list]) => looksLikeRestDay(tally(list))).map(([k]) => k));

    for (const x of due) {
      if (!x.attended && !restDepts.has(x.department)) out.push({ userId: x.id, date: day });
    }
  }

  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
  return out;
}

module.exports = {
  TW_OFFSET_MS,
  FORGOT_CLOCKOUT_MS,
  isValidDateStr,
  bizDate,
  bizToday,
  bizMinutesOfDay,
  addDaysStr,
  weekStartSunday,
  parseHm,
  parseStored,
  toStoredIso,
  minutesBetween,
  recordDay,
  isPendingFix,
  groupUserDays,
  isLate,
  lateMinutes,
  buildRoster,
  parseSelectedDays,
  isFullPeriod,
  belongsToDay,
  findAbsentDays,
  accountCreatedDay,
  normalizeRule,
};
