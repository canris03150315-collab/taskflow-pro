/**
 * 補登申請的前端「純函式」與型別（員工漏打下班卡，送出申請，主管確認後才寫進打卡紀錄）。
 *
 * 原則：
 *  - 時間一律 UTC+8，只用 attendanceModel.ts 既有的解析與格式函式；不用 getHours、toLocale*。
 *  - 零 React、不碰瀏覽器專用 API；測試用 TypeScript 單檔轉譯載入（見 backend/tests/helpers）。
 *  - 這裡只做顯示與流程判斷，真正的驗證（重疊、16 小時上限、權限）在後端。
 *  - 下班時間不代填：attemptSuggestion 只是「建議」，要使用者自己點了才填入。
 *
 * 型別對應後端 GET /attendance/fixes/mine、POST /attendance/fixes 等的實際回應。
 */
import {
  addDaysStr,
  bizToday,
  isValidDateStr,
  bizDate,
  bizMinutesOfDay,
  DASH,
  fmtDayLabel,
  fmtDurationZh,
  fmtHm,
  fmtMdHm,
  minutesBetween,
  parseHm,
  parseStored,
} from './attendanceModel';

// ---------------------------------------------------------------------------
// 常數
// ---------------------------------------------------------------------------

/** 橫幅回看天數（設計 6.1）；超過這個天數不再提醒，但 31 天內仍可申請 */
export const BANNER_WINDOW_DAYS = 14;
/** 可申請的最遠天數 */
export const APPLY_WINDOW_DAYS = 31;
/** 同一筆主動跳出面板的次數上限 */
export const PROMPT_LIMIT = 2;
/** 上班滿 11 小時 30 分，打卡卡片變橘色提醒 */
export const WARN_CLOCK_OUT_MINUTES = 690;
/** 一班上限 16 小時 */
export const MAX_SHIFT_MINUTES = 16 * 60;

export const FIX_REASON_CHIPS = ['忘了打', '手機沒電', '系統或網路問題', '其他'];
export const REJECT_REASON_CHIPS = ['時間不對', '那天是休假', '請當面說明', '其他'];
const OTHER_CHIP = '其他';

// ---------------------------------------------------------------------------
// 型別
// ---------------------------------------------------------------------------

export type PunchStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN' | 'SUPERSEDED';
/** CLOCK_OUT＝補漏下班卡（對應一筆待補登紀錄）；FULL_DAY＝整天（或早上）忘了打，補一整班 */
export type PunchFixKind = 'CLOCK_OUT' | 'FULL_DAY';

/** 一張補登申請（所有時間欄位都是 UTC ISO，顯示時用台灣時間轉） */
export interface PunchFix {
  id: string;
  userId: string;
  userName: string;
  department: string;
  kind: PunchFixKind;
  /** 整天補登沒有對應紀錄，為 null */
  recordId: string | null;
  /** 營業日 YYYY-MM-DD */
  date: string;
  clockIn: string;
  clockOut: string;
  minutes: number;
  reason: string;
  status: PunchStatus;
  /** 樂觀鎖版本號：修改、撤回、確認、退回都要帶 */
  version: number;
  createdAt: string;
  updatedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  /** 退回理由 */
  decisionNote: string | null;
  /** 老闆自己補登，送出即生效 */
  selfHandled: boolean;
}

export type PunchFixDayInfo = 'LEAVE_FULL' | 'LEAVE_HALF' | 'OFF_DUTY' | null;
export type PunchFixFlag = 'LONG' | 'DAY_CONFLICT';

/** 主管清單（GET /fixes/review）每筆多出來的欄位 */
export interface PunchFixReviewItem extends PunchFix {
  waitingDays: number;
  overdue: boolean;
  /** 近 30 天已補登幾次（含主管直接補登） */
  recentCount: number;
  dayInfo: PunchFixDayInfo;
  flags: PunchFixFlag[];
  /** 同一天其他紀錄的上班時間（UTC ISO，升冪） */
  sameDayShifts: string[];
}

/** 員工自己的一筆漏下班卡紀錄 */
export interface MissingItem {
  recordId: string;
  date: string;
  /** 上班時間損毀時為 null */
  clockIn: string | null;
  /** 已主動跳出面板幾次 */
  promptCount: number;
  /** 這筆已有的申請（等確認或已退回）；沒申請為 null */
  request: PunchFix | null;
}

/** GET /fixes/mine 的回應（success 欄位不重要，不列） */
export interface MyFixes {
  nowIso: string;
  /** 最新的在前 */
  missing: MissingItem[];
  /** 等確認、已退回，以及還沒看過結果的已確認／主管已直接處理 */
  requests: PunchFix[];
  /** 過完卻整天沒打卡、還沒處理的日子（YYYY-MM-DD，舊的在前）；舊版後端沒有這個欄位 */
  absent: string[];
}

export type BannerKind = 'rejected' | 'missing' | 'absent' | 'pending' | 'result';

export interface BannerItem {
  kind: BannerKind;
  /** 申請編號；未申請的漏卡用紀錄編號。畫面當 React key 用 */
  key: string;
  request: PunchFix | null;
  /** 對應的漏卡紀錄；整天補登與已處理完的結果沒有 */
  item: MissingItem | null;
  /** 整天沒打卡（kind='absent'）的日期 */
  date?: string;
}

/** 整天補登還沒有編號時，用上班時間辨認「是不是已經送出」 */
export interface NewFullDayTarget {
  kind: 'FULL_DAY';
  clockIn: string;
}

export type FixTarget = MissingItem | PunchFix | NewFullDayTarget;

// ---------------------------------------------------------------------------
// 狀態標籤
// ---------------------------------------------------------------------------

/** 顏色＋文字一起顯示（class 與出勤其他標籤同一組色票） */
export const PUNCH_STATUS: Record<PunchStatus, { label: string; color: string }> = {
  PENDING: { label: '等主管確認', color: 'bg-yellow-100 text-yellow-800' },
  APPROVED: { label: '已確認', color: 'bg-green-100 text-green-800' },
  REJECTED: { label: '已退回', color: 'bg-red-100 text-red-800' },
  WITHDRAWN: { label: '已撤回', color: 'bg-stone-100 text-slate-800' },
  SUPERSEDED: { label: '主管已直接處理', color: 'bg-blue-100 text-blue-800' },
};

/** 主管看的 PENDING 寫「待確認」；員工看（預設）寫「等主管確認」；其他狀態兩邊相同 */
export function punchStatusLabel(
  status: PunchStatus | string,
  audience: 'employee' | 'reviewer' = 'employee'
): string {
  if (status === 'PENDING' && audience === 'reviewer') return '待確認';
  return PUNCH_STATUS[status as PunchStatus]?.label || status;
}

// ---------------------------------------------------------------------------
// 顯示
// ---------------------------------------------------------------------------

/** UTC ISO -> '12/14（一）20:00'（台灣時間）；空或壞掉回「—」 */
export function fmtFixDateTime(iso: string | null | undefined): string {
  const ms = parseStored(iso, null);
  const day = bizDate(ms);
  if (ms === null || !day) return DASH;
  return `${fmtDayLabel(day)}${fmtHm(iso)}`;
}

// 上班時間 -> 毫秒；壞掉回 null
const inMsOf = (clockInIso: string | null | undefined, date: string | null | undefined) =>
  parseStored(clockInIso, date);

/** 台灣某天 + HH:mm -> 毫秒 */
const atTaipei = (day: string, hhmm: string) => parseStored(`${day}T${hhmm}:00+08:00`, null);

/**
 * 員工按下班才發現已超過 13 小時：把剛才按下班的時間當「建議」。
 * 上班到按下班超過 16 小時、早於上班、跨超過隔天，或資料壞掉都回 null。
 */
export function attemptSuggestion(args: {
  clockInIso: string | null | undefined;
  date: string | null | undefined;
  attemptedAt: string | null | undefined;
}): { hhmm: string; nextDay: boolean } | null {
  const inMs = inMsOf(args.clockInIso, args.date);
  const attMs = parseStored(args.attemptedAt, null);
  const mins = minutesBetween(inMs, attMs);
  if (inMs === null || attMs === null || mins === null) return null;
  if (mins <= 0 || mins > MAX_SHIFT_MINUTES) return null;
  const inDay = bizDate(inMs);
  const attDay = bizDate(attMs);
  if (!inDay || !attDay) return null;
  const nextDay = attDay !== inDay;
  if (nextDay && attDay !== addDaysStr(inDay, 1)) return null;
  return { hhmm: fmtHm(args.attemptedAt), nextDay };
}

/** 選的下班時間早於或等於上班時分，就是隔天（也可以由使用者手動改） */
export function autoNextDay(
  clockInIso: string | null | undefined,
  date: string | null | undefined,
  hhmm: string
): boolean {
  const inMin = bizMinutesOfDay(inMsOf(clockInIso, date));
  const sel = parseHm(hhmm);
  if (inMin === null || sel === null) return false;
  return sel <= inMin;
}

/**
 * 面板底部的預覽：`12/14 20:00 → 12/15 08:10，共 12 小時 10 分`。
 * 沒填時間、格式不對、上班時間損毀、下班不晚於上班都回 null（畫面自己依有沒有填判斷要不要提示）。
 * 只是顯示用；超過 16 小時等規則由後端擋。
 */
export function previewFix(args: {
  clockInIso: string | null | undefined;
  date: string | null | undefined;
  hhmm: string;
  nextDay: boolean;
}): { text: string; minutes: number } | null {
  const inMs = inMsOf(args.clockInIso, args.date);
  const inDay = bizDate(inMs);
  if (inMs === null || !inDay || parseHm(args.hhmm) === null) return null;
  const outDay = args.nextDay ? addDaysStr(inDay, 1) : inDay;
  const outMs = atTaipei(outDay, args.hhmm.trim());
  const minutes = minutesBetween(inMs, outMs);
  if (outMs === null || minutes === null || minutes <= 0) return null;
  const outIso = new Date(outMs).toISOString();
  const text = `${fmtMdHm(new Date(inMs).toISOString())} → ${fmtMdHm(outIso)}，共 ${fmtDurationZh(minutes)}`;
  return { text, minutes };
}

// ---------------------------------------------------------------------------
// 流程判斷
// ---------------------------------------------------------------------------

const isMissingItem = (t: FixTarget): t is MissingItem => 'promptCount' in t;

/** 排序用的上班時間（毫秒）；壞掉用日期當零點，再壞就排最後 */
function itemTime(it: MissingItem): number {
  const ms = parseStored(it.clockIn, it.date);
  if (ms !== null) return ms;
  const fallback = parseStored('00:00', it.date);
  return fallback === null ? Number.NEGATIVE_INFINITY : fallback - 1;
}

/** 打卡當下要主動跳面板的那一筆：最新、還沒申請、跳不到 2 次；沒有就 null */
export function pickPromptTarget(mine: MyFixes | null | undefined): MissingItem | null {
  if (!mine || !Array.isArray(mine.missing)) return null;
  let best: MissingItem | null = null;
  for (const it of mine.missing) {
    if (it.request !== null || it.promptCount >= PROMPT_LIMIT) continue;
    if (best === null || itemTime(it) > itemTime(best)) best = it;
  }
  return best;
}

/**
 * 橫幅清單，順序依設計 6.1：已退回 -> 未申請（舊的在前）-> 整天沒打卡（舊的在前）-> 等確認 -> 結果通知。
 * 同一筆只出現一次（漏卡項目底下的申請與 requests 裡是同一張）；已撤回的不顯示。
 * 同一類內，已退回、等確認、結果通知照伺服器給的順序（最近更新的在前）。
 */
export function bannerItems(mine: MyFixes | null | undefined): BannerItem[] {
  if (!mine) return [];
  const missing = Array.isArray(mine.missing) ? mine.missing : [];
  const requests = Array.isArray(mine.requests) ? mine.requests : [];

  const itemByRequest = new Map<string, MissingItem>();
  for (const it of missing) if (it.request) itemByRequest.set(it.request.id, it);

  const seen = new Set<string>();
  const rejected: BannerItem[] = [];
  const pending: BannerItem[] = [];
  const results: BannerItem[] = [];
  const unrequested: MissingItem[] = [];

  const addRequest = (r: PunchFix) => {
    if (seen.has(r.id)) return;
    seen.add(r.id);
    const item = itemByRequest.get(r.id) || null;
    const entry = (kind: BannerKind): BannerItem => ({ kind, key: r.id, request: r, item });
    if (r.status === 'REJECTED') rejected.push(entry('rejected'));
    else if (r.status === 'PENDING') pending.push(entry('pending'));
    else if (r.status === 'APPROVED' || r.status === 'SUPERSEDED') results.push(entry('result'));
  };

  for (const r of requests) addRequest(r);
  for (const it of missing) {
    if (it.request) addRequest(it.request);
    else unrequested.push(it);
  }
  unrequested.sort((a, b) => itemTime(a) - itemTime(b));
  const absentDays = (Array.isArray(mine.absent) ? mine.absent : [])
    .filter((d) => typeof d === 'string' && isValidDateStr(d))
    .sort();

  return [
    ...rejected,
    ...unrequested.map<BannerItem>((it) => ({
      kind: 'missing',
      key: it.recordId,
      request: null,
      item: it,
    })),
    ...absentDays.map<BannerItem>((d) => ({
      kind: 'absent',
      key: `absent:${d}`,
      request: null,
      item: null,
      date: d,
    })),
    ...pending,
    ...results,
  ];
}

/**
 * 用編號從最新資料取回這一筆（面板開著的時候資料可能已經變了）。
 * 找不到（已被主管直接處理、已看過結果、資料壞掉）回 null；找得到就回「最新的」物件，
 * 呼叫端再看它的 status、promptCount。
 */
export function resolveTarget(
  target: MissingItem | PunchFix,
  mine: MyFixes | null | undefined
): MissingItem | PunchFix | null {
  if (!mine) return null;
  if (isMissingItem(target)) {
    return (mine.missing || []).find((m) => m.recordId === target.recordId) || null;
  }
  const direct = (mine.requests || []).find((r) => r.id === target.id);
  if (direct) return direct;
  for (const m of mine.missing || []) if (m.request && m.request.id === target.id) return m.request;
  return null;
}

/** 伺服器對「同一筆已經有等確認申請」的回應文字（POST /fixes 的 409） */
export const MSG_ALREADY_SENT = '這筆已經送出過了';
/** 伺服器對「這筆已經不是待補登」的回應文字（老闆送出即生效，再送一次就會碰到） */
export const MSG_NOT_PENDING_RECORD = '這筆不是待補登的紀錄';

export type SubmitOutcome = 'sent' | 'retry' | 'error' | 'applied';

/**
 * 送出後的結果判斷。
 * - 伺服器有回應（有 HTTP 狀態碼）：成功以外都是 'error'，錯誤文字給使用者看。
 *   例外（其實第一次已經送到）：409「這筆已經送出過了」，重抓後該筆已是「等確認」就是 'sent'；
 *   老闆（immediate）送出即生效，再送一次會回 400「這筆不是待補登的紀錄」，重抓後漏卡已不在清單就是 'applied'。
 * - 沒拿到回應（斷線、逾時）：不知道有沒有送成功，用重抓的最新資料判斷：
 *   該筆已經是「等確認」（修改既有申請時版本也要比送出前新）就是 'sent'，否則 'retry'；
 *   老闆（immediate）的漏卡已不在清單（且不是超過橫幅回看天數的舊漏卡）是 'applied'。
 * - 重抓也失敗（latest 為 null）：'retry'（有回應的例外情況則維持 'error'，讓使用者看到伺服器的說法）。
 */
export function submitOutcome(
  err: unknown,
  latest: MyFixes | null | undefined,
  target: FixTarget,
  opts?: { immediate?: boolean }
): SubmitOutcome {
  if (err === null || err === undefined) return 'sent';
  const status = (err as { status?: unknown }).status;
  const message = String((err as { message?: unknown }).message || '');
  const hasResponse = typeof status === 'number';
  const dup = hasResponse && status === 409 && message === MSG_ALREADY_SENT;
  const gone =
    hasResponse && !!opts?.immediate && status === 400 && message === MSG_NOT_PENDING_RECORD;
  if (hasResponse && !dup && !gone) return 'error';
  if (!latest) return hasResponse ? 'error' : 'retry';
  const fallback: SubmitOutcome = hasResponse ? 'error' : 'retry';

  if (isMissingItem(target)) {
    const now = (latest.missing || []).find((m) => m.recordId === target.recordId);
    if (now && now.request && now.request.status === 'PENDING') return 'sent';
    if (!now && opts?.immediate && !outsideBannerWindow(target.date)) return 'applied';
    return fallback;
  }
  if (gone) return fallback;
  if ('id' in target) {
    const now = resolveTarget(target, latest);
    if (!now || !('id' in now) || now.status !== 'PENDING') return fallback;
    if (dup) return 'error'; // 修改撞到另一張申請：伺服器明確拒絕，不是「已送出」
    return target.status !== 'PENDING' || now.version > target.version ? 'sent' : fallback;
  }
  const wantMs = parseStored(target.clockIn, null);
  const found = (latest.requests || []).some(
    (r) =>
      r.kind === 'FULL_DAY' &&
      r.status === 'PENDING' &&
      wantMs !== null &&
      parseStored(r.clockIn, r.date) === wantMs
  );
  return found ? 'sent' : fallback;
}

/**
 * 漏下班卡的「上班（不能改）」要顯示、預覽要用哪個時間：該筆漏卡紀錄「目前」的上班時間
 * （申請送出後、主管確認前，紀錄的上班時間可能被別人改過）；找不到才用申請裡的值。
 *  - recordItem：面板從漏卡打開時最新的那一筆；修改既有申請時為 null，改由申請的 recordId 去 mine.missing 找。
 *  - 整天補登沒有對應紀錄，直接用申請裡的值；紀錄上班時間損毀（null）也退回申請裡的值。
 */
export function currentFixedClockIn(
  request: PunchFix | null | undefined,
  recordItem: MissingItem | null | undefined,
  mine: MyFixes | null | undefined
): string | null {
  const own = recordItem?.clockIn ?? null;
  if (own) return own;
  if (request && request.kind === 'CLOCK_OUT' && request.recordId) {
    const live = (mine?.missing || []).find((m) => m.recordId === request.recordId);
    if (live?.clockIn) return live.clockIn;
  }
  return request?.clockIn ?? null;
}

/** 打卡卡片的橘色提醒：已上班分鐘數 >= 690 */
export function shouldWarnClockOut(elapsedMinutes: number): boolean {
  return Number.isFinite(elapsedMinutes) && elapsedMinutes >= WARN_CLOCK_OUT_MINUTES;
}

/** 原因：選「其他」用輸入的文字（去頭尾空白），其餘用選的項目；空白回空字串 */
export function resolveReason(chip: string, other: string): string {
  if (chip === OTHER_CHIP) return (other || '').trim();
  return (chip || '').trim();
}

// ---------------------------------------------------------------------------
// 補登面板用（Task 6）
// ---------------------------------------------------------------------------

/** 台灣日期 + HH:mm -> UTC ISO；日期或時間格式不對回 null */
export function buildIso(day: string, hhmm: string): string | null {
  if (!isValidDateStr(day) || parseHm(hhmm) === null) return null;
  const ms = atTaipei(day, hhmm.trim());
  return ms === null ? null : new Date(ms).toISOString();
}

/**
 * 面板上「上班時間 + 下班時分 + 當天／隔天」換成要送出的內容。
 * 上班時間壞掉、下班時分格式不對回 null。clockOutDate 只有隔天才帶。
 */
export function buildFixTimes(args: {
  clockInIso: string | null | undefined;
  date: string | null | undefined;
  hhmm: string;
  nextDay: boolean;
}): { clockInIso: string; clockOutIso: string; clockOutDate?: string; minutes: number } | null {
  const inMs = inMsOf(args.clockInIso, args.date);
  const inDay = bizDate(inMs);
  if (inMs === null || !inDay || parseHm(args.hhmm) === null) return null;
  const outDay = args.nextDay ? addDaysStr(inDay, 1) : inDay;
  const outMs = atTaipei(outDay, args.hhmm.trim());
  const minutes = minutesBetween(inMs, outMs);
  if (outMs === null || minutes === null) return null;
  return {
    clockInIso: new Date(inMs).toISOString(),
    clockOutIso: new Date(outMs).toISOString(),
    ...(args.nextDay ? { clockOutDate: outDay } : {}),
    minutes,
  };
}

/** 送出前能在前端先擋的時間問題（其餘由後端擋）；沒問題回 null */
export function fixTimeError(minutes: number, clockOutIso: string, nowMs: number): string | null {
  if (minutes <= 0) return '下班時間要晚於上班時間';
  if (minutes > MAX_SHIFT_MINUTES) return '一班最多 16 小時，請確認日期與時間';
  const outMs = parseStored(clockOutIso, null);
  if (outMs !== null && outMs > nowMs) return '下班時間不能晚於現在';
  return null;
}

/** 「補登打卡」選的日期：不能是未來、不能早於 31 天前；沒問題回 null */
export function checkApplyDate(day: string, nowMs: number = Date.now()): string | null {
  if (!isValidDateStr(day)) return '請選擇日期';
  const today = bizToday(nowMs);
  if (day > today) return '不能補登未來的日期';
  if (day < addDaysStr(today, -APPLY_WINDOW_DAYS)) return '超過 31 天，請找主管處理';
  return null;
}

/** 這個營業日是不是在橫幅回看範圍外（寧可多判成範圍外：這種漏卡不會出現在 mine.missing 裡） */
export function outsideBannerWindow(day: string, nowMs: number = Date.now()): boolean {
  return isValidDateStr(day) && day < addDaysStr(bizToday(nowMs), -(BANNER_WINDOW_DAYS - 1));
}

/**
 * 從橫幅按［補登］打開面板時，先選好日期：昨天就選「昨天」，更早的選「其他日期」並帶入；
 * 沒給日期就都不選。只預選日期，上下班時間不代填。
 */
export function initialDayChoice(
  date: string | undefined,
  nowMs: number
): { dayChoice: 'yesterday' | 'other' | null; otherDate: string } {
  if (!date || !isValidDateStr(date)) return { dayChoice: null, otherDate: '' };
  if (date === quickDays(nowMs).yesterday) return { dayChoice: 'yesterday', otherDate: '' };
  return { dayChoice: 'other', otherDate: date };
}

/** 「今天」「昨天」按鈕對應的營業日 */
export function quickDays(nowMs: number = Date.now()): { today: string; yesterday: string } {
  const today = bizToday(nowMs);
  return { today, yesterday: addDaysStr(today, -1) };
}

/** 申請的下班時間還原成面板欄位：時分與是否隔天 */
export function requestOutFields(req: PunchFix): { hhmm: string; nextDay: boolean } {
  const inDay = bizDate(parseStored(req.clockIn, req.date));
  const outDay = bizDate(parseStored(req.clockOut, req.date));
  return { hhmm: fmtHm(req.clockOut, req.date), nextDay: !!inDay && !!outDay && outDay > inDay };
}

/** 原因還原成面板欄位：剛好等於前三個選項就選它，否則歸「其他」 */
export function requestReasonFields(reason: string): { chip: string; other: string } {
  const chip = FIX_REASON_CHIPS.find((c) => c !== OTHER_CHIP && c === reason);
  return chip ? { chip, other: '' } : { chip: OTHER_CHIP, other: reason };
}

// ---------------------------------------------------------------------------
// 主管端（Task 7）
// ---------------------------------------------------------------------------

/** 能看到補登申請的角色（伺服器仍會依部門與層級過濾；一般員工即使有「審核假期」權限也不行） */
export function canSeePunchReview(role: string | undefined | null): boolean {
  return role === 'BOSS' || role === 'MANAGER' || role === 'SUPERVISOR';
}

/**
 * 把「待確認清單」「已處理清單」「剛處理過的」合成收件匣要的清單，同一張申請只留一份：
 * 版本號大的贏；版本相同時 剛處理過的 > 待確認 > 已處理（剛處理過的是伺服器回傳的新狀態）。
 * 員工退回後重送，版本會變大，所以重送的申請會蓋掉主管畫面上舊的「已退回」。
 */
export function mergePunchFixes(
  pending: PunchFixReviewItem[],
  done: PunchFixReviewItem[],
  handled: Map<string, PunchFixReviewItem>
): PunchFixReviewItem[] {
  const out = new Map<string, PunchFixReviewItem>();
  const put = (it: PunchFixReviewItem) => {
    const cur = out.get(it.id);
    if (!cur || it.version >= cur.version) out.set(it.id, it);
  };
  done.forEach(put);
  pending.forEach(put);
  handled.forEach(put);
  return [...out.values()];
}

/** 部門的待確認補登筆數（部門下拉的數字用） */
export function countPendingPunchByDept(fixes: PunchFixReviewItem[], deptId: string): number {
  return fixes.filter((f) => f.status === 'PENDING' && f.department === deptId).length;
}
