// 請假／排假審核共用規則（CommonJS）
const LEAVE_TYPE_CODES = ['SICK', 'PERSONAL', 'ANNUAL', 'MARRIAGE', 'BEREAVEMENT', 'MATERNITY', 'MENSTRUAL'];

const LEAVE_TYPE_ALIASES = {
  '病假': 'SICK',
  '事假': 'PERSONAL',
  '特休': 'ANNUAL',
  '年假': 'ANNUAL',
  '婚假': 'MARRIAGE',
  '喪假': 'BEREAVEMENT',
  '產假': 'MATERNITY',
  '生理假': 'MENSTRUAL'
};

// 中文 -> 代碼；已是代碼原樣回；不認得回 null
function normalizeLeaveType(v) {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  if (!t) return null;
  if (LEAVE_TYPE_CODES.includes(t)) return t;
  if (Object.prototype.hasOwnProperty.call(LEAVE_TYPE_ALIASES, t)) return LEAVE_TYPE_ALIASES[t];
  return null;
}

// UTC+8 的今天 YYYY-MM-DD
function todayTaipei() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

// permissions 可能是 undefined / 陣列 / JSON 字串 -> 一律陣列
function permList(user) {
  let p = user && user.permissions;
  if (!p) return [];
  if (typeof p === 'string') {
    try { p = JSON.parse(p); } catch (e) { return []; }
  }
  return Array.isArray(p) ? p : [];
}

// 'ALL' | 'DEPT' | 'NONE'
function reviewScope(user) {
  if (!user) return 'NONE';
  const hasApprove = permList(user).includes('APPROVE_LEAVES');
  if (user.role === 'BOSS' || user.role === 'MANAGER') return 'ALL';
  if (user.role === 'SUPERVISOR') return hasApprove ? 'ALL' : 'DEPT';
  if (user.role === 'EMPLOYEE' && hasApprove) return 'DEPT';
  return 'NONE';
}

// ownerDept = 申請人「現在」的部門
function canReview(user, ownerId, ownerDept) {
  const scope = reviewScope(user);
  if (scope === 'NONE') return { ok: false, status: 403, error: '權限不足' };
  if (ownerId === user.id && user.role !== 'BOSS') {
    return { ok: false, status: 400, error: '不可審核自己的申請，請由上一層主管處理' };
  }
  // 部門為空的審核者（DEPT 範圍）不能審任何人，避免「空字串部門」互相比對成功
  if (scope === 'DEPT' && (typeof user.department !== 'string' || user.department === '')) {
    return { ok: false, status: 403, error: '只能審核自己部門的申請' };
  }
  if (scope === 'DEPT' && ownerDept !== user.department) {
    return { ok: false, status: 403, error: '只能審核自己部門的申請' };
  }
  return { ok: true };
}

// 申請人現在的 users.department；空字串或查不到時回 fallback
async function ownerDepartment(db, userId, fallbackDept) {
  try {
    const row = await db.get('SELECT department FROM users WHERE id = ?', [userId]);
    if (row && typeof row.department === 'string' && row.department !== '') return row.department;
  } catch (e) { /* 查不到就用 fallback */ }
  return fallbackDept;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// 嚴格驗證 YYYY-MM-DD 且為真實日期；回 UTC 毫秒或 null
function parseYmd(str) {
  if (typeof str !== 'string' || !DATE_RE.test(str)) return null;
  const [y, m, d] = str.split('-').map(Number);
  const t = Date.UTC(y, m - 1, d);
  const dt = new Date(t);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return t;
}

// 建假單共用驗證（同步；REST／AI／service-api／super-ai 共用）
// 回 { ok:true, leaveType, days } 或 { ok:false, status, error }
function validateNewLeave(db, userId, input) {
  const { leave_type, start_date, end_date } = input || {};
  if (!leave_type || !start_date || !end_date) {
    return { ok: false, status: 400, error: '缺少必要欄位' };
  }
  const leaveType = normalizeLeaveType(leave_type);
  if (!leaveType) return { ok: false, status: 400, error: '假別無效' };

  const startMs = parseYmd(start_date);
  const endMs = parseYmd(end_date);
  if (startMs === null || endMs === null) {
    return { ok: false, status: 400, error: '日期格式需為 YYYY-MM-DD' };
  }
  if (end_date < start_date) {
    return { ok: false, status: 400, error: '結束日期不可早於開始日期' };
  }
  if (start_date < todayTaipei()) {
    return { ok: false, status: 400, error: '不允許申請過去日期的請假' };
  }
  const days = Math.round((endMs - startMs) / 86400000) + 1;

  // 與本人 PENDING / APPROVED 的單重疊 -> 409（不計 CONFLICT／REJECTED／CANCELLED）
  const raw = (db && db.db) || db;
  const o = raw.prepare(
    `SELECT id, start_date, end_date FROM leave_requests
     WHERE user_id = ? AND status IN ('PENDING', 'APPROVED')
     AND start_date <= ? AND end_date >= ? LIMIT 1`
  ).get(userId, end_date, start_date);
  if (o) {
    return { ok: false, status: 409, error: `你在這段期間已有假單（${o.start_date}–${o.end_date}）` };
  }
  return { ok: true, leaveType, days };
}

const MAX_TEXT_LEN = 1000;

// 文字欄位必須是字串或 null／undefined 且長度 <= 1000；回錯誤訊息或 null
function checkTextFields(obj, fields) {
  for (const f of fields) {
    const v = obj ? obj[f] : undefined;
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') return `${f} 必須是文字`;
    if (v.length > MAX_TEXT_LEN) return `${f} 長度不可超過 ${MAX_TEXT_LEN} 字`;
  }
  return null;
}

module.exports = {
  parseYmd,
  validateNewLeave,
  checkTextFields,
  LEAVE_TYPE_CODES,
  normalizeLeaveType,
  todayTaipei,
  permList,
  reviewScope,
  canReview,
  ownerDepartment
};
