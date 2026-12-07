import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, RefreshCw, Settings } from 'lucide-react';
import { DepartmentDef } from '../../types';
import { api } from '../../services/api';
import { LEAVE_TYPES, normalizeLeaveType } from '../leave/leaveModel';
import { ResolveSheet, ResolveTarget } from './ResolveSheet';
import { ShiftRulesSheet } from './ShiftRulesSheet';
import {
  COUNT_CARDS,
  CountKey,
  PendingFix,
  TodayResponse,
  TodayRow,
  countValue,
  fmtDayLabel,
  fmtHm,
  lateText,
  matchesCount,
  rosterGroup,
  rowStatus,
  sortRoster,
  canManageRow,
  displayName,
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
}: TodayBoardProps) {
  const [data, setData] = useState<TodayResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<CountKey | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [bannerAll, setBannerAll] = useState(false);
  const [resolveTarget, setResolveTarget] = useState<ResolveTarget | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const seq = useRef(0);

  const load = useCallback(
    async (silent: boolean) => {
      const mine = ++seq.current;
      if (!silent) setLoading(true);
      try {
        const res = await api.attendance.getToday(filterDept);
        if (mine !== seq.current) return;
        setData(res);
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

  const sorted = useMemo(() => (data ? sortRoster(data.rows) : []), [data]);
  const shown = useMemo(
    () => (filter ? sorted.filter((r) => matchesCount(r, filter)) : sorted),
    [sorted, filter]
  );
  const mainRows = shown.filter((r) => rosterGroup(r) !== 'leave');
  const leaveRows = shown.filter((r) => rosterGroup(r) === 'leave');
  const leaveExpanded = leaveOpen || filter === 'leave';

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

  const renderRow = (row: TodayRow) => {
    const st = rowStatus(row);
    const late = lateText(row);
    const leaveType = row.state === 'ON_LEAVE' ? leaveLabel(row.leave?.type) : null;
    return (
      <li
        key={row.userId}
        data-testid={`att-row-${row.userId}`}
        data-state={row.state}
        data-group={rosterGroup(row)}
        className="px-4 py-3 border-b border-slate-100 last:border-b-0 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
      >
        <div className="min-w-0">
          <div className="flex items-baseline gap-2 flex-wrap">
            <span className="font-bold text-slate-800">{displayName(row.name)}</span>
            <span className="text-xs text-slate-500">
              {row.department ? getDeptName(row.department) : ''}
            </span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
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
              <span className="text-xs text-slate-500" data-testid={`att-leave-type-${row.userId}`}>
                {leaveType}
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center justify-between sm:justify-end gap-3">
          <div className="text-sm text-slate-600">
            <span className="text-xs text-slate-500 mr-1">第一次打卡</span>
            <span data-testid={`att-first-in-${row.userId}`} className="font-mono font-bold">
              {fmtHm(row.firstClockInAt, data?.date)}
            </span>
          </div>
          {row.state === 'MISSING' &&
            row.missingRecordId &&
            canResolve &&
            canManageRow(row, blockedUserId) && (
              <button
                type="button"
                data-testid={`att-row-resolve-${row.userId}`}
                onClick={() => openResolveForRow(row)}
                className="min-h-[44px] px-4 rounded-lg font-bold bg-amber-500 text-white hover:bg-amber-600"
              >
                補登下班
              </button>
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

  return (
    <div data-testid="att-board" className="p-4 space-y-4">
      {/* 標題列 */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 data-testid="att-today-title" className="text-lg font-bold text-slate-800">
          今天 {fmtDayLabel(data.date)}
        </h3>
        <div className="flex gap-2">
          <button
            type="button"
            data-testid="att-today-refresh"
            onClick={() => void load(true)}
            className="min-h-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm font-bold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            重新整理
          </button>
          {canSetRules && (
            <button
              type="button"
              data-testid="att-shift-btn"
              onClick={() => setRulesOpen(true)}
              className="min-h-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm font-bold text-slate-700 hover:bg-slate-50 inline-flex items-center gap-1.5"
            >
              <Settings className="w-4 h-4" aria-hidden="true" />
              上班時間設定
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

      {/* 計數卡 */}
      <div role="group" aria-label="今日出勤計數" className="grid grid-cols-3 sm:grid-cols-6 gap-2">
        {COUNT_CARDS.map((c) => {
          const active = filter === c.key;
          return (
            <button
              key={c.key}
              type="button"
              data-testid={`att-count-${c.key}`}
              aria-pressed={active}
              onClick={() => setFilter(active ? null : c.key)}
              className={`min-h-[64px] rounded-lg border p-2 text-center transition ${
                active
                  ? 'border-blue-600 bg-blue-50 ring-2 ring-blue-200'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="text-xs font-bold text-slate-600">{c.label}</div>
              <div
                data-testid={`att-count-${c.key}-value`}
                className={`text-2xl font-black ${c.tone}`}
              >
                {countValue(data.summary, c.key)}
              </div>
            </button>
          );
        })}
      </div>
      {filter && (
        <div className="flex items-center gap-2 text-sm text-slate-600">
          <span data-testid="att-filter-note">
            只顯示「{COUNT_CARDS.find((c) => c.key === filter)?.label}」
            {filter === 'missing' ? '（今天的；近 30 天全部見下方橫幅）' : ''}
          </span>
          <button
            type="button"
            data-testid="att-filter-clear"
            onClick={() => setFilter(null)}
            className="min-h-[44px] px-3 text-sm font-bold text-blue-700 underline underline-offset-2"
          >
            顯示全部
          </button>
        </div>
      )}

      {/* 待補登橫幅（近 30 天） */}
      {fixes.length > 0 && (
        <section
          data-testid="att-fix-banner"
          aria-label="待補登"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3"
        >
          <div className="flex items-center gap-2 font-bold text-amber-900">
            <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
            <span data-testid="att-fix-banner-title">
              有 {fixes.length} 筆忘記簽退待補登（近 30 天）
            </span>
          </div>
          <ul className="mt-2 space-y-2">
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
                    {fmtDayLabel(f.date).split('（')[0]} {fmtHm(f.clockIn || f.clockInAt, f.date)}{' '}
                    上班
                  </span>
                </span>
                {canResolve && canManageRow(f, blockedUserId) && (
                  <button
                    type="button"
                    data-testid={`att-resolve-btn-${f.recordId}`}
                    onClick={() => openResolveForFix(f)}
                    className="min-h-[44px] px-4 rounded-lg font-bold bg-amber-500 text-white hover:bg-amber-600"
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
              className="mt-2 min-h-[44px] px-3 text-sm font-bold text-amber-900 underline underline-offset-2"
            >
              {bannerAll ? '收合' : `顯示全部 ${fixes.length} 筆`}
            </button>
          )}
        </section>
      )}

      {/* 名單 */}
      {data.rows.length === 0 ? (
        <div data-testid="att-today-empty" className="py-10 text-center text-slate-500">
          目前沒有需要打卡的在職人員
        </div>
      ) : shown.length === 0 ? (
        <div data-testid="att-today-filter-empty" className="py-8 text-center text-slate-500">
          {filter === 'missing' ? '今天沒有待補登的人；近 30 天待補登請看上方橫幅' : '沒有符合的人'}
        </div>
      ) : (
        <>
          {mainRows.length > 0 && (
            <ul
              data-testid="att-roster"
              aria-label="今日名單"
              className="rounded-lg border border-slate-200 bg-white overflow-hidden"
            >
              {mainRows.map(renderRow)}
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
                  {leaveRows.map(renderRow)}
                </ul>
              )}
            </div>
          )}
        </>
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
          onSaved={() => void load(true)}
        />
      )}
    </div>
  );
}
