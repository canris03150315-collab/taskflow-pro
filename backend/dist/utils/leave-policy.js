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

module.exports = {
  LEAVE_TYPE_CODES,
  normalizeLeaveType,
  todayTaipei,
  permList,
  reviewScope,
  canReview,
  ownerDepartment
};
