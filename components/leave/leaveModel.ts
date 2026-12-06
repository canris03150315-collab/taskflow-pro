import { User } from '../../types';

export interface LeaveRequest {
  id: string;
  user_id: string;
  department_id: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  start_period: string;
  end_period: string;
  days: number;
  reason: string;
  status: string;
  has_conflict: number;
  conflict_details: string | null;
  conflict_override: number;
  approver_id: string | null;
  approval_notes: string | null;
  approved_at: string | null;
  proxy_user_id: string | null;
  created_at: string;
  updated_at: string;
}

export const LEAVE_TYPES = [
  { value: 'SICK', label: '病假', color: 'bg-red-100 text-red-800' },
  { value: 'PERSONAL', label: '事假', color: 'bg-blue-100 text-blue-800' },
  { value: 'ANNUAL', label: '特休', color: 'bg-green-100 text-green-800' },
  { value: 'MARRIAGE', label: '婚假', color: 'bg-pink-100 text-pink-800' },
  { value: 'BEREAVEMENT', label: '喪假', color: 'bg-stone-100 text-slate-800' },
  { value: 'MATERNITY', label: '產假', color: 'bg-purple-100 text-purple-800' },
  { value: 'MENSTRUAL', label: '生理假', color: 'bg-rose-100 text-rose-800' },
];

// 舊資料／AI 寫入的假別可能是中文，與後端 normalizeLeaveType 同一張對照表
const LEAVE_TYPE_ALIASES: Record<string, string> = {
  病假: 'SICK',
  事假: 'PERSONAL',
  特休: 'ANNUAL',
  年假: 'ANNUAL',
  婚假: 'MARRIAGE',
  喪假: 'BEREAVEMENT',
  產假: 'MATERNITY',
  生理假: 'MENSTRUAL',
};

export const normalizeLeaveType = (value: string | null | undefined): string | null => {
  const v = (value || '').trim();
  if (!v) return null;
  if (LEAVE_TYPES.some((t) => t.value === v)) return v;
  if (LEAVE_TYPES.some((t) => t.value === v.toUpperCase())) return v.toUpperCase();
  // 不可直接用 v 當 key 查物件：toString／__proto__／constructor 會吃到原型鏈
  return Object.prototype.hasOwnProperty.call(LEAVE_TYPE_ALIASES, v) ? LEAVE_TYPE_ALIASES[v] : null;
};

// 本機日期 YYYY-MM-DD（給日期欄位的 min 用）
export const toDateString = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const STATUS_CONFIG = {
  PENDING: { label: '待審核', color: 'bg-yellow-100 text-yellow-800' },
  CONFLICT: { label: '有衝突', color: 'bg-orange-100 text-orange-800' },
  APPROVED: { label: '已批准', color: 'bg-green-100 text-green-800' },
  REJECTED: { label: '已駁回', color: 'bg-red-100 text-red-800' },
  CANCELLED: { label: '已取消', color: 'bg-stone-100 text-slate-800' },
};

// 審核範圍（與後端 reviewScope 同一套）。
// 注意：不可用 hasPermission()，它對 BOSS／MANAGER／SUPERVISOR 恆回 true，會讓每個主管都被當成可跨部門。
export const getReviewScope = (currentUser: User): 'ALL' | 'DEPT' | 'NONE' => {
  const hasApproveLeaves = !!currentUser.permissions?.includes('APPROVE_LEAVES');
  return currentUser.role === 'BOSS' ||
    currentUser.role === 'MANAGER' ||
    (currentUser.role === 'SUPERVISOR' && hasApproveLeaves)
    ? 'ALL'
    : currentUser.role === 'SUPERVISOR' || (currentUser.role === 'EMPLOYEE' && hasApproveLeaves)
      ? 'DEPT'
      : 'NONE';
};

export const isPendingLeave = (status: string) => status === 'PENDING' || status === 'CONFLICT';

// Calculate days between dates
export const calculateDays = (start: string, end: string) => {
  if (!start || !end) return 1;
  const startDate = new Date(start);
  const endDate = new Date(end);
  const diffTime = Math.abs(endDate.getTime() - startDate.getTime());
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
  return diffDays;
};

// Get days in month
export const getDaysInMonth = (year: number, month: number) => {
  return new Date(year, month, 0).getDate();
};

// Get first day of month (0 = Sunday, 1 = Monday, etc.)
export const getFirstDayOfMonth = (year: number, month: number) => {
  return new Date(year, month - 1, 1).getDay();
};
