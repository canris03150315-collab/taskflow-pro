/**
 * 出勤前端「顯示用」小函式與型別（計畫 4.0、4.1）。
 *
 * 原則：狀態、遲到、待補登、一人一天一列都由後端算好，這裡只負責
 *  - 時間／日期的顯示（固定 UTC+8，不用 getHours／toLocale* 這類受本機時區影響的 API）
 *  - 標籤、顏色、排序
 *  - 補登面板的即時「本班 X 小時 Y 分」預覽（只顯示，不預填、不當成驗證依據，真正驗證在後端）
 *
 * 與後端 backend/dist/utils/attendance-calc.js 重疊的小函式（isValidDateStr、bizDate、
 * bizMinutesOfDay、addDaysStr、parseHm、parseStored、minutesBetween）由
 * backend/tests/attendance-model.test.js 餵同一批輸入、斷言輸出一致，防止兩邊走樣。
 *
 * 本檔刻意零 import：測試用 TypeScript 單檔轉譯來載入。
 */

// ---------------------------------------------------------------------------
// 型別（對應後端 GET /today、GET /days、GET /shift-rules 的回應）
// ---------------------------------------------------------------------------

export type RosterState = 'WORKING' | 'DONE' | 'MISSING' | 'ON_LEAVE' | 'OFF_DUTY' | 'NOT_YET';

export interface TodayRow {
  userId: string;
  name: string;
  department: string;
  state: RosterState;
  firstClockInAt: string | null;
  lastClockOutAt: string | null;
  minutes: number;
  hasRule: boolean;
  late: boolean | null;
  lateMinutes: number;
  notDue: boolean;
  overdue: boolean;
  halfLeave: boolean;
  leave: { type?: string; half?: boolean } | null;
  offDuty: boolean;
  fromPrevDay: boolean;
  openRecordId: string | null;
  missingRecordId: string | null;
  /** 目前登入者能不能處理這個人的紀錄（後端依權限算；沒帶＝舊後端，視為可以） */
  canManage?: boolean;
}

export interface PendingFix {
  recordId: string;
  userId: string;
  name: string;
  department: string;
  date: string;
  clockIn: string | null;
  clockInAt: string | null;
  canManage?: boolean;
  /** 該待補登紀錄有「等確認」的申請為 'PENDING'，否則 null；新欄位查詢失敗時整個省略 */
  requestStatus?: 'PENDING' | null;
  /** 今天與紀錄日期相差的天數；新欄位查詢失敗時省略 */
  daysAgo?: number;
}

export interface TodaySummary {
  expected: number;
  working: number;
  done: number;
  onLeave: number;
  offDuty: number;
  notYet: number;
  notDue: number;
  overdue: number;
  late: number;
  missing: number;
  missingToday: number;
}

export interface TodayResponse {
  date: string;
  nowIso: string;
  summary: TodaySummary;
  rows: TodayRow[];
  pendingFixes: PendingFix[];
  rules: Record<string, { startTime: string; graceMinutes: number }>;
  /** 標記為「不用設時間」的部門 id；範圍與 rules 相同。舊後端沒有這個欄位，視為空陣列 */
  noFixedDepartments?: string[];
  /** 登入者「可確認」的待確認補登筆數與逾期（超過 3 天）筆數；不受部門篩選影響 */
  fixReview?: { pending: number; overdue: number };
  /** 本月老闆自行補登筆數；只有 BOSS、MANAGER 看得到（其他角色沒有此欄） */
  bossSelfCount?: number;
  /** 近 14 天整天沒打卡的清單（登入者有權處理、符合部門篩選）；查詢失敗時整個欄位省略 */
  absentDays?: AbsentDay[];
}

export interface DayShift {
  id: string;
  clockIn: string | null;
  clockOut: string | null;
  minutes: number;
  open: boolean;
  pending: boolean;
  manual: boolean;
  mismatch: boolean;
  timeError: boolean;
}

export interface DayRow {
  userId: string;
  /** 使用者被刪除後紀錄還在：後端回「已刪除的使用者」，但前端仍要容忍 null */
  name: string | null;
  department: string | null;
  canManage?: boolean;
  date: string;
  firstClockIn: string | null;
  lastClockOut: string | null;
  minutes: number;
  working: boolean;
  done: boolean;
  pending: boolean;
  pendingCount: number;
  manualCount: number;
  hasManual: boolean;
  mismatch: boolean;
  timeError: boolean;
  late: boolean | null;
  lateMinutes: number;
  halfLeave: boolean;
  shifts: DayShift[];
}

export interface DaysSummary {
  attendanceDays: number;
  totalMinutes: number;
  avgMinutes: number;
  pendingCount: number;
  manualCount: number;
  lateCount: number;
}

export interface DaysResponse {
  from: string;
  to: string;
  rows: DayRow[];
  summary: DaysSummary;
  byUser: Record<string, DaysSummary>;
}

export interface ShiftRule {
  departmentId: string;
  startTime: string;
  graceMinutes: number;
  updatedBy?: string | null;
  updatedAt?: string | null;
  /** 標記為「不用設時間」（startTime 是空字串） */
  noFixedHours?: boolean;
}

// ---------------------------------------------------------------------------
// 時間（固定 UTC+8；與後端 attendance-calc.js 同一套規則）
// ---------------------------------------------------------------------------

export const TW_OFFSET_MS = 8 * 3600 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const pad2 = (n: number) => String(n).padStart(2, '0');

export function isValidDateStr(s: unknown): boolean {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function bizDate(ms: unknown): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  const d = new Date(ms + TW_OFFSET_MS);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/** 營業日的「今天」（UTC+8），與瀏覽器所在時區無關 */
export function bizToday(nowMs: number = Date.now()): string {
  return bizDate(nowMs) as string;
}

export function bizMinutesOfDay(ms: unknown): number | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  const d = new Date(ms + TW_OFFSET_MS);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

export function addDaysStr(dateStr: string, n: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export function parseHm(hhmm: unknown): number | null {
  if (typeof hhmm !== 'string') return null;
  const m = HM_RE.exec(hhmm.trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** 讀資料庫裡各種格式的時間字串 -> 絕對毫秒；沒時區一律當 +8；解析不出來回 null */
export function parseStored(value: unknown, dateFallback?: string | null): number | null {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s) return null;

  let m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(
    s
  );
  if (m) {
    const date = m[1];
    const hh = m[2];
    const mi = m[3];
    const ss = m[4] === undefined ? '00' : m[4];
    const frac = m[5] === undefined ? '' : m[5];
    const tz = m[6];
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

export function minutesBetween(inMs: unknown, outMs: unknown): number | null {
  if (typeof inMs !== 'number' || typeof outMs !== 'number') return null;
  if (!Number.isFinite(inMs) || !Number.isFinite(outMs)) return null;
  return Math.round((outMs - inMs) / 60000);
}

// ---------------------------------------------------------------------------
// 顯示
// ---------------------------------------------------------------------------

export const DASH = '—';

/** 時間字串 -> 'HH:mm'（UTC+8）；空或壞掉顯示「—」 */
export function fmtHm(value: string | null | undefined, dateFallback?: string | null): string {
  const ms = parseStored(value, dateFallback);
  const mins = bizMinutesOfDay(ms);
  if (mins === null) return DASH;
  return `${pad2(Math.floor(mins / 60))}:${pad2(mins % 60)}`;
}

/** 時間字串 -> 'MM/DD HH:mm'（UTC+8） */
export function fmtMdHm(value: string | null | undefined): string {
  const ms = parseStored(value, null);
  const d = bizDate(ms);
  if (!d || ms === null) return DASH;
  return `${d.slice(5, 7)}/${d.slice(8, 10)} ${fmtHm(value)}`;
}

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

/** 整天沒打卡時，員工回覆「不是漏打」的原因 */
export type AbsenceReply = 'LEAVE' | 'OFF' | 'OTHER';

export const ABSENCE_REPLY_LABEL: Record<AbsenceReply, string> = {
  LEAVE: '那天請假',
  OFF: '那天沒有班',
  OTHER: '其他',
};

/** 主管端「整天沒打卡」清單的一列（後端 GET /today 的 absentDays） */
export interface AbsentDay {
  userId: string;
  name: string | null;
  /** 部門 id */
  department: string | null;
  date: string;
  daysAgo: number;
  status: 'WAITING' | 'REJECTED' | 'REQUESTED' | 'NOT_MISSED';
  reply: AbsenceReply | null;
  note: string | null;
}

/** 橫幅標題：等員工處理（WAITING、REJECTED）與員工回報非漏打（NOT_MISSED）；REQUESTED 已在「等你確認」計數 */
export function absentBannerTitle(list: AbsentDay[] | null | undefined): string | null {
  const days = list || [];
  const n = days.filter((d) => d.status === 'WAITING' || d.status === 'REJECTED').length;
  const m = days.filter((d) => d.status === 'NOT_MISSED').length;
  if (n > 0 && m > 0) {
    return `${n} 筆整天沒打卡，等員工處理；${m} 筆員工回報非漏打（近 14 天）`;
  }
  if (n > 0) return `${n} 筆整天沒打卡，等員工處理（近 14 天）`;
  if (m > 0) return `${m} 筆員工回報非漏打（近 14 天）`;
  return null;
}

/** 清單每列的狀態文字 */
export function absentStatusText(day: AbsentDay): string {
  switch (day.status) {
    case 'WAITING':
      return day.daysAgo > 0 ? `等員工回覆（已 ${day.daysAgo} 天）` : '等員工回覆';
    case 'REJECTED':
      return '補登已退回，等員工重送';
    case 'REQUESTED':
      return '已申請補登';
    default: {
      const label = day.reply ? ABSENCE_REPLY_LABEL[day.reply] : '';
      if (day.reply === 'OTHER') return `員工回報：${label}${day.note ? `（${day.note}）` : ''}`;
      return `員工回報：${label}`;
    }
  }
}

/** '2026-12-07' -> '12/07（一）' */
export function fmtDayLabel(dateStr: string): string {
  if (!isValidDateStr(dateStr)) return dateStr;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${pad2(m)}/${pad2(d)}（${WEEKDAYS[dow]}）`;
}

/** 分鐘 -> '9h 12m'（表格用） */
export function fmtDuration(minutes: number | null | undefined): string {
  const n = Math.max(0, Math.round(Number(minutes) || 0));
  return `${Math.floor(n / 60)}h ${n % 60}m`;
}

/** 分鐘 -> '9 小時 12 分'（面板預覽、打卡成功訊息用） */
export function fmtDurationZh(minutes: number): string {
  const n = Math.max(0, Math.round(minutes));
  const h = Math.floor(n / 60);
  const m = n % 60;
  if (h === 0) return `${m} 分`;
  if (m === 0) return `${h} 小時`;
  return `${h} 小時 ${m} 分`;
}

// ---------------------------------------------------------------------------
// 今日總覽：標籤、計數卡、排序
// ---------------------------------------------------------------------------

export interface StatusLabel {
  key: string;
  label: string;
  chip: string; // 底色＋字色 class（文字一定同時存在，不只靠顏色）
}

const CHIP = {
  red: 'bg-red-100 text-red-800',
  amber: 'bg-amber-100 text-amber-800',
  green: 'bg-green-100 text-green-800',
  slate: 'bg-slate-100 text-slate-800',
  blue: 'bg-blue-100 text-blue-800',
  orange: 'bg-orange-100 text-orange-800',
  purple: 'bg-purple-100 text-purple-800',
};

/** 名單上一個人的主狀態籤（只讀後端算好的旗標） */
export function rowStatus(row: TodayRow): StatusLabel {
  switch (row.state) {
    case 'WORKING':
      return { key: 'working', label: '上班中', chip: CHIP.green };
    case 'DONE':
      return { key: 'done', label: '已下班', chip: CHIP.slate };
    case 'MISSING':
      return { key: 'missing', label: '待補登', chip: CHIP.amber };
    case 'ON_LEAVE':
      return { key: 'leave', label: '休假', chip: CHIP.blue };
    case 'OFF_DUTY':
      return { key: 'offduty', label: '排休', chip: CHIP.blue };
    default:
      if (row.overdue) return { key: 'overdue', label: '沒到', chip: CHIP.red };
      if (row.notDue) return { key: 'notdue', label: '還沒到上班時間', chip: CHIP.slate };
      return { key: 'notyet', label: '尚未打卡', chip: CHIP.slate };
  }
}

/** 名單分組（決定排序與計數卡篩選） */
export type RosterGroup = 'overdue' | 'missing' | 'late' | 'notyet' | 'working' | 'done' | 'leave';

export const GROUP_ORDER: RosterGroup[] = [
  'overdue',
  'missing',
  'late',
  'notyet',
  'working',
  'done',
  'leave',
];

export const DELETED_USER_NAME = '已刪除的使用者';

/** 顯示用姓名：null／空白（使用者已被刪除、紀錄還在）→「已刪除的使用者」 */
export function displayName(name: string | null | undefined): string {
  return name && String(name).trim() ? String(name) : DELETED_USER_NAME;
}

/** 紀錄明細的員工下拉選項（依姓名排序，容忍 null 姓名） */
export function userOptionsOf(
  rows: Array<{ userId: string; name?: string | null }>
): Array<[string, string]> {
  const m = new Map<string, string>();
  for (const r of rows) m.set(r.userId, displayName(r.name));
  return Array.from(m.entries()).sort((a, b) => a[1].localeCompare(b[1], 'zh-Hant'));
}

/** 補登／刪除鈕要不要顯示：後端明說 canManage=false 就不顯示；自己的紀錄（blockedUserId）也不顯示 */
export function canManageRow(
  row: { userId: string; canManage?: boolean },
  blockedUserId?: string
): boolean {
  if (blockedUserId && row.userId === blockedUserId) return false;
  return row.canManage !== false;
}

/** 不能處理自己打卡紀錄的角色（SUPERVISOR、MANAGER）回自己的 id；BOSS、EMPLOYEE 回 undefined */
export function blockedUserIdFor(user: { id: string; role: string }): string | undefined {
  return user.role === 'SUPERVISOR' || user.role === 'MANAGER' ? user.id : undefined;
}

export function rosterGroup(row: TodayRow): RosterGroup {
  if (row.state === 'ON_LEAVE' || row.state === 'OFF_DUTY') return 'leave';
  if (row.state === 'MISSING') return 'missing';
  if (row.state === 'NOT_YET') return row.overdue ? 'overdue' : 'notyet';
  if (row.late === true) return 'late';
  return row.state === 'WORKING' ? 'working' : 'done';
}

/** 沒到 → 待補登 → 遲到 → 尚未打卡 → 上班中 → 已下班 → 休假；同組內遲到久的在前、其餘依姓名 */
export function sortRoster(rows: TodayRow[]): TodayRow[] {
  return rows
    .map((row, i) => ({ row, i, g: GROUP_ORDER.indexOf(rosterGroup(row)) }))
    .sort((a, b) => {
      if (a.g !== b.g) return a.g - b.g;
      if (a.row.late === true && b.row.late === true && a.row.lateMinutes !== b.row.lateMinutes) {
        return b.row.lateMinutes - a.row.lateMinutes;
      }
      const byName = String(a.row.name || '').localeCompare(String(b.row.name || ''), 'zh-Hant');
      return byName !== 0 ? byName : a.i - b.i;
    })
    .map((x) => x.row);
}

export type CountKey = 'overdue' | 'late' | 'working' | 'done' | 'missing' | 'leave';

export interface CountCard {
  key: CountKey;
  label: string;
  tone: string; // 數字顏色
}

export const COUNT_CARDS: CountCard[] = [
  { key: 'overdue', label: '沒到', tone: 'text-red-700' },
  { key: 'late', label: '遲到', tone: 'text-orange-700' },
  { key: 'working', label: '上班中', tone: 'text-green-700' },
  { key: 'done', label: '已下班', tone: 'text-slate-700' },
  { key: 'missing', label: '待補登（30 天）', tone: 'text-amber-700' },
  { key: 'leave', label: '休假', tone: 'text-blue-700' },
];

/** 計數卡上的數字：全部取後端 summary（待補登＝近 30 天筆數） */
export function countValue(summary: TodaySummary, key: CountKey): number {
  switch (key) {
    case 'overdue':
      return summary.overdue;
    case 'late':
      return summary.late;
    case 'working':
      return summary.working;
    case 'done':
      return summary.done;
    case 'missing':
      return summary.missing;
    default:
      return summary.onLeave + summary.offDuty;
  }
}

/** 點計數卡後名單要留哪些人 */
export function matchesCount(row: TodayRow, key: CountKey): boolean {
  switch (key) {
    case 'overdue':
      return row.state === 'NOT_YET' && row.overdue;
    case 'late':
      return row.late === true;
    case 'working':
      return row.state === 'WORKING';
    case 'done':
      return row.state === 'DONE';
    case 'missing':
      return row.state === 'MISSING';
    default:
      return row.state === 'ON_LEAVE' || row.state === 'OFF_DUTY';
  }
}

/** 遲到籤文字；不判遲到（late !== true）回 null */
export function lateText(row: { late: boolean | null; lateMinutes: number }): string | null {
  if (row.late !== true) return null;
  const n = Math.max(1, Math.round(row.lateMinutes));
  if (n < 60) return `遲到 ${n} 分`;
  const h = Math.floor(n / 60);
  const m = n % 60;
  return m === 0 ? `遲到 ${h} 小時` : `遲到 ${h} 小時 ${m} 分`;
}

/** A5：明細的工時欄。待補登顯示「—」；正在上班且還沒有已完成工時顯示「上班中」，不再寫 0h 0m */
export function minutesCellText(c: {
  pending: boolean;
  working: boolean;
  minutes: number;
}): string {
  if (c.pending && c.minutes === 0) return '—';
  if (c.working && c.minutes === 0) return '上班中';
  return fmtDuration(c.minutes);
}

// ---------------------------------------------------------------------------
// 今日總覽：未設定上班時間、分組小標、名單列資訊（UX 優化 A1、A3）
// ---------------------------------------------------------------------------

type RuleRow = { hasRule: boolean; department?: string | null };

/**
 * A1：待處理的部門（名單裡 hasRule===false、且沒被標記「不用設時間」），依第一次出現的順序，
 * 帶該部門在名單裡的人數。不能用 TodayResponse.rules 反推（rules 只含已設定的部門）。
 */
export function pendingRuleDepts(
  rows: RuleRow[],
  noFixed: string[] = []
): Array<{ id: string; count: number }> {
  const skip = new Set(noFixed);
  const order: string[] = [];
  const counts = new Map<string, number>();
  for (const r of rows) {
    if (r.hasRule !== false) continue;
    const id = r.department || '';
    if (skip.has(id)) continue;
    if (!counts.has(id)) order.push(id);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  return order.map((id) => ({ id, count: counts.get(id) || 0 }));
}

/** 已標記「不用設時間」且名單裡有人的部門（依 noFixed 的順序）與人數；給名單下方的灰色小字 */
export function noFixedWithPeople(
  rows: RuleRow[],
  noFixed: string[] = []
): Array<{ id: string; count: number }> {
  const out: Array<{ id: string; count: number }> = [];
  for (const id of noFixed) {
    const count = rows.filter((r) => (r.department || '') === id).length;
    if (count > 0) out.push({ id, count });
  }
  return out;
}

export type RuleScopeState = 'HAS_TIME' | 'UNSET' | 'ALL_NO_FIXED';

/**
 * 範圍內的上班時間狀態：任一列有時間＝HAS_TIME；名單空或還有待處理部門＝UNSET；
 * 其餘（每個部門都標記了）＝ALL_NO_FIXED。計數卡、首頁小卡共用這一個判斷。
 */
export function ruleScopeState(rows: RuleRow[], noFixed: string[] = []): RuleScopeState {
  if (rows.some((r) => r.hasRule === true)) return 'HAS_TIME';
  if (rows.length === 0 || pendingRuleDepts(rows, noFixed).length > 0) return 'UNSET';
  return 'ALL_NO_FIXED';
}

/**
 * D1：主管首頁「今日出勤」小卡。範圍內沒有任何一列設定了上班時間（hasRule===true）時，
 * 沒到／遲到不能顯示 0（會誤導成「都準時」），改顯示「尚未設定上班時間」；
 * 全部部門都標記「不用設時間」時（allNoFixed）改顯示「不判遲到與沒到」。
 */
export function dashCardInfo(
  rows: RuleRow[],
  summary: { overdue: number; late: number; missing: number },
  noFixed: string[] = []
): { unset: boolean; allNoFixed: boolean; overdue: number; late: number; missing: number } {
  const unset = !rows.some((r) => r.hasRule === true);
  const allNoFixed = ruleScopeState(rows, noFixed) === 'ALL_NO_FIXED';
  return {
    unset,
    allNoFixed,
    overdue: summary.overdue,
    late: summary.late,
    missing: summary.missing,
  };
}

/**
 * A2：「目前沒有人沒到或遲到」：先去掉標記部門的列，剩下非空、每列都 hasRule===true，
 * 且沒到與遲到都是 0 時才顯示（全部都是標記部門時不顯示）。
 */
export function showAllClear(
  rows: RuleRow[],
  summary: { overdue: number; late: number },
  noFixed: string[] = []
): boolean {
  const skip = new Set(noFixed);
  const rest = rows.filter((r) => !skip.has(r.department || ''));
  return (
    rest.length > 0 &&
    rest.every((r) => r.hasRule === true) &&
    summary.overdue === 0 &&
    summary.late === 0
  );
}

const GROUP_LABEL: Record<RosterGroup, string> = {
  overdue: '沒到',
  missing: '待補登',
  late: '遲到',
  notyet: '尚未打卡',
  working: '上班中',
  done: '已下班',
  leave: '休假',
};

/** A3：分組小標，例如「沒到 2」 */
export function groupHeading(group: RosterGroup, n: number): string {
  return `${GROUP_LABEL[group]} ${n}`;
}

export type DayRule = { startTime: string; graceMinutes: number };

/** 全形空白（遲到列「上班」與「打卡」之間；用碼位寫，避免 lint 的 irregular-whitespace） */
const FULL_WIDTH_SPACE = String.fromCharCode(0x3000);

/** 分鐘（超過一天就繞回當天）-> 'HH:mm' */
function hmOfMinutes(total: number): string {
  const n = ((Math.round(total) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(n / 60))}:${pad2(n % 60)}`;
}

/** A3 沒到列：「應到 09:00（寬限到 09:10）」；寬限 0 不顯示括號；沒設定（或設定壞掉）回 null */
export function dueInfoText(
  row: { hasRule: boolean; department: string },
  rules: Record<string, DayRule> | null | undefined
): string | null {
  if (!row.hasRule) return null;
  const rule = rules ? rules[row.department] : undefined;
  const start = rule ? parseHm(rule.startTime) : null;
  if (!rule || start === null) return null;
  const base = `應到 ${hmOfMinutes(start)}`;
  const grace = Math.round(Number(rule.graceMinutes) || 0);
  return grace > 0 ? `${base}（寬限到 ${hmOfMinutes(start + grace)}）` : base;
}

/** A3 遲到列：「09:00 上班 09:42 打卡」（全形空白隔開；不寫寬限） */
export function lateInfoText(
  row: {
    hasRule: boolean;
    department: string;
    late: boolean | null;
    firstClockInAt: string | null;
  },
  rules: Record<string, DayRule> | null | undefined,
  dateFallback?: string | null
): string | null {
  if (!row.hasRule || row.late !== true) return null;
  const rule = rules ? rules[row.department] : undefined;
  const start = rule ? parseHm(rule.startTime) : null;
  if (!rule || start === null) return null;
  return `${hmOfMinutes(start)} 上班${FULL_WIDTH_SPACE}${fmtHm(row.firstClockInAt, dateFallback)} 打卡`;
}

// ---------------------------------------------------------------------------
// 補登下班面板
// ---------------------------------------------------------------------------

export type ResolvePreview =
  | { kind: 'empty' }
  | { kind: 'ok'; minutes: number }
  | { kind: 'invalid'; reason: 'not-after' | 'bad-time' };

/**
 * 面板即時預覽「本班 X 小時 Y 分」。只顯示，不當驗證：真正的檢查（16 小時、不可晚於現在…）在後端。
 * clockIn：該筆的上班時間字串；date：該筆的 date；nextDay：勾了「隔天」。
 */
/**
 * C5：整天補登可選的員工。BOSS 看得到非 BOSS 的人，MANAGER 只看得到一般員工與主管
 * （不含自己、其他經理、老闆），SUPERVISOR 只有同部門（不含自己），
 * 其他角色沒有；再依目前選的部門（'ALL' 不篩，其餘精確比對）縮小。
 */
export function manualCandidates<
  U extends { id: string; role: string; department?: string | null },
>(
  users: U[],
  viewer: { id: string; role: string; department?: string | null },
  filterDept: string
): U[] {
  const base = users.filter((u) => {
    if (viewer.role === 'BOSS') return u.role !== 'BOSS';
    if (viewer.role === 'MANAGER') return u.role !== 'BOSS' && u.role !== 'MANAGER';
    if (viewer.role === 'SUPERVISOR')
      return u.department === viewer.department && u.id !== viewer.id;
    return false;
  });
  if (!filterDept || filterDept === 'ALL') return base;
  return base.filter((u) => u.department === filterDept);
}

/** C4：補登原因快選 */
export const RESOLVE_REASON_CHIPS = ['忘記簽退', '手機沒電', '外出公務'] as const;

/** C4：這一班超過 13 小時才提醒（只提醒、不擋；太短不警告） */
export const RESOLVE_LONG_SHIFT_MINUTES = 13 * 60;
export const RESOLVE_LONG_SHIFT_MESSAGE = '這一班超過 13 小時，請確認上午／下午有沒有選對';

export function resolveLongShiftWarning(preview: {
  kind: string;
  minutes?: number;
}): string | null {
  if (preview.kind === 'ok' && (preview.minutes || 0) > RESOLVE_LONG_SHIFT_MINUTES) {
    return RESOLVE_LONG_SHIFT_MESSAGE;
  }
  return null;
}

export function previewResolve(
  clockIn: string | null | undefined,
  date: string,
  outHm: string,
  nextDay: boolean
): ResolvePreview {
  if (!outHm) return { kind: 'empty' };
  if (parseHm(outHm) === null) return { kind: 'invalid', reason: 'bad-time' };
  const inMs = parseStored(clockIn, date);
  if (inMs === null || !isValidDateStr(date)) return { kind: 'invalid', reason: 'bad-time' };
  const outDate = nextDay ? addDaysStr(date, 1) : date;
  const outMs = parseStored(`${outDate}T${outHm}:00`, null);
  const minutes = minutesBetween(inMs, outMs);
  if (minutes === null) return { kind: 'invalid', reason: 'bad-time' };
  if (minutes <= 0) return { kind: 'invalid', reason: 'not-after' };
  return { kind: 'ok', minutes };
}

// ---------------------------------------------------------------------------
// 紀錄明細（一人一天一列）
// ---------------------------------------------------------------------------

/** 「只看有問題的」：待補登、遲到、工時與時間不符、時間異常（旗標全由後端給） */
export function dayHasProblem(row: DayRow): boolean {
  return row.pending || row.late === true || row.mismatch || row.timeError;
}

/** M4：匯出鈕文字。有篩選時寫明是篩選後的列數，免得以為匯出的是全部 */
export function exportButtonLabel(count: number, filtered: boolean): string {
  return filtered ? `匯出篩選後 ${count} 列` : `匯出 ${count} 列`;
}

/** C3b：明細統計卡可點的篩選（待補登、遲到） */
export type DayCardFilter = 'pending' | 'late';

export function dayMatchesCard(row: DayRow, key: DayCardFilter | null): boolean {
  if (key === null) return true;
  return key === 'pending' ? row.pending : row.late === true;
}

/** 「只看有問題（N）」的 N：目前員工範圍內有問題的天數 */
export function problemDayCount(rows: DayRow[]): number {
  return rows.filter(dayHasProblem).length;
}

/** 一天的狀態籤（中文；待補登優先） */
export function dayStatus(row: DayRow): StatusLabel {
  if (row.pending) return { key: 'pending', label: '待補登', chip: CHIP.amber };
  if (row.working) return { key: 'working', label: '上班中', chip: CHIP.green };
  if (row.done) return { key: 'done', label: '已下班', chip: CHIP.slate };
  return { key: 'none', label: DASH, chip: CHIP.slate };
}

export const DAY_PRESET_RANGE_MAX = 93;

/** 日期區間天數（含頭尾）；任一格式錯回 null */
export function rangeDays(from: string, to: string): number | null {
  if (!isValidDateStr(from) || !isValidDateStr(to)) return null;
  const [fy, fm, fd] = from.split('-').map(Number);
  const [ty, tm, td] = to.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000) + 1;
}

// ---------------------------------------------------------------------------
// 紀錄明細：日期快選（UX 優化 C3a；一律用營業日 UTC+8，不看瀏覽器本地時區）
// ---------------------------------------------------------------------------

export type DatePresetKey = 'today' | 'last7' | 'month' | 'lastMonth';

export const DATE_PRESETS: { key: DatePresetKey; label: string }[] = [
  { key: 'today', label: '今天' },
  { key: 'last7', label: '近 7 天' },
  { key: 'month', label: '本月' },
  { key: 'lastMonth', label: '上個月' },
];

/** 快選對應的起訖日（含頭尾）。近 7 天＝今天往前 6 天到今天；本月＝本月 1 日到今天；上個月＝上月 1 日到上月最後一天 */
export function datePresetRange(
  key: DatePresetKey,
  nowMs: number = Date.now()
): { from: string; to: string } {
  const today = bizToday(nowMs);
  const monthStart = `${today.slice(0, 8)}01`;
  switch (key) {
    case 'today':
      return { from: today, to: today };
    case 'last7':
      return { from: addDaysStr(today, -6), to: today };
    case 'month':
      return { from: monthStart, to: today };
    default: {
      const lastDay = addDaysStr(monthStart, -1);
      return { from: `${lastDay.slice(0, 8)}01`, to: lastDay };
    }
  }
}

// ---------------------------------------------------------------------------
// 員工打卡小工具
// ---------------------------------------------------------------------------

export const AUTO_REFRESH_MS = 60000;
export const AUTO_REFRESH_QUIET_MS = 10000;

export interface AutoRefreshInput {
  visible: boolean;
  dialogOpen: boolean;
  lastInteractionMs: number | null;
  nowMs: number;
}

/** A6：到點時該做什麼。refresh 更新／defer 延到下一輪（剛操作過）／skip 略過（背景分頁或有視窗開著） */
export function autoRefreshDecision(
  i: AutoRefreshInput,
  quietMs: number = AUTO_REFRESH_QUIET_MS
): 'refresh' | 'defer' | 'skip' {
  if (!i.visible || i.dialogOpen) return 'skip';
  if (i.lastInteractionMs !== null && i.nowMs - i.lastInteractionMs < quietMs) {
    return 'defer';
  }
  return 'refresh';
}

/** A6：兩次回傳的內容是否相同（忽略每次都會變的 nowIso） */
export function sameBoardData(a: unknown, b: unknown): boolean {
  if (!a || !b) return false;
  const strip = (x: any) => {
    const { nowIso: _ignored, ...rest } = x;
    return JSON.stringify(rest);
  };
  return strip(a) === strip(b);
}

/** B1b：送出打卡後 8 秒顯示「網路較慢」、25 秒放棄等待（照網路失敗流程處理） */
export const SUBMIT_SLOW_MS = 8000;
export const SUBMIT_GIVEUP_MS = 25000;
export const SUBMIT_SLOW_MESSAGE = '網路較慢，仍在處理…';

export function submitStage(
  elapsedMs: number,
  slowMs: number = SUBMIT_SLOW_MS,
  giveUpMs: number = SUBMIT_GIVEUP_MS
): 'normal' | 'slow' | 'giveup' {
  if (elapsedMs >= giveUpMs) return 'giveup';
  if (elapsedMs >= slowMs) return 'slow';
  return 'normal';
}

/** B5：「上一班忘了打下班？」確認框內文。講明是哪一班（今天開始的／哪天哪時開始的）與後果 */
export function forgotPrevConfirmText(
  clockIn: string | null | undefined,
  date: string | null | undefined,
  nowMs: number = Date.now()
): string {
  const ms = parseStored(clockIn, date);
  const day = bizDate(ms);
  let which = '上一班';
  if (ms !== null && day) {
    which =
      day === bizToday(nowMs)
        ? `今天 ${fmtHm(clockIn, date)} 開始的這一班`
        : `${day.slice(5, 7)}/${day.slice(8, 10)} ${fmtHm(clockIn, date)} 開始的那一班`;
  }
  return `${which}，按下後會立刻開始新的一班，再請你補上這一班的下班時間；補登確認前，這段先不計工時。`;
}

/** 現在時間（24 小時制 HH:mm:ss，營業日 UTC+8） */
export function fmtClock24(ms: number): string {
  const d = new Date(ms + TW_OFFSET_MS);
  return `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

/** 上班中已過幾分鐘（無法解析或時鐘倒退回 0） */
export function elapsedMinutes(startMs: number | null, nowMs: number): number {
  if (startMs === null || !Number.isFinite(startMs) || !Number.isFinite(nowMs)) return 0;
  return Math.max(0, Math.floor((nowMs - startMs) / 60000));
}

/** B1a：fetch 層級的網路錯誤（沒拿到伺服器回應）。後端回的中文錯誤訊息（帶 status）不算 */
export function isNetworkError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const err = e as { message?: string; status?: number };
  if (typeof err.status === 'number') return false;
  if (e instanceof TypeError) return true;
  return /Failed to fetch|NetworkError|Load failed|Network request failed/i.test(
    String(err.message || '')
  );
}

export const NETWORK_CONFIRMED_FAILED_MESSAGE = '確認過了，這次沒有打成功，請再按一次';
export const NETWORK_CANNOT_CONFIRM_MESSAGE = '目前無法確認是否打成功，請稍後按「再試一次」';
/** 網路失敗後，錯誤訊息還在時，另外延後重抓的時間點（毫秒），接住「放棄等待之後才落地」的請求 */
export const CONFIRM_RECHECK_MS = [5000, 15000];

/**
 * 小工具把這些失敗當成「結果不確定」走網路失敗流程：沒拿到回應（isNetworkError）、
 * 回應不是 JSON（反向代理的 HTML 錯誤頁，JSON.parse 丟 SyntaxError）、或代理層錯誤碼 502／503／504／520–524。
 * 後端自己回的中文錯誤（帶 JSON）不算。
 */
export function isUncertainFailure(e: unknown): boolean {
  if (isNetworkError(e)) return true;
  if (e instanceof SyntaxError) return true;
  const st = e && typeof e === 'object' ? (e as { status?: unknown }).status : undefined;
  return (
    typeof st === 'number' && (st === 502 || st === 503 || st === 504 || (st >= 520 && st <= 524))
  );
}

/**
 * 測試用開關（window.__att*）的取值：只有開發建置（isDev）才讀，而且不得低於 minMs；
 * 不是有限數字就用預設值。正式建置一律用預設值。
 */
export function devSwitchMs(raw: unknown, def: number, isDev: boolean, minMs = 1000): number {
  if (!isDev) return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.max(minMs, n);
}

/** 補登的撤回、關閉、確認、退回沒拿到回應時，給使用者看的短句 */
export const NETWORK_RETRY_LATER_MESSAGE = '網路不穩，請稍後再試';

export const NETWORK_ERROR_MESSAGE =
  '網路不穩，這次可能沒有打成功。請先不要重複按，畫面會自動確認。';

/** 上班成功訊息：已上班打卡 08:32 */
export function clockedInMessage(clockInIso: string | null | undefined): string {
  return `已上班打卡 ${fmtHm(clockInIso)}`;
}

/** 下班成功訊息：已下班，本班 9 小時 12 分 */
export function clockedOutMessage(minutes: number | null | undefined): string {
  return `已下班，本班 ${fmtDurationZh(Math.max(0, Number(minutes) || 0))}`;
}

// ---------------------------------------------------------------------------
// 匯出
// ---------------------------------------------------------------------------

/** 匯出 Excel 的一列：時間用 HH:mm、狀態中文，加「待補登」「遲到」欄（旗標全由後端給） */
export function dayExportRow(row: DayRow, deptName: string): Record<string, string | number> {
  const status = dayStatus(row);
  const mixedPending = row.pending && row.done;
  const abnormal: string[] = [];
  if (row.mismatch) abnormal.push('工時與時間不符');
  if (row.timeError) abnormal.push('時間異常');
  return {
    日期: row.date,
    姓名: displayName(row.name),
    部門: deptName,
    上班時間: fmtHm(row.firstClockIn, row.date),
    // 同一天有已下班的班、又有待補登的班：工時用後端分鐘數（已排除待補登那筆），兩件事都要寫出來
    下班時間: mixedPending
      ? `${fmtHm(row.lastClockOut, row.date)}（另有 ${row.pendingCount} 筆待補登）`
      : row.pending
        ? '待補登'
        : row.working
          ? '未簽退'
          : fmtHm(row.lastClockOut, row.date),
    工時分鐘: row.minutes || 0,
    狀態: status.label,
    待補登: mixedPending
      ? `是（${row.pendingCount} 筆，另有已下班的班）`
      : row.pending
        ? '是'
        : '否',
    遲到: row.late === true ? '是' : '否',
    遲到分鐘: row.late === true ? row.lateMinutes : 0,
    補登: row.hasManual ? `是（${row.manualCount} 筆）` : '否',
    異常: abnormal.join('、'),
  };
}
