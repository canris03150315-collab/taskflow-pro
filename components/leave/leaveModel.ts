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
export const LEAVE_TYPE_ALIASES: Record<string, string> = {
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
  PENDING: { label: '待審', color: 'bg-yellow-100 text-yellow-800' },
  CONFLICT: { label: '有重疊', color: 'bg-orange-100 text-orange-800' },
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

// 被駁回的請假「改期重送」：產生請假面板的初始表單
// 假別經 normalizeLeaveType（認不得就退回特休）、原因帶入；原開始日還沒過 → 帶入原起訖日，已過 → 日期清空
export const buildResubmitForm = (
  leave: Pick<LeaveRequest, 'leave_type' | 'start_date' | 'end_date' | 'reason'>,
  today: string
): { leave_type: string; start_date: string; end_date: string; days: number; reason: string } => {
  const keep = !!leave.start_date && leave.start_date >= today;
  const start = keep ? leave.start_date : '';
  const end = keep ? leave.end_date || leave.start_date : '';
  return {
    leave_type: normalizeLeaveType(leave.leave_type) || 'ANNUAL',
    start_date: start,
    end_date: end,
    days: start && end ? calculateDays(start, end) : 1,
    reason: leave.reason || '',
  };
};

// Get days in month
export const getDaysInMonth = (year: number, month: number) => {
  return new Date(year, month, 0).getDate();
};

// Get first day of month (0 = Sunday, 1 = Monday, etc.)
export const getFirstDayOfMonth = (year: number, month: number) => {
  return new Date(year, month - 1, 1).getDay();
};

// ---------------------------------------------------------------------------
// 以下為 A1 新增的純函式（零 React 依賴，adversarial.test.js 會直接轉譯本檔來測）
// ---------------------------------------------------------------------------

export interface ScheduleRequest {
  id: string;
  user_id: string;
  department_id: string;
  year: number;
  month: number;
  selected_days: string; // JSON 陣列字串
  total_days: number;
  status: string;
  has_conflict?: number;
  conflict_details?: string | null;
  submitted_at: string;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  review_notes?: string | null;
}

// 只有 BOSS／MANAGER 可以對「所選部門」存規則；其他人一律存自己部門（後端規則權限同此）
export const canPickRuleDept = (currentUser: User): boolean =>
  currentUser.role === 'BOSS' || currentUser.role === 'MANAGER';

export const getRuleTargetDept = (currentUser: User, selectedDepartment: string): string =>
  canPickRuleDept(currentUser) ? selectedDepartment : currentUser.department;

// 可審核這個人的單：有審核範圍，且不是自己的單（BOSS 上面沒有人，例外）
// 部門為空的 DEPT 範圍審核者（後端一律 403）不能審任何人
export const canReviewItem = (currentUser: User, ownerId: string): boolean => {
  const scope = getReviewScope(currentUser);
  return (
    scope !== 'NONE' &&
    (scope !== 'DEPT' || !!currentUser.department) &&
    (ownerId !== currentUser.id || currentUser.role === 'BOSS')
  );
};

// 待審請假數：只算我「能審」的（PENDING＋CONFLICT）
export const countPendingLeaves = (leaves: LeaveRequest[], currentUser: User): number =>
  leaves.filter((l) => isPendingLeave(l.status) && canReviewItem(currentUser, l.user_id)).length;

// 待審排休數：只算我能審的 PENDING。
// selectedDepartment 有給時，只算該部門（清單只顯示所選部門時用，數字才對得上清單）；不給＝全部。
export const countPendingSchedules = (
  schedules: ScheduleRequest[],
  currentUser: User,
  selectedDepartment?: string | null
): number =>
  schedules.filter(
    (s) =>
      s.status === 'PENDING' &&
      canReviewItem(currentUser, s.user_id) &&
      (!selectedDepartment || s.department_id === selectedDepartment)
  ).length;

// 後端對過去月份的已批准排休一律拒絕刪除，所以過去月份不顯示刪除項
export const isPastMonthSchedule = (
  schedule: Pick<ScheduleRequest, 'year' | 'month'>,
  now: Date = new Date()
): boolean =>
  schedule.year < now.getFullYear() ||
  (schedule.year === now.getFullYear() && schedule.month < now.getMonth() + 1);

export const parseSelectedDays = (raw: string | null | undefined): number[] => {
  try {
    const v = JSON.parse(raw || '[]');
    if (!Array.isArray(v)) return [];
    // 數字字串（'["3","10"]'）也接受；其他一律丟棄
    return v
      .map((n) => (typeof n === 'string' && /^\d+$/.test(n) ? Number(n) : n))
      .filter((n) => Number.isInteger(n))
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
};

const WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'];

/** 'YYYY-MM-DD' → 'M/D（週）'；跨年（不是今年）時前面加年份 */
export const formatMdWeek = (dateStr: string, now: Date = new Date()): string => {
  const [y, m, d] = (dateStr || '').slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return dateStr || '';
  const wd = WEEKDAY[new Date(y, m - 1, d).getDay()];
  const prefix = y === now.getFullYear() ? '' : `${y}/`;
  return `${prefix}${m}/${d}（${wd}）`;
};

/** 'YYYY-MM-DD' → 'M/D'（確認視窗用） */
export const formatMd = (dateStr: string): string => {
  const [, m, d] = (dateStr || '').slice(0, 10).split('-').map(Number);
  return m && d ? `${m}/${d}` : dateStr || '';
};

/** 單日只寫一個日期；多日 'M/D–M/D' */
export const formatMdRange = (start: string, end: string): string =>
  !end || start === end ? formatMd(start) : `${formatMd(start)}–${formatMd(end)}`;

/** 請假日期（卡片／列用）：單日 '12/29（二）'，多日 '12/29（二）－12/31（四）' */
export const formatLeaveDates = (start: string, end: string, now: Date = new Date()): string =>
  !end || start === end
    ? formatMdWeek(start, now)
    : `${formatMdWeek(start, now)}－${formatMdWeek(end, now)}`;

/** 排休月份：今年只寫 '1 月'，不是今年才加年份 '2027 年 1 月' */
export const formatScheduleMonth = (year: number, month: number, now: Date = new Date()): string =>
  year === now.getFullYear() ? `${month} 月` : `${year} 年 ${month} 月`;

export const formatDayList = (days: number[]): string => days.join('、');

export const yearMonthKey = (year: number, month: number): string =>
  `${year}-${String(month).padStart(2, '0')}`;

export type MyRecord =
  | { kind: 'leave'; sortKey: string; leave: LeaveRequest }
  | { kind: 'schedule'; sortKey: string; schedule: ScheduleRequest };

/**
 * 我的紀錄：請假與排休合成一個清單。
 * 排序鍵＝請假用 start_date、排休用該月 1 日；
 * 未來與進行中在上（由近到遠＝日期由小到大），已過去的收進 earlier（最近的在前）。
 */
export const buildMyRecords = (
  leaves: LeaveRequest[],
  schedules: ScheduleRequest[],
  userId: string,
  now: Date = new Date()
): { upcoming: MyRecord[]; earlier: MyRecord[] } => {
  const today = toDateString(now);
  const curYm = yearMonthKey(now.getFullYear(), now.getMonth() + 1);
  const upcoming: MyRecord[] = [];
  const earlier: MyRecord[] = [];
  for (const l of leaves) {
    if (l.user_id !== userId) continue;
    const rec: MyRecord = { kind: 'leave', sortKey: l.start_date, leave: l };
    (l.end_date >= today ? upcoming : earlier).push(rec);
  }
  for (const s of schedules) {
    if (s.user_id !== userId) continue;
    const ym = yearMonthKey(s.year, s.month);
    const rec: MyRecord = { kind: 'schedule', sortKey: `${ym}-01`, schedule: s };
    (ym >= curYm ? upcoming : earlier).push(rec);
  }
  upcoming.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
  earlier.sort((a, b) => b.sortKey.localeCompare(a.sortKey));
  return { upcoming, earlier };
};

/** 摘要卡取一張排休：PENDING 優先，其次 APPROVED，再其次最新的 REJECTED；CANCELLED 視同沒有 */
export const pickScheduleForCard = (
  schedules: ScheduleRequest[],
  userId: string,
  year: number,
  month: number
): ScheduleRequest | null => {
  const mine = schedules.filter(
    (s) => s.user_id === userId && s.year === year && s.month === month
  );
  return (
    mine.find((s) => s.status === 'PENDING') ||
    mine.find((s) => s.status === 'APPROVED') ||
    [...mine]
      .filter((s) => s.status === 'REJECTED')
      .sort((a, b) => (b.submitted_at || '').localeCompare(a.submitted_at || ''))[0] ||
    null
  );
};

/** 預設分頁：審核者且有待審 → 'review'；其餘 → 'mine' */
export const getDefaultTab = (canApprove: boolean, pendingCount: number): 'mine' | 'review' =>
  canApprove && pendingCount > 0 ? 'review' : 'mine';

/** 只留待審排休（App 層只存這一份，避免寫回後又觸發重抓） */
export const pickPendingSchedules = (list: ScheduleRequest[]): ScheduleRequest[] =>
  (Array.isArray(list) ? list : []).filter((s) => s.status === 'PENDING');

/** 側欄與 tab-review 共用的待審總數：我能審的待審請假＋我能審的待審排休（D-13、D-18） */
export const countPendingTotal = (
  leaves: LeaveRequest[],
  pendingSchedules: ScheduleRequest[],
  currentUser: User
): number =>
  countPendingLeaves(leaves, currentUser) + countPendingSchedules(pendingSchedules, currentUser);

// ---- 結果提示（新結果）----
// 「已看過」記錄：key（leave:ID / schedule:ID）→ 上次看過的狀態

export type SeenMap = Record<string, string>;
export interface MyItemStatus {
  key: string;
  status: string;
}

/** 這些狀態才算「結果」；待審、重疊不算 */
const RESULT_STATUSES = ['APPROVED', 'REJECTED', 'CANCELLED'];

export const getSeenStorageKey = (userId: string): string => `taskflow_leave_seen_${userId}`;

/** 讀 localStorage 字串；壞資料或沒有紀錄都回 null（視為從沒記過） */
export const parseSeenMap = (raw: string | null | undefined): SeenMap | null => {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as SeenMap) : null;
  } catch {
    return null;
  }
};

/**
 * 找出「狀態變了而且還沒看」的項目。
 * 沒有任何紀錄（新裝置／清過瀏覽器／第一次）→ 全部視為已看，不提示。
 * 紀錄裡沒有的單 → 視為已看（不是「結果」）。
 */
export const computeUnseenResults = (items: MyItemStatus[], seen: SeenMap | null): string[] => {
  if (!seen) return [];
  return items
    .filter(
      (it) =>
        Object.prototype.hasOwnProperty.call(seen, it.key) &&
        seen[it.key] !== it.status &&
        RESULT_STATUSES.includes(it.status)
    )
    .map((it) => it.key);
};

/** 把目前所有項目的狀態寫成「已看」；已不存在的單順便丟掉 */
export const buildSeenMap = (items: MyItemStatus[]): SeenMap => {
  const map: SeenMap = {};
  for (const it of items) map[it.key] = it.status;
  return map;
};

// ---- A2：選日面板與請假面板用的純函式 ----

const pad2 = (n: number) => String(n).padStart(2, '0');

/** 本人已請假（待審／重疊／已批准）落在某年某月的日子（1–31，由小到大） */
export const getLeaveDaysInMonth = (
  leaves: Pick<LeaveRequest, 'user_id' | 'status' | 'start_date' | 'end_date'>[],
  userId: string,
  year: number,
  month: number
): number[] => {
  const mine = (Array.isArray(leaves) ? leaves : []).filter(
    (l) =>
      l.user_id === userId &&
      (l.status === 'PENDING' || l.status === 'CONFLICT' || l.status === 'APPROVED')
  );
  const last = new Date(year, month, 0).getDate();
  const out: number[] = [];
  for (let d = 1; d <= last; d++) {
    const ds = `${year}-${pad2(month)}-${pad2(d)}`;
    if (mine.some((l) => l.start_date <= ds && l.end_date >= ds)) out.push(d);
  }
  return out;
};

/** 帶入原日子時剔除本人已請假的日子；回傳留下的與被剔除的（都由小到大） */
export const stripLeaveDays = (
  days: number[],
  leaveDays: number[]
): { kept: number[]; removed: number[] } => {
  const sorted = [...days].sort((a, b) => a - b);
  return {
    kept: sorted.filter((d) => !leaveDays.includes(d)),
    removed: sorted.filter((d) => leaveDays.includes(d)),
  };
};

/** 「5/3、5/4 已請假，已自動移除」；沒有被剔除的日子回空字串 */
export const formatRemovedNotice = (month: number, removed: number[]): string =>
  removed.length === 0
    ? ''
    : `${removed.map((d) => `${month}/${d}`).join('、')} 已請假，已自動移除`;

/** 請假面板的「今天／明天」快捷 */
export const getLeaveShortcutRange = (
  kind: 'today' | 'tomorrow',
  now: Date = new Date()
): { start: string; end: string } => {
  const d = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + (kind === 'tomorrow' ? 1 : 0)
  );
  const s = toDateString(d);
  return { start: s, end: s };
};

/** 自訂日期：選了開始日，結束日空白或比開始日早 → 自動帶同一天 */
export const nextEndDate = (start: string, end: string): string =>
  !end || end < start ? start : end;

/** 本人在 [start, end] 內的排休日（待審與已批准），回 'YYYY-MM-DD' 清單 */
export const getScheduleDatesInRange = (
  schedules: Pick<ScheduleRequest, 'user_id' | 'status' | 'year' | 'month' | 'selected_days'>[],
  userId: string,
  start: string,
  end: string
): string[] => {
  if (!start || !end) return [];
  const out: string[] = [];
  for (const s of Array.isArray(schedules) ? schedules : []) {
    if (s.user_id !== userId || (s.status !== 'PENDING' && s.status !== 'APPROVED')) continue;
    for (const d of parseSelectedDays(s.selected_days)) {
      const ds = `${s.year}-${pad2(s.month)}-${pad2(d)}`;
      if (ds >= start && ds <= end) out.push(ds);
    }
  }
  return Array.from(new Set(out)).sort();
};

/** 選日面板月份切換：當月到未來 3 個月（維持現況範圍） */
export const getMonthNavBounds = (
  year: number,
  month: number,
  now: Date = new Date()
): { canPrev: boolean; canNext: boolean } => {
  const idx = year * 12 + (month - 1);
  const cur = now.getFullYear() * 12 + now.getMonth();
  return { canPrev: idx > cur, canNext: idx < cur + 3 };
};

// ---- 終審修正用的純函式 ----

/** 待審排休可以「修改」：待審，且不是過去月份（後端不收過去月份的新單，先撤回會整筆消失） */
export const canEditPendingSchedule = (
  schedule: Pick<ScheduleRequest, 'status' | 'year' | 'month'>,
  now: Date = new Date()
): boolean => schedule.status === 'PENDING' && !isPastMonthSchedule(schedule, now);

/** 已駁回的排休可以「修改後重送」：不是過去月份，且同一人同月沒有待審／已批准的單 */
export const canResubmitSchedule = (
  schedule: Pick<ScheduleRequest, 'id' | 'status' | 'year' | 'month'>,
  all: Pick<ScheduleRequest, 'status' | 'year' | 'month' | 'user_id'>[],
  userId: string,
  now: Date = new Date()
): boolean =>
  schedule.status === 'REJECTED' &&
  !isPastMonthSchedule(schedule, now) &&
  !(Array.isArray(all) ? all : []).some(
    (s) =>
      s.user_id === userId &&
      s.year === schedule.year &&
      s.month === schedule.month &&
      (s.status === 'PENDING' || s.status === 'APPROVED')
  );

/** App 的待審排休 id 集合，與頁內清單裡的待審 id 集合是否相同（相同就不必重抓） */
export const samePendingIds = (
  appPendingIds: string[],
  pageSchedules: Pick<ScheduleRequest, 'id' | 'status'>[]
): boolean => {
  const page = new Set(
    (Array.isArray(pageSchedules) ? pageSchedules : [])
      .filter((s) => s.status === 'PENDING')
      .map((s) => s.id)
  );
  const app = new Set(appPendingIds);
  return page.size === app.size && [...page].every((id) => app.has(id));
};

/** 非同步回應回來時：發出請求的使用者已不是現在的使用者（或已登出）→ 丟棄 */
export const isStaleResponse = (
  requestedBy: string | null | undefined,
  currentUserId: string | null | undefined
): boolean => !requestedBy || !currentUserId || requestedBy !== currentUserId;

/** 下個月（每次依現在時間算，不快取） */
export const getNextMonth = (now: Date = new Date()): { year: number; month: number } => {
  const d = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
};

// ---------------------------------------------------------------------------
// B：人力計算（前端唯一一份；班表月曆與審核卡片「批准後人力」共用）
// 後端 PUT /api/schedules/:id 的 has_conflict（schedules.js）是另一份、且不含請假，待 B 期統一
// ---------------------------------------------------------------------------

/** 停用者：is_active 為 false 或 0；缺值（舊資料）視為在職 */
export const isActiveUser = (u: { is_active?: boolean | number | null }): boolean =>
  u.is_active !== false && u.is_active !== 0;

const ymdOf = (y: number, m: number, d: number): string =>
  `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/** 該日該人是否休：有已批准排休含該日，或已批准請假區間含該日（日期一律 YYYY-MM-DD 字串逐日比） */
export const isOffOnDate = (
  userId: string,
  dateStr: string,
  leaves: Pick<LeaveRequest, 'user_id' | 'status' | 'start_date' | 'end_date'>[],
  schedules: Pick<ScheduleRequest, 'user_id' | 'status' | 'year' | 'month' | 'selected_days'>[]
): boolean => {
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(5, 7));
  const day = Number(dateStr.slice(8, 10));
  const onSchedule = schedules.some(
    (s) =>
      s.user_id === userId &&
      s.status === 'APPROVED' &&
      s.year === year &&
      s.month === month &&
      parseSelectedDays(s.selected_days).includes(day)
  );
  if (onSchedule) return true;
  return leaves.some(
    (l) =>
      l.user_id === userId &&
      l.status === 'APPROVED' &&
      l.start_date <= dateStr &&
      l.end_date >= dateStr
  );
};

/** 請假區間展開成逐日字串；起訖不合法或超過上限（預設 92 天）回 null */
export const expandDateRange = (start: string, end: string, maxDays = 92): string[] | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end) || end < start) {
    return null;
  }
  const out: string[] = [];
  const [y, m, d] = start.split('-').map(Number);
  for (let i = 0; i <= maxDays; i++) {
    const cur = new Date(Date.UTC(y, m - 1, d + i)).toISOString().slice(0, 10);
    if (cur > end) return out;
    out.push(cur);
  }
  return null; // 超過 maxDays 天
};

/** 排休單的逐日字串 */
export const scheduleDateList = (
  s: Pick<ScheduleRequest, 'year' | 'month' | 'selected_days'>
): string[] => parseSelectedDays(s.selected_days).map((d) => ymdOf(s.year, s.month, d));

export type StaffingState = 'ok' | 'short' | 'unmeasurable' | 'unknown';

export interface StaffingResult {
  state: StaffingState;
  /** 部門在職成員數（算不出來時為 0） */
  headcount: number;
  /** 規則要求的最少在職人數（沒有為 0） */
  required: number;
  days: { date: string; onDuty: number; short: boolean }[];
}

export interface EvaluateApprovalInput {
  /** 申請人所屬部門的成員（停用者函式內會再排除）；部門為空／名單拿不到就傳空陣列 → unknown */
  members: (User & { is_active?: boolean })[];
  /** 規則的最少在職人數；null／undefined＝規則未載入 → unknown */
  minOnDuty: number | null | undefined;
  leaves: Pick<LeaveRequest, 'user_id' | 'status' | 'start_date' | 'end_date'>[];
  schedules: Pick<ScheduleRequest, 'user_id' | 'status' | 'year' | 'month' | 'selected_days'>[];
  requesterId: string;
  /** 這張單要休的日子（YYYY-MM-DD） */
  dates: string[];
  /** 批次累計試算：視為已休的人與日子（例如本輪已收的其他單） */
  extraOff?: { userId: string; dates: string[] }[];
}

/**
 * 「批准後」人力＝在職成員數 − |已休 ∪ {申請人（僅當他是在職成員）}|。
 * 只算已批准的排休／請假＋這張＋extraOff；別人的待審不算。
 */
export const evaluateApproval = (input: EvaluateApprovalInput): StaffingResult => {
  const { minOnDuty, leaves, schedules, requesterId, dates, extraOff = [] } = input;
  const members = input.members.filter(isActiveUser);
  const headcount = members.length;
  const unknown: StaffingResult = {
    state: 'unknown',
    headcount,
    required: typeof minOnDuty === 'number' ? minOnDuty : 0,
    days: [],
  };
  if (
    members.length === 0 ||
    typeof minOnDuty !== 'number' ||
    !Number.isFinite(minOnDuty) ||
    dates.length === 0 ||
    dates.length > 92
  ) {
    return unknown;
  }
  if (headcount - minOnDuty <= 0) {
    return { state: 'unmeasurable', headcount, required: minOnDuty, days: [] };
  }
  const requesterIsMember = members.some((u) => u.id === requesterId);
  const days = dates.map((date) => {
    const off = new Set<string>();
    for (const u of members) {
      if (isOffOnDate(u.id, date, leaves, schedules)) off.add(u.id);
    }
    for (const x of extraOff) {
      if (x.dates.includes(date) && members.some((u) => u.id === x.userId)) off.add(x.userId);
    }
    if (requesterIsMember) off.add(requesterId);
    const onDuty = headcount - off.size;
    return { date, onDuty, short: onDuty < minOnDuty };
  });
  return {
    state: days.some((d) => d.short) ? 'short' : 'ok',
    headcount,
    required: minOnDuty,
    days,
  };
};

/** 收件匣的一張待審單（請假或排休）；D 的批次與 B 的人力提示共用 */
export interface StaffingItem {
  key: string; // 'leave:<id>' | 'schedule:<id>'
  kind: 'leave' | 'schedule';
  ownerId: string;
  /** 單上記錄的部門（取不到申請人現況部門時才用） */
  deptId: string;
  leave?: LeaveRequest;
  schedule?: ScheduleRequest;
}

export interface StaffingContext {
  /** 名單；拿不到名單的人（沒有 /api/users 權限）傳空陣列 → 一律 unknown */
  users: (User & { is_active?: boolean })[];
  /** 各部門的最少在職人數；沒載入／載入失敗＝沒有這個鍵或 null */
  minByDept: Record<string, number | null | undefined>;
  leaves: LeaveRequest[];
  schedules: ScheduleRequest[];
}

/** 申請人部門：優先用 users 現況，取不到再用單上的 department_id；都空回 '' */
export const requesterDept = (
  ownerId: string,
  fallbackDept: string,
  users: { id: string; department: string }[]
): string => users.find((u) => u.id === ownerId)?.department || fallbackDept || '';

export const evaluateStaffingItem = (
  item: StaffingItem,
  ctx: StaffingContext,
  extraOff: { userId: string; dates: string[] }[] = []
): StaffingResult => {
  const dept = requesterDept(item.ownerId, item.deptId, ctx.users);
  let dates: string[] | null = null;
  if (item.kind === 'leave' && item.leave) {
    dates = expandDateRange(item.leave.start_date, item.leave.end_date);
  } else if (item.kind === 'schedule' && item.schedule) {
    dates = scheduleDateList(item.schedule);
  }
  return evaluateApproval({
    members: dept ? ctx.users.filter((u) => u.department === dept) : [],
    minOnDuty: dept ? ctx.minByDept[dept] : undefined,
    leaves: ctx.leaves,
    schedules: ctx.schedules,
    requesterId: item.ownerId,
    dates: dates || [],
    extraOff,
  });
};

/** 審核卡片「批准後人力」那一行的文字（不能只靠顏色表達） */
export const formatStaffingHint = (r: StaffingResult): string => {
  if (r.state === 'ok') return '批准後人力足夠';
  if (r.state === 'unmeasurable') {
    return `本部門 ${r.headcount} 人、規則要求最少 ${r.required} 人，無法計算名額`;
  }
  if (r.state === 'short') {
    const shortDays = r.days.filter((d) => d.short);
    const least = Math.min(...shortDays.map((d) => d.onDuty));
    const when =
      shortDays.length > 3
        ? `${shortDays
            .slice(0, 3)
            .map((d) => formatMd(d.date))
            .join('、')} 等 ${shortDays.length} 天`
        : shortDays.map((d) => formatMd(d.date)).join('、');
    return `批准後 ${when} 只剩 ${least} 人（需 ${r.required} 人）`;
  }
  return '無法計算人力';
};

// ---------------------------------------------------------------------------
// D：批次批准（寧可少批不可多批）
// ---------------------------------------------------------------------------

const createdAtOf = (it: StaffingItem): string =>
  (it.kind === 'leave' ? it.leave?.created_at : it.schedule?.submitted_at) || '';

/**
 * 挑出可以批次批准的單。資格（全部成立才收）：
 *  - 待審且沒有疑問：請假只收 PENDING（CONFLICT 與 has_conflict=1 不收）、排休只收 PENDING 且 has_conflict≠1
 *  - 審核者本人有權審（canReviewItem）、不是自己的單（含老闆自審）
 *  - 該單的 evaluateStaffingItem 結果為 ok（short／unmeasurable／unknown 一律不收）
 * 由舊到新逐張評估；每收一張，就把它的日子當成已休（extraOff）再算下一張，
 * 避免各自足夠、合起來不足。累計對全域生效，但 evaluateApproval 只看申請人部門的成員，
 * 所以等同以部門為單位各自累計。
 */
export const pickBatchApprovable = (
  items: StaffingItem[],
  ctx: StaffingContext,
  opts: { currentUserId: string; canReviewItem: (ownerId: string) => boolean }
): StaffingItem[] => {
  const eligible = items.filter((it) => {
    if (it.ownerId === opts.currentUserId) return false;
    if (!opts.canReviewItem(it.ownerId)) return false;
    if (it.kind === 'leave') {
      return !!it.leave && it.leave.status === 'PENDING' && it.leave.has_conflict !== 1;
    }
    return !!it.schedule && it.schedule.status === 'PENDING' && it.schedule.has_conflict !== 1;
  });
  eligible.sort(
    (a, b) => createdAtOf(a).localeCompare(createdAtOf(b)) || a.key.localeCompare(b.key)
  );
  const picked: StaffingItem[] = [];
  const extraOff: { userId: string; dates: string[] }[] = [];
  for (const it of eligible) {
    const r = evaluateStaffingItem(it, ctx, extraOff);
    if (r.state !== 'ok') continue;
    picked.push(it);
    extraOff.push({ userId: it.ownerId, dates: r.days.map((d) => d.date) });
  }
  return picked;
};

// ---------------------------------------------------------------------------
// 終審修正：規則載入的上限與批次錯誤分類
// ---------------------------------------------------------------------------

/** 一次進頁（或一次批次重抓）最多抓幾個部門的規則；超過的部門維持 unknown */
export const RULE_LOAD_LIMIT = 15;
/** 規則請求同時最多幾個 */
export const RULE_LOAD_CONCURRENCY = 2;

/**
 * 決定要抓哪些部門的規則：待審單由舊到新，依「第一次出現」的順序取部門；
 * 略過已嘗試過（含已載入、抓失敗）的部門與空部門；最多 limit 個。
 */
export const pickRuleDeptsToLoad = (
  items: StaffingItem[],
  attempted: ReadonlySet<string>,
  users: { id: string; department: string }[],
  limit: number = RULE_LOAD_LIMIT
): string[] => {
  const sorted = [...items].sort(
    (a, b) => createdAtOf(a).localeCompare(createdAtOf(b)) || a.key.localeCompare(b.key)
  );
  const out: string[] = [];
  const seen = new Set<string>();
  for (const it of sorted) {
    if (out.length >= limit) break;
    const d = requesterDept(it.ownerId, it.deptId, users);
    if (!d || seen.has(d) || attempted.has(d)) continue;
    seen.add(d);
    out.push(d);
  }
  return out;
};

/**
 * 有上限的規則載入佇列：同時最多 concurrency 個請求；任何一個失敗（fetchRule 回 null 或丟例外，含 429）
 * 就不再開始新的請求（已在飛的跑完），不重試。每個結果用 onResult(dept, 值或 null) 回報。
 */
export const loadRulesLimited = async (
  depts: string[],
  fetchRule: (dept: string) => Promise<number | null>,
  onResult: (dept: string, value: number | null) => void,
  concurrency: number = RULE_LOAD_CONCURRENCY
): Promise<void> => {
  let next = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && next < depts.length) {
      const dept = depts[next++];
      let value: number | null = null;
      try {
        value = await fetchRule(dept);
      } catch {
        value = null;
      }
      if (typeof value !== 'number') {
        stopped = true;
        value = null;
      }
      onResult(dept, value);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
};

/**
 * 批次批准時某張單失敗：算「略過（已被處理）」還是「停止」。
 * 409／404＝已被處理或已撤回；請假已非待審回 400「無法再次操作」；排休已非待審回 400「只能審核待審的排班」。
 * 其他（403、500、網路、其他 400 如驗證或權限訊息）一律停止。
 */
export const classifyBatchApproveError = (
  kind: 'leave' | 'schedule',
  status: number | undefined,
  message: string | undefined
): 'skip' | 'stop' => {
  if (status === 409 || status === 404) return 'skip';
  const msg = String(message || '');
  if (status === 400) {
    if (kind === 'leave' && /無法再次操作/.test(msg)) return 'skip';
    if (kind === 'schedule' && /只能審核待審的排班/.test(msg)) return 'skip';
  }
  return 'stop';
};
