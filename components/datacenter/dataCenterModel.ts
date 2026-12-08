/**
 * 部門數據中心的純函式（計畫 4.1）：零 React、不 import services/api.ts。
 * 快選與預設區間、中文標籤、欄位定義（桌面表頭、手機卡片、匯出共用同一份）、摘要、匯出資料組裝、績效月份工具。
 * 一律用營業日（UTC+8），不看瀏覽器時區。
 */
import {
  bizToday,
  addDaysStr,
  datePresetRange,
  isValidDateStr,
  rangeDays,
  exportButtonLabel,
} from '../attendance/attendanceModel';

export { exportButtonLabel };

export const DASH = '—';
export const RANGE_CAP = 2000;
export const MAX_DAYS = 366;
export const MAX_MONTHS = 24;

export type DcTab = 'REPORTS' | 'TASKS' | 'FINANCE' | 'PERFORMANCE';

export const TAB_LABEL: Record<DcTab, string> = {
  REPORTS: '工作報表中心',
  TASKS: '任務概況',
  FINANCE: '公費收支',
  PERFORMANCE: '績效考核',
};

// ---------------------------------------------------------------------------
// 後端回應的列（駝峰；欄位清單見 docs/superpowers/plans/2026-12-08-datacenter-api.md）
// ---------------------------------------------------------------------------

export interface RangeResult<T> {
  items: T[];
  total: number;
  truncated: boolean;
  unparsedCount?: number;
}

export interface WorkLogRow {
  id: string;
  userId?: string;
  userName: string | null;
  userIsActive?: boolean;
  departmentId?: string | null;
  departmentName: string | null;
  date: string | null;
  todayTasks?: string | null;
  tomorrowTasks?: string | null;
  notes?: string | null;
  imageCount?: number | null;
  createdAt?: string;
  updatedAt?: string | null;
}

export interface TaskRow {
  id: string;
  title: string;
  description?: string | null;
  urgency?: string;
  status?: string;
  progress?: number | string | null;
  isArchived?: boolean;
  bizDate: string | null;
  deadlineBizDate: string | null;
  isOverdue: boolean;
  ownerName: string | null;
  departmentName: string | null;
}

export interface FinanceRow {
  id: string;
  type: string;
  amount: number | string | null;
  category?: string | null;
  description?: string | null;
  date: string;
  status?: string;
  scope?: string;
  userName: string | null;
  recordedByName: string | null;
  departmentName: string | null;
  settled: boolean;
}

export interface PerfRow {
  id: string;
  period: string;
  targetUserId?: string;
  targetUserName: string | null;
  targetDepartmentName: string | null;
  targetIsActive?: boolean;
  reviewerName: string | null;
  metrics?: { taskCompletionRate?: number; sopCompletionRate?: number; attendanceRate?: number };
  ratingWorkAttitude?: number;
  ratingProfessionalism?: number;
  ratingTeamwork?: number;
  totalScore?: number | string | null;
  grade?: string;
  status?: string;
  managerComment?: string | null;
}

// ---------------------------------------------------------------------------
// 數字、金額、名稱
// ---------------------------------------------------------------------------

/** 一律 Number()，NaN／null／undefined 當 0 */
export function num(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : 0;
  return Number.isFinite(n) ? n : 0;
}

/** 千分位（不依賴執行環境的語系）；整數不帶小數，其他最多 2 位 */
export function fmtNum(v: unknown): string {
  const n = num(v);
  const neg = n < 0;
  const abs = Math.abs(n);
  const fixed = Number.isInteger(abs) ? String(abs) : String(Math.round(abs * 100) / 100);
  const [i, d] = fixed.split('.');
  const withComma = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}${withComma}${d ? `.${d}` : ''}`;
}

export const fmtMoney = (v: unknown): string => {
  const n = num(v);
  return n < 0 ? `-$${fmtNum(-n)}` : `$${fmtNum(n)}`;
};
export const fmtPct = (v: unknown): string => `${fmtNum(v)}%`;

/** 文字欄：空值顯示「—」 */
export function text(v: unknown): string {
  if (v === null || v === undefined) return DASH;
  const s = String(v).trim();
  return s === '' || s === 'undefined' || s === 'null' || s === 'NaN' ? DASH : s;
}

/** userName 為 null →「已刪除的使用者」；isActive 為 false → 名字後加「（已停用）」 */
export function displayName(name: string | null | undefined, isActive?: boolean): string {
  if (name === null || name === undefined || name === '') return '已刪除的使用者';
  return isActive === false ? `${name}（已停用）` : name;
}

// ---------------------------------------------------------------------------
// 中文標籤與色調（未知值原樣顯示、不留白）
// ---------------------------------------------------------------------------

export const CHIP = {
  red: 'bg-red-100 text-red-800',
  amber: 'bg-amber-100 text-amber-800',
  green: 'bg-green-100 text-green-800',
  slate: 'bg-slate-100 text-slate-800',
  blue: 'bg-blue-100 text-blue-800',
  orange: 'bg-orange-100 text-orange-800',
  purple: 'bg-purple-100 text-purple-800',
};

export type TaskGroup = 'open' | 'doing' | 'done' | 'cancelled' | 'other';

const TASK_STATUS: Record<string, { label: string; group: TaskGroup; chip: string }> = {
  待接取: { label: '待接取', group: 'open', chip: CHIP.slate },
  Open: { label: '待接取', group: 'open', chip: CHIP.slate },
  已指派: { label: '已指派', group: 'open', chip: CHIP.blue },
  Assigned: { label: '已指派', group: 'open', chip: CHIP.blue },
  進行中: { label: '進行中', group: 'doing', chip: CHIP.amber },
  'In Progress': { label: '進行中', group: 'doing', chip: CHIP.amber },
  已完成: { label: '已完成', group: 'done', chip: CHIP.green },
  Completed: { label: '已完成', group: 'done', chip: CHIP.green },
  已取消: { label: '已取消', group: 'cancelled', chip: CHIP.slate },
  Cancelled: { label: '已取消', group: 'cancelled', chip: CHIP.slate },
};

export function taskStatus(s: unknown): { label: string; group: TaskGroup; chip: string } {
  const hit = typeof s === 'string' ? TASK_STATUS[s] : undefined;
  if (hit) return hit;
  return { label: text(s), group: 'other', chip: CHIP.slate };
}

const URGENCY: Record<string, { label: string; chip: string }> = {
  low: { label: '低', chip: CHIP.slate },
  低: { label: '低', chip: CHIP.slate },
  Low: { label: '低', chip: CHIP.slate },
  medium: { label: '中', chip: CHIP.blue },
  中: { label: '中', chip: CHIP.blue },
  Medium: { label: '中', chip: CHIP.blue },
  high: { label: '高', chip: CHIP.orange },
  高: { label: '高', chip: CHIP.orange },
  High: { label: '高', chip: CHIP.orange },
  urgent: { label: '緊急', chip: CHIP.red },
  緊急: { label: '緊急', chip: CHIP.red },
  Critical: { label: '緊急', chip: CHIP.red },
};

export function urgencyLabel(u: unknown): { label: string; chip: string } {
  const hit = typeof u === 'string' ? URGENCY[u] : undefined;
  return hit || { label: text(u), chip: CHIP.slate };
}

export function perfStatus(s: unknown): { label: string; chip: string } {
  if (s === 'PUBLISHED') return { label: '已發布', chip: CHIP.green };
  if (s === 'DRAFT') return { label: '草稿', chip: CHIP.amber };
  return { label: text(s), chip: CHIP.slate };
}

const GRADE_CHIP: Record<string, string> = {
  S: CHIP.purple,
  A: CHIP.green,
  B: CHIP.blue,
  C: CHIP.amber,
  D: CHIP.red,
};
export const gradeChip = (g: unknown): string =>
  (typeof g === 'string' && GRADE_CHIP[g]) || CHIP.slate;

export function financeStatus(settled: boolean): { label: string; chip: string } {
  return settled ? { label: '已入帳', chip: CHIP.green } : { label: '待確認', chip: CHIP.amber };
}

export function financeTypeLabel(t: unknown): string {
  if (t === 'INCOME') return '收入';
  if (t === 'EXPENSE') return '支出';
  return text(t);
}

// ---------------------------------------------------------------------------
// 日期與月份：快選、預設區間、驗證
// ---------------------------------------------------------------------------

export type DcPresetKey = 'today' | 'last7' | 'last30' | 'month' | 'lastMonth';

export const DC_PRESETS: { key: DcPresetKey; label: string }[] = [
  { key: 'today', label: '今天' },
  { key: 'last7', label: '近 7 天' },
  { key: 'last30', label: '近 30 天' },
  { key: 'month', label: '本月' },
  { key: 'lastMonth', label: '上個月' },
];

/** 與出勤重疊的直接呼叫 datePresetRange；「近 30 天」＝今天往前 29 天到今天 */
export function dcPresetRange(
  key: DcPresetKey,
  nowMs: number = Date.now()
): { from: string; to: string } {
  if (key === 'last30') {
    const today = bizToday(nowMs);
    return { from: addDaysStr(today, -29), to: today };
  }
  return datePresetRange(key, nowMs);
}

/** 空狀態的「放寬條件」：只會擴大或換一段，不會縮小；已經夠寬就回 null（畫面只留重新整理） */
export type WidenPlan =
  | { label: string; range: { from: string; to: string } }
  | { label: string; range: { periodFrom: string; periodTo: string } };

export function widenPlan(
  tab: DcTab,
  cur: { from: string; to: string; periodFrom: string; periodTo: string },
  nowMs: number = Date.now()
): WidenPlan | null {
  if (tab === 'PERFORMANCE') {
    const n = monthsBetween(cur.periodFrom, cur.periodTo);
    if (n < 3) return { label: '改看近三個月', range: perfPresetRange('last3', nowMs) };
    if (n < 12) {
      const now = monthOf(nowMs);
      return { label: '改看近 12 個月', range: { periodFrom: addMonths(now, -11), periodTo: now } };
    }
    return null;
  }
  const d = rangeDays(cur.from, cur.to) ?? 0;
  const today = bizToday(nowMs);
  if (d < 30) return { label: '改看近 30 天', range: dcPresetRange('last30', nowMs) };
  if (d < 90) return { label: '改看近 90 天', range: { from: addDaysStr(today, -89), to: today } };
  return null;
}

/** 非出勤分頁的匯出鈕文字（出勤沿用它自己的「列」） */
export function dcExportLabel(count: number, filtered: boolean): string {
  return filtered ? `匯出篩選後 ${count} 筆` : `匯出 ${count} 筆`;
}

/** 範圍說明：起迄相同就只寫一個 */
export function rangeText(a: string, b: string): string {
  return a === b ? a : `${a} 到 ${b}`;
}

/** 預設區間：今天（UTC+8）往前 30 天到今天，共 31 天 */
export function defaultRange(nowMs: number = Date.now()): { from: string; to: string } {
  const today = bizToday(nowMs);
  return { from: addDaysStr(today, -30), to: today };
}

/** 區間不合法回中文提示，合法回 null（不合法時不查詢） */
export function validateRange(from: string, to: string): string | null {
  if (!isValidDateStr(from) || !isValidDateStr(to)) return '請選擇完整的起訖日期';
  if (from > to) return '起始日期不能晚於結束日期，請調整';
  const d = rangeDays(from, to);
  if (d !== null && d > MAX_DAYS) return `日期區間最長 ${MAX_DAYS} 天，請縮短`;
  return null;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isValidMonth = (s: unknown): boolean => typeof s === 'string' && MONTH_RE.test(s);

export function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm) + 1;
}

export function validateMonths(from: string, to: string): string | null {
  if (!isValidMonth(from) || !isValidMonth(to)) return '請選擇完整的起訖月份';
  if (from > to) return '起始月份不能晚於結束月份，請調整';
  if (monthsBetween(from, to) > MAX_MONTHS) return `月份區間最長 ${MAX_MONTHS} 個月，請縮短`;
  return null;
}

export const monthOf = (nowMs: number = Date.now()): string => bizToday(nowMs).slice(0, 7);

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

export type PerfPresetKey = 'this' | 'last' | 'last3';
export const PERF_PRESETS: { key: PerfPresetKey; label: string }[] = [
  { key: 'this', label: '本月' },
  { key: 'last', label: '上個月' },
  { key: 'last3', label: '近三個月' },
];

export function perfPresetRange(
  key: PerfPresetKey,
  nowMs: number = Date.now()
): { periodFrom: string; periodTo: string } {
  const cur = monthOf(nowMs);
  if (key === 'this') return { periodFrom: cur, periodTo: cur };
  if (key === 'last') {
    const p = addMonths(cur, -1);
    return { periodFrom: p, periodTo: p };
  }
  return { periodFrom: addMonths(cur, -2), periodTo: cur };
}

// ---------------------------------------------------------------------------
// 欄位定義：桌面表頭、手機卡片、匯出共用同一份
// ---------------------------------------------------------------------------

export interface Column<T> {
  key: string;
  title: string;
  /** 原始值（匯出用；數字保持數字） */
  get: (r: T) => string | number;
  /** 畫面上的格式化文字；沒有就直接顯示 get 的結果 */
  fmt?: (v: string | number, r: T) => string;
  align?: 'left' | 'right';
  /** 長文字：可點開展開 */
  long?: boolean;
  /** 籤的色調 class（有就用籤的樣子顯示） */
  chip?: (r: T) => string | undefined;
  /** 進度條（get 回 0–100） */
  bar?: boolean;
  /** 正負色（金額） */
  signed?: boolean;
  /** 第一個識別欄：桌面表格橫向捲動時固定在左邊 */
  sticky?: boolean;
}

export function cellText<T>(c: Column<T>, r: T): string {
  const v = c.get(r);
  const out = c.fmt ? c.fmt(v, r) : String(v);
  return out === '' ? DASH : out;
}

export const REPORT_COLUMNS: Column<WorkLogRow>[] = [
  { key: 'date', title: '日期', get: (r) => text(r.date) },
  { key: 'name', title: '姓名', get: (r) => displayName(r.userName, r.userIsActive), sticky: true },
  { key: 'dept', title: '部門', get: (r) => text(r.departmentName) },
  { key: 'today', title: '今日工作', get: (r) => text(r.todayTasks), long: true },
  { key: 'tomorrow', title: '明日計畫', get: (r) => text(r.tomorrowTasks), long: true },
  {
    key: 'images',
    title: '附圖',
    get: (r) => num(r.imageCount),
    fmt: (v) => (num(v) > 0 ? `${fmtNum(v)} 張` : DASH),
    align: 'right',
  },
  { key: 'notes', title: '備註', get: (r) => text(r.notes), long: true },
];

const isDoneGroup = (r: TaskRow) => taskStatus(r.status).group === 'done';

export const TASK_COLUMNS: Column<TaskRow>[] = [
  { key: 'date', title: '建立日', get: (r) => text(r.bizDate) },
  { key: 'title', title: '標題', get: (r) => text(r.title), long: true, sticky: true },
  { key: 'owner', title: '負責人', get: (r) => text(r.ownerName) },
  {
    key: 'status',
    title: '狀態',
    get: (r) => taskStatus(r.status).label,
    chip: (r) => taskStatus(r.status).chip,
  },
  {
    key: 'progress',
    title: '進度',
    get: (r) => Math.min(100, Math.max(0, num(r.progress))),
    fmt: (v) => `${fmtNum(v)}%`,
    bar: true,
    align: 'right',
  },
  { key: 'deadline', title: '期限', get: (r) => text(r.deadlineBizDate) },
  {
    key: 'overdue',
    title: '逾期',
    get: (r) => (r.isOverdue ? '已逾期' : DASH),
    chip: (r) => (r.isOverdue ? CHIP.red : undefined),
  },
  { key: 'dept', title: '部門', get: (r) => text(r.departmentName) },
  {
    key: 'urgency',
    title: '優先級',
    get: (r) => urgencyLabel(r.urgency).label,
    chip: (r) => urgencyLabel(r.urgency).chip,
  },
  { key: 'archived', title: '封存', get: (r) => (r.isArchived ? '已封存' : DASH) },
  { key: 'desc', title: '任務說明', get: (r) => text(r.description), long: true },
];

export const FINANCE_COLUMNS: Column<FinanceRow>[] = [
  { key: 'date', title: '日期', get: (r) => text(r.date) },
  {
    key: 'type',
    title: '類型',
    get: (r) => financeTypeLabel(r.type),
    chip: (r) => (r.type === 'INCOME' ? CHIP.green : CHIP.orange),
  },
  {
    key: 'amount',
    title: '金額',
    // 支出為負數：畫面與匯出都帶正負號，和摘要卡同一種寫法（-$800）
    get: (r) => (r.type === 'EXPENSE' ? -num(r.amount) : num(r.amount)),
    fmt: (v) => fmtMoney(v),
    align: 'right',
    signed: true,
  },
  { key: 'category', title: '類別', get: (r) => text(r.category) },
  { key: 'desc', title: '說明', get: (r) => text(r.description), long: true },
  {
    key: 'owner',
    title: '歸屬',
    get: (r) => (r.scope === 'PERSONAL' ? `個人：${displayName(r.userName)}` : '部門公費'),
  },
  { key: 'dept', title: '部門', get: (r) => text(r.departmentName) },
  {
    key: 'status',
    title: '狀態',
    get: (r) => financeStatus(r.settled).label,
    chip: (r) => financeStatus(r.settled).chip,
  },
];

const metric = (r: PerfRow, k: 'taskCompletionRate' | 'sopCompletionRate' | 'attendanceRate') =>
  num(r.metrics?.[k]);

export const PERF_COLUMNS: Column<PerfRow>[] = [
  { key: 'period', title: '月份', get: (r) => text(r.period) },
  {
    key: 'name',
    title: '姓名',
    get: (r) => displayName(r.targetUserName, r.targetIsActive),
    sticky: true,
  },
  { key: 'dept', title: '部門', get: (r) => text(r.targetDepartmentName) },
  {
    key: 'score',
    title: '總分',
    get: (r) => num(r.totalScore),
    fmt: (v) => fmtNum(v),
    align: 'right',
  },
  { key: 'grade', title: '評級', get: (r) => text(r.grade), chip: (r) => gradeChip(r.grade) },
  {
    key: 'status',
    title: '狀態',
    get: (r) => perfStatus(r.status).label,
    chip: (r) => perfStatus(r.status).chip,
  },
  {
    key: 'task',
    title: '任務達成率',
    get: (r) => metric(r, 'taskCompletionRate'),
    fmt: (v) => fmtPct(v),
    align: 'right',
  },
  {
    key: 'sop',
    title: 'SOP 執行率',
    get: (r) => metric(r, 'sopCompletionRate'),
    fmt: (v) => fmtPct(v),
    align: 'right',
  },
  {
    key: 'att',
    title: '出勤率',
    get: (r) => metric(r, 'attendanceRate'),
    fmt: (v) => fmtPct(v),
    align: 'right',
  },
  {
    key: 'r1',
    title: '工作態度',
    get: (r) => num(r.ratingWorkAttitude),
    fmt: (v) => `${fmtNum(v)} 分`,
    align: 'right',
  },
  {
    key: 'r2',
    title: '專業能力',
    get: (r) => num(r.ratingProfessionalism),
    fmt: (v) => `${fmtNum(v)} 分`,
    align: 'right',
  },
  {
    key: 'r3',
    title: '團隊合作',
    get: (r) => num(r.ratingTeamwork),
    fmt: (v) => `${fmtNum(v)} 分`,
    align: 'right',
  },
  { key: 'reviewer', title: '評核人', get: (r) => text(r.reviewerName) },
  { key: 'comment', title: '主管評語', get: (r) => text(r.managerComment), long: true },
];

export function columnsFor(tab: DcTab): Column<any>[] {
  switch (tab) {
    case 'REPORTS':
      return REPORT_COLUMNS;
    case 'TASKS':
      return TASK_COLUMNS;
    case 'FINANCE':
      return FINANCE_COLUMNS;
    default:
      return PERF_COLUMNS;
  }
}

// ---------------------------------------------------------------------------
// 摘要（乙4）：一律由「目前已載入、套用摘要卡篩選之前」的同一份資料算出
// ---------------------------------------------------------------------------

export interface SummaryCard {
  id: string;
  label: string;
  value: string;
  /** 次要數字（label／value 文字） */
  subs?: { label: string; value: string }[];
  note?: string;
  tone: string;
  /** 可點（點了篩選表格） */
  clickable: boolean;
  /** 這張卡篩選出幾列（0 時不可點） */
  count?: number;
}

export interface ReportTotals {
  count: number;
  writers: number; // 不重複的填寫人
  withImages: number;
  avgPerWriter: number | null; // 一位小數；沒有填寫人為 null
}
export function reportTotals(items: WorkLogRow[]): ReportTotals {
  const people = new Set<string>();
  let withImages = 0;
  for (const r of items) {
    people.add(r.userId ? String(r.userId) : `name:${r.userName ?? ''}`);
    if (num(r.imageCount) > 0) withImages += 1;
  }
  const writers = people.size;
  return {
    count: items.length,
    writers,
    withImages,
    avgPerWriter: writers ? Math.round((items.length / writers) * 10) / 10 : null,
  };
}

export interface TaskTotals {
  total: number;
  active: number; // 未完成（待接取、已指派、進行中）
  done: number;
  overdue: number;
  cancelled: number;
  other: number;
  /** 已完成 ÷（總數 − 已取消）；分母為 0 回 null */
  completionRate: number | null;
}
export function taskTotals(items: TaskRow[]): TaskTotals {
  const t: TaskTotals = {
    total: items.length,
    active: 0,
    done: 0,
    overdue: 0,
    cancelled: 0,
    other: 0,
    completionRate: null,
  };
  for (const r of items) {
    const g = taskStatus(r.status).group;
    if (g === 'open' || g === 'doing') t.active += 1;
    else if (g === 'done') t.done += 1;
    else if (g === 'cancelled') t.cancelled += 1;
    else t.other += 1;
    if (r.isOverdue) t.overdue += 1;
  }
  const denom = t.total - t.cancelled;
  t.completionRate = denom > 0 ? Math.round((t.done / denom) * 100) : null;
  return t;
}

export interface FinanceTotals {
  settled: { income: number; expense: number; net: number; count: number };
  pending: { income: number; expense: number; count: number };
}
export function financeTotals(items: FinanceRow[]): FinanceTotals {
  const t: FinanceTotals = {
    settled: { income: 0, expense: 0, net: 0, count: 0 },
    pending: { income: 0, expense: 0, count: 0 },
  };
  for (const r of items) {
    const a = num(r.amount);
    const g = r.settled ? t.settled : t.pending;
    g.count += 1;
    if (r.type === 'INCOME') g.income += a;
    else if (r.type === 'EXPENSE') g.expense += a;
  }
  t.settled.net = t.settled.income - t.settled.expense;
  return t; // 待確認不併入已入帳
}

export interface PerfTotals {
  count: number;
  avg: number | null;
  high: number; // S + A
  low: number; // C + D
  draft: number;
}
export function perfTotals(items: PerfRow[]): PerfTotals {
  let sum = 0;
  let high = 0;
  let low = 0;
  let draft = 0;
  for (const r of items) {
    sum += num(r.totalScore);
    if (r.grade === 'S' || r.grade === 'A') high += 1;
    if (r.grade === 'C' || r.grade === 'D') low += 1;
    if (r.status === 'DRAFT') draft += 1;
  }
  return {
    count: items.length,
    avg: items.length ? Math.round((sum / items.length) * 10) / 10 : null,
    high,
    low,
    draft,
  };
}

export function summaryCards(tab: DcTab, items: any[]): SummaryCard[] {
  if (tab === 'REPORTS') {
    const t = reportTotals(items);
    return [
      {
        id: 'count',
        label: '篇數',
        value: `${fmtNum(t.count)} 篇`,
        tone: 'text-slate-700',
        clickable: false,
      },
      {
        id: 'writers',
        label: '填寫人數',
        value: `${fmtNum(t.writers)} 人`,
        tone: 'text-slate-700',
        clickable: false,
      },
      {
        id: 'withImg',
        label: '有附圖',
        value: `${fmtNum(t.withImages)} 篇`,
        tone: 'text-blue-700',
        clickable: true,
        count: t.withImages,
      },
      {
        id: 'avg',
        label: '平均每人篇數',
        value: t.avgPerWriter === null ? DASH : t.avgPerWriter.toFixed(1),
        tone: 'text-emerald-700',
        clickable: false,
      },
    ];
  }
  if (tab === 'TASKS') {
    const t = taskTotals(items);
    const extra = [t.cancelled ? `已取消 ${t.cancelled}` : '', t.other ? `其他 ${t.other}` : '']
      .filter(Boolean)
      .join('、');
    return [
      {
        id: 'total',
        label: '任務總數',
        value: `${fmtNum(t.total)} 件`,
        tone: 'text-slate-700',
        clickable: true,
        count: t.total,
        note: extra || undefined,
      },
      {
        id: 'active',
        label: '未完成',
        value: `${fmtNum(t.active)} 件`,
        tone: 'text-amber-700',
        clickable: true,
        count: t.active,
        note: '含待接取、已指派',
      },
      {
        id: 'done',
        label: '已完成',
        value: `${fmtNum(t.done)} 件`,
        tone: 'text-emerald-700',
        clickable: true,
        count: t.done,
      },
      {
        id: 'overdue',
        label: '逾期',
        value: `${fmtNum(t.overdue)} 件`,
        tone: 'text-red-700',
        clickable: true,
        count: t.overdue,
      },
      {
        id: 'rate',
        label: '完成率',
        value: t.completionRate === null ? DASH : `${t.completionRate}%`,
        tone: 'text-blue-700',
        clickable: false,
        note: '不含已取消',
      },
    ];
  }
  if (tab === 'FINANCE') {
    const t = financeTotals(items);
    return [
      {
        id: 'settled',
        label: '已入帳',
        value: fmtMoney(t.settled.net),
        note: '淨額',
        subs: [
          { label: '收入', value: fmtMoney(t.settled.income) },
          { label: '支出', value: fmtMoney(t.settled.expense) },
        ],
        tone: t.settled.net >= 0 ? 'text-emerald-700' : 'text-red-700',
        clickable: true,
        count: t.settled.count,
      },
      {
        id: 'pending',
        label: '待確認',
        value: `${fmtNum(t.pending.count)} 筆`,
        note: '尚未計入已入帳',
        subs: [
          { label: '收入', value: fmtMoney(t.pending.income) },
          { label: '支出', value: fmtMoney(t.pending.expense) },
        ],
        tone: 'text-amber-700',
        clickable: true,
        count: t.pending.count,
      },
    ];
  }
  const t = perfTotals(items);
  return [
    {
      id: 'count',
      label: '考核份數',
      value: `${fmtNum(t.count)} 份`,
      note: `共 ${new Set(items.map((r: PerfRow) => r.targetUserId)).size} 人（同人不同月各算一份）`,
      tone: 'text-slate-700',
      clickable: false,
    },
    {
      id: 'avg',
      label: '平均分',
      note: '含草稿',
      value: t.avg === null ? DASH : String(t.avg),
      tone: 'text-blue-700',
      clickable: false,
    },
    {
      id: 'high',
      label: 'S＋A 份數',
      value: `${fmtNum(t.high)} 份`,
      tone: 'text-emerald-700',
      clickable: true,
      count: t.high,
    },
    {
      id: 'low',
      label: 'C＋D 份數',
      value: `${fmtNum(t.low)} 份`,
      tone: 'text-orange-700',
      clickable: true,
      count: t.low,
    },
    {
      id: 'draft',
      label: '草稿數',
      value: `${fmtNum(t.draft)} 份`,
      tone: 'text-amber-700',
      clickable: true,
      count: t.draft,
    },
  ];
}

/** 摘要卡篩選：這一列屬不屬於被點的那張卡 */
export function matchesCard(tab: DcTab, row: any, cardId: string | null): boolean {
  if (cardId === null) return true;
  if (tab === 'REPORTS') {
    if (cardId === 'withImg') return num(row.imageCount) > 0;
    return true;
  }
  if (tab === 'TASKS') {
    const g = taskStatus(row.status).group;
    if (cardId === 'total') return true;
    if (cardId === 'active') return g === 'open' || g === 'doing';
    if (cardId === 'done') return g === 'done';
    if (cardId === 'overdue') return !!row.isOverdue;
    return true;
  }
  if (tab === 'FINANCE') {
    if (cardId === 'settled') return !!row.settled;
    if (cardId === 'pending') return !row.settled;
    return true;
  }
  if (tab === 'PERFORMANCE') {
    if (cardId === 'high') return row.grade === 'S' || row.grade === 'A';
    if (cardId === 'low') return row.grade === 'C' || row.grade === 'D';
    if (cardId === 'draft') return row.status === 'DRAFT';
  }
  return true;
}

// ---------------------------------------------------------------------------
// 匯出：純資料（不碰 window.XLSX）
// ---------------------------------------------------------------------------

export interface ExportBundle {
  filename: string;
  sheetName: string;
  headers: string[];
  rows: (string | number)[][];
  /** 合計列（接在資料列後面） */
  totals: (string | number)[][];
  /** 資料被截斷時的說明列（接在合計列後面），沒截斷為 null */
  truncatedNote: string | null;
  colWidths: number[];
  count: number;
}

/** 中文字算兩格 */
export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) w += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦]/.test(ch) ? 2 : 1;
  return w;
}

export function safeFilePart(s: string): string {
  return s.replace(/[\\/:*?"<>|]/g, '_').trim() || '未命名';
}

function totalsRows(tab: DcTab, items: any[], cols: Column<any>[]): (string | number)[][] {
  const blank = () => cols.map(() => '' as string | number);
  const at = (rows: (string | number)[][], key: string, v: string | number) => {
    const i = cols.findIndex((c) => c.key === key);
    if (i >= 0) rows[rows.length - 1][i] = v;
  };
  const rows: (string | number)[][] = [];
  const n = items.length;
  if (tab === 'REPORTS') {
    const t = reportTotals(items);
    rows.push(blank());
    rows[0][0] = `合計（${n} 筆）`;
    at(rows, 'name', `共 ${t.count} 篇、${t.writers} 人`);
  } else if (tab === 'TASKS') {
    const t = taskTotals(items);
    rows.push(blank());
    rows[0][0] = `合計（${n} 筆）`;
    at(rows, 'title', `共 ${t.total} 件；未完成 ${t.active}、已完成 ${t.done}、逾期 ${t.overdue}`);
    at(rows, 'progress', t.completionRate === null ? DASH : `完成率 ${t.completionRate}%`);
  } else if (tab === 'FINANCE') {
    const t = financeTotals(items);
    const a = blank();
    a[0] = `已入帳合計（${t.settled.count} 筆）`;
    rows.push(a);
    at(rows, 'desc', `收入 ${fmtNum(t.settled.income)}、支出 ${fmtNum(t.settled.expense)}（淨額）`);
    at(rows, 'amount', t.settled.net);
    const b = blank();
    b[0] = `待確認合計（${t.pending.count} 筆）`;
    rows.push(b);
    at(
      rows,
      'desc',
      `收入 ${fmtNum(t.pending.income)}、支出 ${fmtNum(t.pending.expense)}（共 ${t.pending.count} 筆，不計入已入帳）`
    );
  } else {
    const t = perfTotals(items);
    rows.push(blank());
    rows[0][0] = `合計（${n} 筆）`;
    at(rows, 'name', `共 ${t.count} 份`);
    at(rows, 'score', t.avg === null ? DASH : t.avg);
    at(rows, 'comment', `平均分；S＋A ${t.high} 份、C＋D ${t.low} 份、草稿 ${t.draft} 份`);
  }
  return rows;
}

/** 匯出資料：items 是「目前篩選後的全部列」（不受「顯示更多」限制） */
export function buildExport(
  tab: DcTab,
  items: any[],
  opts: {
    deptName: string; // 部門名或「全公司」
    from: string; // 日期或月份
    to: string;
    truncated: boolean;
    total: number;
  }
): ExportBundle {
  const cols = columnsFor(tab);
  const headers = cols.map((c) => c.title);
  const rows = items.map((r) => cols.map((c) => c.get(r)));
  const totals = totalsRows(tab, items, cols);
  const truncatedNote = opts.truncated
    ? `資料共 ${opts.total} 筆，超過單次上限，此檔只含最新的 ${RANGE_CAP} 筆`
    : null;
  const colWidths = cols.map((c, i) => {
    let w = displayWidth(c.title);
    for (const row of [...rows, ...totals]) {
      const v = row[i];
      const s = typeof v === 'number' ? fmtNum(v) : String(v);
      w = Math.max(w, displayWidth(s));
    }
    return Math.min(50, Math.max(8, w + 2));
  });
  return {
    filename: `${safeFilePart(opts.deptName)}_${TAB_LABEL[tab]}_${opts.from}_${opts.to}.xlsx`,
    sheetName: TAB_LABEL[tab],
    headers,
    rows,
    totals,
    truncatedNote,
    colWidths,
    count: items.length,
  };
}
