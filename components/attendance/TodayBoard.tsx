import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { DepartmentDef } from '../../types';
import { api } from '../../services/api';
import { LEAVE_TYPES, normalizeLeaveType } from '../leave/leaveModel';
import { ResolveSheet, ResolveTarget } from './ResolveSheet';
import { ShiftRulesSheet } from './ShiftRulesSheet';
import { AbsentDaysPanel } from './AbsentDaysPanel';
import { RulesHint } from './RulesHint';
import {
  COUNT_CARDS,
  CountKey,
  DASH,
  PendingFix,
  RosterGroup,
  TodayResponse,
  TodayRow,
  countValue,
  dueInfoText,
  fmtDayLabel,
  fmtHm,
  groupHeading,
  lateInfoText,
  lateText,
  matchesCount,
  rosterGroup,
  rowStatus,
  showAllClear,
  ruleScopeState,
  pendingRuleDepts,
  noFixedWithPeople,
  sortRoster,
  canManageRow,
  displayName,
  AUTO_REFRESH_MS,
  autoRefreshDecision,
  AUTO_REFRESH_QUIET_MS,
  devSwitchMs,
  sameBoardData,
} from './attendanceModel';

interface TodayBoardProps {
  departments: DepartmentDef[];
  /** 'ALL' 或部門 id（主管由外層鎖在自己的部門） */
  filterDept: string;
  /** 外層動作（例如整天補登新增）完成後遞增，通知這裡重抓 */
  reloadKey: number;
  getDeptName: (deptId: string) => string;
  /** BOSS／MANAGER／SUPERVISOR 才有補登下班鈕 */
  canResolve: boolean;
  /** 主管不能處理自己的紀錄：不顯示補登入口（後端也會擋） */
  blockedUserId?: string;
  /** 只有 BOSS／MANAGER 能設定上班時間 */
  canSetRules: boolean;
  /** 點「N 筆補登等你確認」：到假表頁的待我審核 */
  onOpenPunchReview?: () => void;
}

const BANNER_PREVIEW = 5;

const leaveLabel = (type?: string): string | null => {
  const key = normalizeLeaveType(type || '');
  if (!key) return null;
  return LEAVE_TYPES.find((t) => t.value === key)?.label || null;
};

/** 今日出勤總覽（計畫 4.3、4.9）：計數卡、待補登橫幅、名單；全部讀後端算好的 GET /today */
export function TodayBoard({
  departments,
  filterDept,
  reloadKey,
  getDeptName,
  canResolve,
  blockedUserId,
  canSetRules,
  onOpenPunchReview,
}: TodayBoardProps) {
  const [data, setData] = useState<TodayResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<CountKey | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [bannerOpen, setBannerOpen] = useState(false);
  const [bannerAll, setBannerAll] = useState(false);
  const [scrollTick, setScrollTick] = useState(0);
  const [resolveTarget, setResolveTarget] = useState<ResolveTarget | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  // 從黃色提示按「設時間」開面板時，要把焦點放在哪個部門的時間欄
  // 設定面板存檔後遞增，讓黃色提示（含復原列）重來，不留與事實不符的舊狀態
  const [hintGen, setHintGen] = useState(0);
  const [rulesFocus, setRulesFocus] = useState<string | undefined>(undefined);
  const [refreshing, setRefreshing] = useState(false);
  const [checkedIso, setCheckedIso] = useState<string | null>(null);
  const dataRef = useRef<TodayResponse | null>(null);
  const lastInteraction = useRef<number | null>(null);
  const seq = useRef(0);
  const bannerRef = useRef<HTMLElement | null>(null);

  const load = useCallback(
    async (silent: boolean) => {
      const mine = ++seq.current;
      if (!silent) setLoading(true);
      try {
        const res = await api.attendance.getToday(filterDept);
        if (mine !== seq.current) return;
        setCheckedIso(res.nowIso);
        // A6：靜默更新時內容沒變就不換資料，畫面不會重畫
        if (!(silent && sameBoardData(dataRef.current, res))) {
          dataRef.current = res;
          setData(res);
        }
        setError(null);
      } catch (e: any) {
        if (mine !== seq.current) return;
        setError(e?.message || '載入今日出勤失敗');
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [filterDept]
  );

  useEffect(() => {
    void load(false);
  }, [load, reloadKey]);

  // 切回這個分頁／視窗時重抓（別人剛補登、剛打卡才會跟上）
  useEffect(() => {
    const onBack = () => {
      if (!document.hidden) void load(true);
    };
    document.addEventListener('visibilitychange', onBack);
    window.addEventListener('focus', onBack);
    return () => {
      document.removeEventListener('visibilitychange', onBack);
      window.removeEventListener('focus', onBack);
    };
  }, [load]);

  // A6：每 60 秒靜默更新（間隔可由 window.__attRefreshMs 縮短，供 e2e 使用）
  useEffect(() => {
    const mark = () => {
      lastInteraction.current = Date.now();
    };
    const evts = ['pointerdown', 'touchstart', 'wheel', 'scroll', 'keydown'];
    evts.forEach((e) => window.addEventListener(e, mark, { passive: true, capture: true }));
    const isDev = import.meta.env.DEV;
    const ms = devSwitchMs((window as any).__attRefreshMs, AUTO_REFRESH_MS, isDev);
    const quietMs = devSwitchMs((window as any).__attQuietMs, AUTO_REFRESH_QUIET_MS, isDev);
    const timer = window.setInterval(() => {
      const d = autoRefreshDecision(
        {
          visible: document.visibilityState === 'visible',
          dialogOpen: !!document.querySelector('[role="dialog"]'),
          lastInteractionMs: lastInteraction.current,
          nowMs: Date.now(),
        },
        quietMs
      );
      if (d === 'refresh') void load(true);
    }, ms);
    return () => {
      evts.forEach((e) => window.removeEventListener(e, mark, { capture: true }));
      window.clearInterval(timer);
    };
  }, [load]);

  // 點「待補登」卡：展開橫幅後捲到橫幅（等橫幅畫出來才捲）
  useEffect(() => {
    if (scrollTick > 0) bannerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [scrollTick]);

  const sorted = useMemo(() => (data ? sortRoster(data.rows) : []), [data]);
  const shown = useMemo(
    () => (filter ? sorted.filter((r) => matchesCount(r, filter)) : sorted),
    [sorted, filter]
  );
  const mainRows = shown.filter((r) => rosterGroup(r) !== 'leave');
  const leaveRows = shown.filter((r) => rosterGroup(r) === 'leave');
  const leaveExpanded = leaveOpen || filter === 'leave';
  const groupCounts = useMemo(() => {
    const m: Partial<Record<RosterGroup, number>> = {};
    for (const r of mainRows) {
      const g = rosterGroup(r);
      m[g] = (m[g] || 0) + 1;
    }
    return m;
  }, [mainRows]);

  const openResolveForRow = (row: TodayRow) => {
    if (!row.missingRecordId || !data) return;
    setResolveTarget({
      recordId: row.missingRecordId,
      userName: displayName(row.name),
      deptName: row.department ? getDeptName(row.department) : '',
      date: data.date,
      clockIn: row.firstClockInAt,
    });
  };

  const openResolveForFix = (fix: PendingFix) =>
    setResolveTarget({
      recordId: fix.recordId,
      userName: displayName(fix.name),
      deptName: fix.department ? getDeptName(fix.department) : '',
      date: fix.date,
      clockIn: fix.clockIn || fix.clockInAt,
    });

  const renderRow = (row: TodayRow, heading: { group: RosterGroup; text: string } | null) => {
    const st = rowStatus(row);
    const late = lateText(row);
    const leaveType = row.state === 'ON_LEAVE' ? leaveLabel(row.leave?.type) : null;
    const due = row.state === 'NOT_YET' && row.overdue ? dueInfoText(row, data?.rules) : null;
    const lateInfo = lateInfoText(row, data?.rules, data?.date);
    const firstIn = fmtHm(row.firstClockInAt, data?.date);
    // 沒設定上班時間的人：還沒打卡就不顯示「第一次打卡 —」（沒有東西可比）
    // 只有實際有打卡時間的列才顯示（沒到的列已有「應到…」，不再顯示「第一次打卡 —」）
    const showFirstIn = firstIn !== DASH;
    const canFix =
      row.state === 'MISSING' &&
      !!row.missingRecordId &&
      canResolve &&
      canManageRow(row, blockedUserId);
    return (
      <li
        key={row.userId}
        data-testid={`att-row-${row.userId}`}
        data-state={row.state}
        data-group={rosterGroup(row)}
        className="px-3 md:px-4 py-2.5 border-b border-slate-100 last:border-b-0"
      >
        {heading && (
          <div
            data-testid={`att-group-${heading.group}`}
            className="text-sm font-bold text-slate-700 pb-1.5 mb-1.5 border-b border-slate-100"
          >
            {heading.text}
          </div>
        )}
        <div className="flex items-start sm:items-center justify-between gap-2 sm:gap-3">
          <div className="min-w-0">
            <div className="flex items-baseline gap-2 flex-wrap">
              <span className="font-bold text-slate-800">{displayName(row.name)}</span>
              {filterDept === 'ALL' && row.department && (
                <span className="text-xs text-slate-500">{getDeptName(row.department)}</span>
              )}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1">
              <span
                data-testid={`att-state-${row.userId}`}
                className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-bold whitespace-nowrap ${st.chip}`}
              >
                {st.label}
              </span>
              {late && (
                <span
                  data-testid={`att-late-${row.userId}`}
                  className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold whitespace-nowrap bg-orange-100 text-orange-800"
                >
                  {late}
                </span>
              )}
              {row.halfLeave && (
                <span
                  data-testid={`att-half-${row.userId}`}
                  className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold whitespace-nowrap bg-blue-100 text-blue-800"
                >
                  半天假
                </span>
              )}
              {row.fromPrevDay && (
                <span
                  data-testid={`att-prevday-${row.userId}`}
                  className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold whitespace-nowrap bg-purple-100 text-purple-800"
                >
                  跨日班
                </span>
              )}
              {leaveType && (
                <span
                  className="text-xs text-slate-500"
                  data-testid={`att-leave-type-${row.userId}`}
                >
                  {leaveType}
                </span>
              )}
              {due && (
                <span data-testid={`att-due-${row.userId}`} className="text-sm text-slate-700">
                  {due}
                </span>
              )}
              {lateInfo && (
                <span
                  data-testid={`att-late-info-${row.userId}`}
                  className="text-sm text-slate-700"
                >
                  {lateInfo}
                </span>
              )}
            </div>
          </div>
          {(showFirstIn || canFix) && (
            <div className="shrink-0 flex flex-col items-end sm:flex-row sm:items-center gap-1 sm:gap-3">
              {showFirstIn && (
                <div className="text-sm text-slate-600">
                  <span className="text-xs text-slate-600 mr-1">
                    <span className="sm:hidden">打卡</span>
                    <span className="hidden sm:inline">第一次打卡</span>
                  </span>
                  <span data-testid={`att-first-in-${row.userId}`} className="font-mono font-bold">
                    {firstIn}
                  </span>
                </div>
              )}
              {canFix && (
                <button
                  type="button"
                  data-testid={`att-row-resolve-${row.userId}`}
                  onClick={() => openResolveForRow(row)}
                  className="min-h-[44px] px-4 rounded-lg font-bold bg-amber-700 text-white hover:bg-amber-800"
                >
                  補登下班
                </button>
              )}
            </div>
          )}
        </div>
      </li>
    );
  };

  // ---- 載入／錯誤／空狀態 ----
  if (loading && !data) {
    return (
      <div
        data-testid="att-today-loading"
        role="status"
        aria-label="載入今日出勤"
        className="p-4 space-y-3"
      >
        <div className="h-8 w-1/3 bg-slate-200 rounded animate-pulse" />
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-16 bg-slate-100 rounded-lg animate-pulse" />
          ))}
        </div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="h-14 bg-slate-100 rounded-lg animate-pulse" />
        ))}
      </div>
    );
  }

  if (!data) {
    return (
      <div
        role="alert"
        data-testid="att-today-error"
        className="m-4 p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 flex items-center justify-between gap-3"
      >
        <span>{error || '載入今日出勤失敗'}</span>
        <button
          type="button"
          data-testid="att-today-retry"
          onClick={() => void load(false)}
          className="min-h-[44px] px-4 rounded-lg border border-red-300 bg-white font-bold whitespace-nowrap"
        >
          重新載入
        </button>
      </div>
    );
  }

  const fixes = data.pendingFixes;
  const visibleFixes = bannerAll ? fixes : fixes.slice(0, BANNER_PREVIEW);
  const noFixed = data.noFixedDepartments ?? [];
  const pendingDepts = pendingRuleDepts(data.rows, noFixed);
  const scopeState = ruleScopeState(data.rows, noFixed);
  // 空名單仍顯示數字 0，所以要 rows.length > 0；沒有任何部門有時間（含全部標記）時沒到、遲到顯示「—」
  const unsetAll = data.rows.length > 0 && scopeState !== 'HAS_TIME';
  const noFixedList = noFixedWithPeople(data.rows, noFixed);
  const clearMsg = showAllClear(data.rows, data.summary, noFixed);

  const openBannerFromCard = () => {
    setBannerOpen(true);
    setScrollTick((n) => n + 1);
  };

  let prevGroup: RosterGroup | null = null;

  return (
    <div data-testid="att-board" className="p-3 md:p-4 space-y-2 md:space-y-3">
      {/* 標題列：日期、更新時間、重新整理、上班時間設定 */}
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-3">
          <h3
            data-testid="att-today-title"
            className="text-base md:text-lg font-bold text-slate-800"
          >
            今天 {fmtDayLabel(data.date)}
          </h3>
          <div className="flex flex-wrap items-baseline gap-x-3">
            <span data-testid="att-updated-at" className="text-xs text-slate-500">
              更新於 {fmtHm(checkedIso || data.nowIso)}
            </span>
            {(data.bossSelfCount ?? 0) > 0 && (
              <span data-testid="att-boss-self" className="text-xs text-slate-600">
                本月老闆自行補登 {data.bossSelfCount} 筆
              </span>
            )}
          </div>
        </div>
        <div className="flex gap-2 shrink-0">
          <button
            type="button"
            data-testid="att-today-refresh"
            aria-label="重新整理"
            disabled={refreshing}
            aria-busy={refreshing}
            onClick={async () => {
              setRefreshing(true);
              try {
                await load(true);
              } finally {
                setRefreshing(false);
              }
            }}
            className="min-h-[44px] min-w-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-70 inline-flex items-center justify-center gap-1.5"
          >
            <RefreshCw
              className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span className="hidden sm:inline">重新整理</span>
          </button>
          {canSetRules && (
            <button
              type="button"
              data-testid="att-shift-btn"
              aria-label="上班時間設定"
              onClick={() => {
                setRulesFocus(undefined);
                setRulesOpen(true);
              }}
              className="min-h-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm font-bold text-slate-700 hover:bg-slate-50 inline-flex items-center justify-center gap-1.5"
            >
              <Settings className="w-4 h-4" aria-hidden="true" />
              <span>
                上班時間<span className="hidden sm:inline">設定</span>
              </span>
            </button>
          )}
        </div>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="att-today-stale-error"
          className="p-3 rounded-lg bg-orange-50 border border-orange-200 text-sm text-orange-800"
        >
          更新失敗（{error}），目前顯示的是上一次載入的資料。
        </div>
      )}

      {/* A1：有部門沒設定上班時間，要講明白（這些部門不會判沒到與遲到）；可直接標記「不用設時間」 */}
      {canSetRules && (
        <Fragment key={`${filterDept}:${hintGen}`}>
          <RulesHint
            pending={pendingDepts}
            getDeptName={getDeptName}
            onSetTime={(id) => {
              setRulesFocus(id);
              setRulesOpen(true);
            }}
            onChanged={() => void load(true)}
          />
        </Fragment>
      )}

      {/* 計數卡 */}
      <div role="group" aria-label="今日出勤計數" className="grid grid-cols-3 sm:grid-cols-6 gap-2">
        {COUNT_CARDS.map((c) => {
          const active = filter === c.key;
          const isMissing = c.key === 'missing';
          const noRuleCard = unsetAll && (c.key === 'overdue' || c.key === 'late');
          const value = countValue(data.summary, c.key);
          const disabled = noRuleCard || value === 0;
          const onClick = disabled
            ? undefined
            : isMissing
              ? openBannerFromCard
              : () => setFilter(active ? null : c.key);
          return (
            <button
              key={c.key}
              type="button"
              data-testid={`att-count-${c.key}`}
              aria-pressed={isMissing ? undefined : active}
              aria-expanded={isMissing ? bannerOpen : undefined}
              aria-disabled={disabled ? 'true' : undefined}
              onClick={onClick}
              className={`min-h-[48px] md:min-h-[60px] rounded-lg border px-1.5 py-1.5 md:p-2 text-center transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                disabled
                  ? 'cursor-default border-dashed border-slate-300 bg-slate-50'
                  : active
                    ? 'cursor-pointer border-blue-600 bg-blue-50 ring-2 ring-blue-200 active:bg-blue-100'
                    : 'cursor-pointer border-slate-200 bg-white hover:bg-slate-50 active:bg-slate-100'
              }`}
            >
              <div className="text-xs font-bold text-slate-600">{c.label}</div>
              <div
                data-testid={`att-count-${c.key}-value`}
                className={`text-xl md:text-2xl font-black leading-tight ${c.tone}`}
              >
                {noRuleCard ? DASH : value}
              </div>
              {noRuleCard && (
                <div
                  data-testid={`att-count-${c.key}-note`}
                  className="text-xs text-slate-600 leading-tight"
                >
                  {scopeState === 'ALL_NO_FIXED'
                    ? '不判遲到與沒到'
                    : canSetRules
                      ? '未設定上班時間'
                      : '未設定上班時間，請經理設定'}
                </div>
              )}
            </button>
          );
        })}
      </div>
      {filter && (
        <div
          data-testid="att-filter-note"
          className="flex items-center flex-wrap gap-x-1 text-sm text-slate-700"
        >
          <span>
            篩選中：{COUNT_CARDS.find((c) => c.key === filter)?.label}（{shown.length} 人）
          </span>
          <span aria-hidden="true">｜</span>
          <button
            type="button"
            data-testid="att-filter-clear"
            onClick={() => setFilter(null)}
            className="min-h-[44px] px-2 text-sm font-bold text-blue-700 underline underline-offset-2"
          >
            清除
          </button>
        </div>
      )}

      {/* 補登申請：等我確認的筆數（點了到待我審核）；「本月老闆自行補登」放在標題列，不佔第一屏的高度 */}
      {(data.fixReview?.pending ?? 0) > 0 && (
        <button
          type="button"
          data-testid="att-fix-review-line"
          onClick={onOpenPunchReview}
          className="w-full min-h-[44px] rounded-lg border border-blue-300 bg-blue-50 px-3 py-2 text-left text-sm font-bold text-blue-900 hover:bg-blue-100 flex items-center justify-between gap-2"
        >
          <span>
            {data.fixReview!.pending} 筆補登等你確認
            {data.fixReview!.overdue > 0 && `，其中 ${data.fixReview!.overdue} 筆已超過 3 天`}
          </span>
          <ChevronRight className="w-4 h-4 shrink-0" aria-hidden="true" />
        </button>
      )}

      {/* 待補登橫幅（近 30 天）：預設單行，點右邊或「待補登」卡才展開 */}
      {fixes.length > 0 && (
        <section
          ref={bannerRef}
          data-testid="att-fix-banner"
          aria-label="待補登"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 scroll-mt-2"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-bold text-amber-900 min-w-0">
              <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span data-testid="att-fix-banner-title" className="text-sm md:text-base">
                有 {fixes.length} 筆忘記簽退待補登（近 30 天）
              </span>
            </div>
            <button
              type="button"
              data-testid="att-fix-toggle"
              aria-expanded={bannerOpen}
              aria-controls="att-fix-list"
              aria-label={bannerOpen ? '收起待補登清單' : '展開待補登清單'}
              onClick={() => setBannerOpen((v) => !v)}
              className="min-h-[44px] min-w-[44px] px-2 shrink-0 inline-flex items-center justify-center gap-1 text-sm font-bold text-amber-900 sm:underline sm:underline-offset-2"
            >
              <span className="hidden sm:inline">{bannerOpen ? '收起' : '展開'}</span>
              {bannerOpen ? (
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              ) : (
                <ChevronRight className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          </div>
          {bannerOpen && (
            <>
              <ul id="att-fix-list" className="mt-1 mb-1.5 space-y-2">
                {visibleFixes.map((f) => (
                  <li
                    key={f.recordId}
                    data-testid={`att-fix-${f.recordId}`}
                    className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 bg-white rounded-lg border border-amber-200 px-3 py-2"
                  >
                    <span className="text-sm text-slate-800">
                      <span className="font-bold">{displayName(f.name)}</span>
                      <span className="text-slate-500 text-xs ml-2">
                        {f.department ? getDeptName(f.department) : ''}
                      </span>
                      <span className="ml-2 font-mono">
                        {fmtDayLabel(f.date).split('（')[0]}{' '}
                        {fmtHm(f.clockIn || f.clockInAt, f.date)} 上班
                      </span>
                      {f.requestStatus !== undefined && (
                        <span
                          data-testid={`att-fix-status-${f.recordId}`}
                          className="block sm:inline sm:ml-2 text-xs font-bold text-slate-600"
                        >
                          {f.requestStatus === 'PENDING'
                            ? '已申請'
                            : typeof f.daysAgo === 'number' && f.daysAgo > 0
                              ? `等員工申請（已 ${f.daysAgo} 天）`
                              : '等員工申請'}
                        </span>
                      )}
                    </span>
                    {canResolve && canManageRow(f, blockedUserId) && (
                      <button
                        type="button"
                        data-testid={`att-resolve-btn-${f.recordId}`}
                        onClick={() => openResolveForFix(f)}
                        className="min-h-[44px] px-4 rounded-lg font-bold bg-amber-700 text-white hover:bg-amber-800"
                      >
                        補登下班
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {fixes.length > BANNER_PREVIEW && (
                <button
                  type="button"
                  data-testid="att-fix-more"
                  onClick={() => setBannerAll((v) => !v)}
                  className="mb-1 min-h-[44px] px-3 text-sm font-bold text-amber-900 underline underline-offset-2"
                >
                  {bannerAll ? '收合' : `顯示全部 ${fixes.length} 筆`}
                </button>
              )}
            </>
          )}
        </section>
      )}

      {/* 整天沒打卡（近 14 天）：員工回覆與補登進度，預設收合 */}
      {data.absentDays && data.absentDays.length > 0 && (
        <AbsentDaysPanel days={data.absentDays} getDeptName={getDeptName} />
      )}

      {/* 名單 */}
      {data.rows.length === 0 ? (
        <div data-testid="att-today-empty" className="py-10 text-center text-slate-500">
          目前沒有需要打卡的在職人員
        </div>
      ) : shown.length === 0 ? (
        <div data-testid="att-today-filter-empty" className="py-8 text-center text-slate-500">
          沒有符合的人
        </div>
      ) : (
        <>
          {clearMsg && !filter && (
            <div
              data-testid="att-all-clear"
              className="flex items-center gap-2 text-sm font-bold text-green-800"
            >
              <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
              目前沒有人沒到或遲到
            </div>
          )}
          {mainRows.length > 0 && (
            <ul
              data-testid="att-roster"
              aria-label="今日名單"
              className="rounded-lg border border-slate-200 bg-white overflow-hidden"
            >
              {mainRows.map((row) => {
                const g = rosterGroup(row);
                const heading =
                  g !== prevGroup ? { group: g, text: groupHeading(g, groupCounts[g] || 0) } : null;
                prevGroup = g;
                return renderRow(row, heading);
              })}
            </ul>
          )}
          {leaveRows.length > 0 && (
            <div>
              <button
                type="button"
                data-testid="att-leave-toggle"
                aria-expanded={leaveExpanded}
                onClick={() => setLeaveOpen((v) => !v)}
                className="min-h-[44px] px-3 inline-flex items-center gap-1.5 text-sm font-bold text-slate-700"
              >
                {leaveExpanded ? (
                  <ChevronDown className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <ChevronRight className="w-4 h-4" aria-hidden="true" />
                )}
                休假／排休 {leaveRows.length} 人
              </button>
              {leaveExpanded && (
                <ul
                  data-testid="att-leave-list"
                  aria-label="休假與排休名單"
                  className="rounded-lg border border-slate-200 bg-white overflow-hidden"
                >
                  {leaveRows.map((row) => renderRow(row, null))}
                </ul>
              )}
            </div>
          )}
        </>
      )}

      {noFixedList.length > 0 && (
        <p data-testid="att-nofixed-note" className="px-1 text-sm text-slate-600">
          已標為不用設時間：
          {noFixedList.map((d) => `${getDeptName(d.id)}（${d.count} 人）`).join('、')}
          ，不判遲到與沒到
        </p>
      )}

      {resolveTarget && (
        <ResolveSheet
          target={resolveTarget}
          onClose={() => setResolveTarget(null)}
          onDone={() => {
            setResolveTarget(null);
            void load(true);
          }}
          onStale={() => void load(true)}
        />
      )}
      {rulesOpen && (
        <ShiftRulesSheet
          departments={departments}
          onClose={() => setRulesOpen(false)}
          onSaved={() => {
            setHintGen((n) => n + 1);
            void load(true);
          }}
          focusDeptId={rulesFocus}
        />
      )}
    </div>
  );
}
