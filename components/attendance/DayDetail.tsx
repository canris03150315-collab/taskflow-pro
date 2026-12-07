import {
  MutableRefObject,
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { ChevronDown, ChevronRight, MapPin } from 'lucide-react';
import { AttendanceRecord } from '../../types';
import { api } from '../../services/api';
import { useToast } from '../Toast';
import { showConfirm } from '../../utils/dialogService';
import { EditRecordSheet } from './EditRecordSheet';
import { ResolveSheet, ResolveTarget } from './ResolveSheet';
import {
  DAY_PRESET_RANGE_MAX,
  DaysResponse,
  DaysSummary,
  DayRow,
  DayShift,
  dayExportRow,
  dayHasProblem,
  dayStatus,
  fmtDayLabel,
  fmtDuration,
  fmtHm,
  lateText,
  dayMatchesCard,
  problemDayCount,
  DayCardFilter,
  minutesCellText,
  rangeDays,
  canManageRow,
  displayName,
  userOptionsOf,
} from './attendanceModel';

interface DayDetailProps {
  /** 'ALL' 或部門 id */
  filterDept: string;
  startDate: string;
  endDate: string;
  reloadKey: number;
  getDeptName: (deptId: string) => string;
  /** BOSS／MANAGER／SUPERVISOR：補登下班、刪除 */
  canManual: boolean;
  /** 只有 BOSS：編輯 */
  canEdit: boolean;
  /** 主管不能處理自己的紀錄：不顯示補登與刪除（後端也會擋） */
  blockedUserId?: string;
  /** 外層「匯出 Excel」按下時取目前畫面上（含篩選）的匯出列 */
  exportRef: MutableRefObject<(() => Record<string, string | number>[]) | null>;
  /** 目前畫面上要匯出的列數與是否篩選過（外層匯出鈕的文字用） */
  onExportInfo?: (info: { count: number; filtered: boolean } | null) => void;
}

const PAGE = 100;

const EMPTY_SUMMARY: DaysSummary = {
  attendanceDays: 0,
  totalMinutes: 0,
  avgMinutes: 0,
  pendingCount: 0,
  manualCount: 0,
  lateCount: 0,
};

const Chip = ({
  testId,
  className,
  children,
}: {
  testId?: string;
  className: string;
  children: ReactNode;
}) => (
  <span
    data-testid={testId}
    className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-bold whitespace-nowrap ${className}`}
  >
    {children}
  </span>
);

const shiftOutText = (s: DayShift, rowDate: string): string =>
  s.pending ? '待補登' : s.open ? '未簽退' : fmtHm(s.clockOut, rowDate);

/** 紀錄明細（計畫 4.5、4.9）：一人一天一列，展開看當日各筆；數字全取後端 GET /days */
export function DayDetail({
  filterDept,
  startDate,
  endDate,
  reloadKey,
  getDeptName,
  canManual,
  canEdit,
  blockedUserId,
  exportRef,
  onExportInfo,
}: DayDetailProps) {
  const toast = useToast();
  const [data, setData] = useState<DaysResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [userId, setUserId] = useState('ALL');
  const [onlyProblems, setOnlyProblems] = useState(false);
  // C3b：點統計卡（待補登／遲到）篩名單，再點一次取消
  const [cardFilter, setCardFilter] = useState<DayCardFilter | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [limit, setLimit] = useState(PAGE);
  const [actionError, setActionError] = useState<string | null>(null);
  const [resolveTarget, setResolveTarget] = useState<ResolveTarget | null>(null);
  const [editTarget, setEditTarget] = useState<{
    row: DayRow;
    shift: DayShift;
    note: string;
  } | null>(null);
  // 位置、補登原因不在 /days 裡：第一次展開或編輯時才讀一次整份紀錄（失敗就當沒有）
  const [history, setHistory] = useState<Record<string, AttendanceRecord> | null>(null);
  const historyPromise = useRef<Promise<Record<string, AttendanceRecord> | null> | null>(null);
  const seq = useRef(0);

  const rangeCount = rangeDays(startDate, endDate);
  const rangeError =
    rangeCount === null || rangeCount < 1
      ? '日期範圍有誤，請確認起訖日期'
      : rangeCount > DAY_PRESET_RANGE_MAX
        ? `日期範圍最長 ${DAY_PRESET_RANGE_MAX} 天，請縮短區間`
        : null;

  const load = useCallback(
    async (silent: boolean) => {
      if (rangeError) return;
      const mine = ++seq.current;
      if (!silent) setLoading(true);
      try {
        const res = await api.attendance.getDays({
          from: startDate,
          to: endDate,
          department: filterDept,
        });
        if (mine !== seq.current) return;
        setData(res);
        setError(null);
      } catch (e: any) {
        if (mine !== seq.current) return;
        setError(e?.message || '載入出勤紀錄失敗');
      } finally {
        if (mine === seq.current) setLoading(false);
      }
    },
    [startDate, endDate, filterDept, rangeError]
  );

  useEffect(() => {
    setLimit(PAGE);
    void load(false);
  }, [load, reloadKey]);

  const ensureHistory = useCallback(() => {
    if (!historyPromise.current) {
      historyPromise.current = api.attendance
        .getHistory()
        .then((list) => {
          const map: Record<string, AttendanceRecord> = {};
          for (const r of list) map[r.id] = r;
          setHistory(map);
          return map;
        })
        .catch(() => null); // 位置與原因只是輔助資訊，讀不到就不顯示
    }
    return historyPromise.current;
  }, []);

  const userOptions = useMemo(() => {
    return userOptionsOf(data?.rows || []);
  }, [data]);

  const filtered = useMemo(() => {
    let rows = data?.rows || [];
    if (userId !== 'ALL') rows = rows.filter((r) => r.userId === userId);
    if (onlyProblems) rows = rows.filter(dayHasProblem);
    if (cardFilter) rows = rows.filter((r) => dayMatchesCard(r, cardFilter));
    return rows;
  }, [data, userId, onlyProblems, cardFilter]);

  const problemN = useMemo(
    () =>
      problemDayCount(
        userId === 'ALL' ? data?.rows || [] : (data?.rows || []).filter((r) => r.userId === userId)
      ),
    [data, userId]
  );

  const summary: DaysSummary = useMemo(() => {
    if (!data) return EMPTY_SUMMARY;
    return userId === 'ALL' ? data.summary : data.byUser[userId] || EMPTY_SUMMARY;
  }, [data, userId]);

  // 匯出鈕要寫明匯出幾列、是不是篩選後的
  const isFiltered = userId !== 'ALL' || onlyProblems || cardFilter !== null;
  useEffect(() => {
    onExportInfo?.({ count: filtered.length, filtered: isFiltered });
    return () => onExportInfo?.(null);
  }, [onExportInfo, filtered.length, isFiltered]);

  // 匯出用：目前畫面上的（含篩選）全部列，不受「顯示更多」分頁影響
  useEffect(() => {
    exportRef.current = () =>
      filtered.map((r) => dayExportRow(r, r.department ? getDeptName(r.department) : ''));
    return () => {
      exportRef.current = null;
    };
  }, [exportRef, filtered, getDeptName]);

  const toggle = (key: string) => {
    ensureHistory();
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const openResolve = (row: DayRow, shift: DayShift) =>
    setResolveTarget({
      recordId: shift.id,
      userName: displayName(row.name),
      deptName: row.department ? getDeptName(row.department) : '',
      date: row.date,
      clockIn: shift.clockIn,
    });

  const openEdit = async (row: DayRow, shift: DayShift) => {
    const map = await ensureHistory();
    setEditTarget({ row, shift, note: map?.[shift.id]?.manualReason || '' });
  };

  const handleDelete = async (row: DayRow, shift: DayShift) => {
    setActionError(null);
    const ok = await showConfirm(
      `確定要刪除 ${displayName(row.name)} ${fmtDayLabel(row.date)} 的這筆打卡記錄嗎？此操作無法復原。`
    );
    if (!ok) return;
    try {
      await api.attendance.delete(shift.id);
      toast.success('打卡記錄已刪除');
      historyPromise.current = null;
      setHistory(null);
      await load(true);
    } catch (e: any) {
      setActionError(e?.message || '刪除失敗');
    }
  };

  const afterChange = () => {
    historyPromise.current = null;
    setHistory(null);
    void load(true);
  };

  const sumCards: { id: string; label: string; value: string; tone: string }[] = [
    {
      id: 'days',
      label: '出勤天數',
      value: `${summary.attendanceDays} 天`,
      tone: 'text-blue-700',
    },
    {
      id: 'total',
      label: '總工時',
      value: fmtDuration(summary.totalMinutes),
      tone: 'text-emerald-700',
    },
    {
      id: 'avg',
      label: '平均工時',
      value: fmtDuration(summary.avgMinutes),
      tone: 'text-indigo-600',
    },
    {
      id: 'pending',
      label: '待補登',
      value: `${summary.pendingCount} 筆`,
      tone: 'text-amber-700',
    },
    { id: 'manual', label: '補登', value: `${summary.manualCount} 筆`, tone: 'text-slate-700' },
    { id: 'late', label: '遲到', value: `${summary.lateCount} 次`, tone: 'text-orange-700' },
  ];

  if (rangeError) {
    return (
      <div
        role="alert"
        data-testid="att-detail-range-error"
        className="m-4 p-4 rounded-lg bg-orange-50 border border-orange-200 text-sm text-orange-800"
      >
        {rangeError}
      </div>
    );
  }

  if (loading && !data) {
    return (
      <div
        data-testid="att-detail-loading"
        role="status"
        aria-label="載入出勤紀錄"
        className="p-4 space-y-3"
      >
        <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="h-16 bg-slate-100 rounded-lg animate-pulse" />
          ))}
        </div>
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-14 bg-slate-100 rounded-lg animate-pulse" />
        ))}
      </div>
    );
  }

  if (!data) {
    return (
      <div
        role="alert"
        data-testid="att-detail-load-error"
        className="m-4 p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 flex items-center justify-between gap-3"
      >
        <span>{error || '載入出勤紀錄失敗'}</span>
        <button
          type="button"
          data-testid="att-detail-retry"
          onClick={() => void load(false)}
          className="min-h-[44px] px-4 rounded-lg border border-red-300 bg-white font-bold whitespace-nowrap"
        >
          重新載入
        </button>
      </div>
    );
  }

  const visible = filtered.slice(0, limit);

  return (
    <div data-testid="att-detail" className="p-4 space-y-4">
      {/* 篩選列 */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="flex items-center gap-2">
          <label htmlFor="att-detail-user" className="text-sm text-slate-600 whitespace-nowrap">
            員工
          </label>
          <select
            id="att-detail-user"
            data-testid="att-detail-user"
            value={userId}
            onChange={(e) => setUserId(e.target.value)}
            className="min-h-[44px] px-3 border border-slate-300 rounded-lg text-sm bg-white focus:ring-2 focus:ring-blue-500"
          >
            <option value="ALL">全部員工</option>
            {userOptions.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <label className="inline-flex items-center gap-2 min-h-[44px] text-sm font-bold text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={onlyProblems}
            onChange={(e) => setOnlyProblems(e.target.checked)}
            data-testid="att-filter-problem"
            className="w-5 h-5"
          />
          只看有問題（{problemN}）
        </label>
      </div>

      {error && (
        <div
          role="alert"
          data-testid="att-detail-stale-error"
          className="p-3 rounded-lg bg-orange-50 border border-orange-200 text-sm text-orange-800"
        >
          更新失敗（{error}），目前顯示的是上一次載入的資料。
        </div>
      )}
      {actionError && (
        <div
          role="alert"
          data-testid="att-detail-action-error"
          className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700"
        >
          {actionError}
        </div>
      )}

      {/* 統計卡 */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2">
        {sumCards.map((c) => {
          const key: DayCardFilter | null = c.id === 'pending' || c.id === 'late' ? c.id : null;
          const inner = (
            <>
              <div className="text-xs text-slate-500 mb-1">{c.label}</div>
              <div data-testid={`att-sum-${c.id}-value`} className={`text-xl font-bold ${c.tone}`}>
                {c.value}
              </div>
            </>
          );
          if (!key) {
            return (
              <div
                key={c.id}
                data-testid={`att-sum-${c.id}`}
                className="bg-white rounded-lg p-3 border border-slate-200"
              >
                {inner}
              </div>
            );
          }
          const count = key === 'pending' ? summary.pendingCount : summary.lateCount;
          const on = cardFilter === key;
          return (
            <button
              key={c.id}
              type="button"
              data-testid={`att-sum-${c.id}`}
              aria-pressed={on}
              aria-disabled={count === 0}
              onClick={() => {
                if (count === 0) return;
                setCardFilter(on ? null : key);
                setLimit(PAGE);
              }}
              className={`text-left rounded-lg p-3 border min-h-[44px] ${
                on ? 'bg-blue-50 border-blue-500 ring-2 ring-blue-200' : 'bg-white border-slate-200'
              } ${count === 0 ? 'cursor-default' : 'hover:bg-slate-50 cursor-pointer'}`}
            >
              {inner}
              {on && <div className="text-xs font-bold text-blue-700 mt-1">篩選中，再點取消</div>}
            </button>
          );
        })}
      </div>

      {/* 列表 */}
      {data.rows.length === 0 ? (
        <div data-testid="att-detail-empty" className="py-10 text-center text-slate-500">
          這段期間沒有出勤紀錄
        </div>
      ) : filtered.length === 0 ? (
        <div data-testid="att-detail-filter-empty" className="py-8 text-center text-slate-500">
          沒有符合條件的紀錄
          <div>
            <button
              type="button"
              onClick={() => {
                setUserId('ALL');
                setOnlyProblems(false);
                setCardFilter(null);
              }}
              className="mt-2 min-h-[44px] px-3 text-sm font-bold text-blue-700 underline underline-offset-2"
            >
              清除篩選
            </button>
          </div>
        </div>
      ) : (
        <>
          <ul
            data-testid="att-day-list"
            aria-label="一人一天出勤紀錄"
            className="rounded-lg border border-slate-200 bg-white overflow-hidden"
          >
            {visible.map((row) => {
              const key = `${row.userId}|${row.date}`;
              const open = expanded.has(key);
              const st = dayStatus(row);
              const late = lateText(row);
              const firstPending = row.shifts.find((s) => s.pending);
              const idKey = `${row.userId}-${row.date}`;
              return (
                <li
                  key={key}
                  data-testid={`att-day-row-${idKey}`}
                  data-pending={row.pending ? '1' : '0'}
                  className="border-b border-slate-100 last:border-b-0"
                >
                  <div className="px-4 py-3 flex flex-col md:flex-row md:items-center gap-2 md:gap-4">
                    <button
                      type="button"
                      data-testid={`att-day-toggle-${idKey}`}
                      aria-expanded={open}
                      onClick={() => toggle(key)}
                      className="md:w-60 min-h-[44px] flex items-center gap-2 text-left"
                    >
                      {open ? (
                        <ChevronDown
                          className="w-4 h-4 shrink-0 text-slate-500"
                          aria-hidden="true"
                        />
                      ) : (
                        <ChevronRight
                          className="w-4 h-4 shrink-0 text-slate-500"
                          aria-hidden="true"
                        />
                      )}
                      <span className="min-w-0">
                        <span className="block font-bold text-slate-800">
                          {displayName(row.name)}
                        </span>
                        <span className="block text-xs text-slate-500">
                          {fmtDayLabel(row.date)} ·{' '}
                          {row.department ? getDeptName(row.department) : ''}
                        </span>
                      </span>
                    </button>

                    <div className="flex flex-wrap items-center gap-1.5 md:flex-1">
                      <Chip testId={`att-day-state-${idKey}`} className={st.chip}>
                        {st.label}
                      </Chip>
                      {late && (
                        <Chip
                          testId={`att-day-late-${idKey}`}
                          className="bg-orange-100 text-orange-800"
                        >
                          {late}
                        </Chip>
                      )}
                      {row.hasManual && (
                        <Chip
                          testId={`att-day-manual-${idKey}`}
                          className="bg-white text-slate-700 border border-slate-300"
                        >
                          補登{row.manualCount > 1 ? ` ${row.manualCount}` : ''}
                        </Chip>
                      )}
                      {row.mismatch && (
                        <Chip
                          testId={`att-day-mismatch-${idKey}`}
                          className="bg-red-50 text-red-700 border border-red-300"
                        >
                          工時與時間不符
                        </Chip>
                      )}
                      {row.timeError && (
                        <Chip
                          testId={`att-day-timeerror-${idKey}`}
                          className="bg-red-50 text-red-700 border border-red-300"
                        >
                          時間異常
                        </Chip>
                      )}
                      {row.halfLeave && <Chip className="bg-blue-100 text-blue-800">半天假</Chip>}
                    </div>

                    <div className="flex items-center gap-4 text-sm text-slate-700">
                      <span>
                        <span className="text-xs text-slate-500 mr-1">上班</span>
                        <span data-testid={`att-day-in-${idKey}`} className="font-mono font-bold">
                          {fmtHm(row.firstClockIn, row.date)}
                        </span>
                      </span>
                      <span>
                        <span className="text-xs text-slate-500 mr-1">下班</span>
                        <span data-testid={`att-day-out-${idKey}`} className="font-mono font-bold">
                          {row.pending && !row.done
                            ? '待補登'
                            : row.working
                              ? '未簽退'
                              : fmtHm(row.lastClockOut, row.date)}
                        </span>
                      </span>
                      <span>
                        <span className="text-xs text-slate-500 mr-1">工時</span>
                        <span data-testid={`att-day-minutes-${idKey}`} className="font-bold">
                          {minutesCellText(row)}
                        </span>
                      </span>
                    </div>

                    {row.pending &&
                      firstPending &&
                      canManual &&
                      canManageRow(row, blockedUserId) && (
                        <button
                          type="button"
                          data-testid={`att-resolve-btn-${firstPending.id}`}
                          onClick={() => openResolve(row, firstPending)}
                          className="min-h-[44px] px-4 rounded-lg font-bold bg-amber-700 text-white hover:bg-amber-800 whitespace-nowrap"
                        >
                          補登下班
                        </button>
                      )}
                  </div>

                  {open && (
                    <ul
                      data-testid={`att-day-shifts-${idKey}`}
                      aria-label={`${displayName(row.name)} ${fmtDayLabel(row.date)} 的各筆打卡`}
                      className="bg-slate-50 border-t border-slate-100 px-4 py-2 space-y-2"
                    >
                      {row.shifts.map((s) => {
                        const rec = history ? history[s.id] : undefined;
                        return (
                          <li
                            key={s.id}
                            data-testid={`att-day-shift-${s.id}`}
                            className="bg-white rounded-lg border border-slate-200 px-3 py-2 flex flex-col md:flex-row md:items-center gap-2 md:gap-4"
                          >
                            <div className="flex items-center gap-4 text-sm text-slate-700 flex-1 flex-wrap">
                              <span>
                                <span className="text-xs text-slate-500 mr-1">上班</span>
                                <span className="font-mono font-bold">
                                  {fmtHm(s.clockIn, row.date)}
                                </span>
                              </span>
                              <span>
                                <span className="text-xs text-slate-500 mr-1">下班</span>
                                <span className="font-mono font-bold">
                                  {shiftOutText(s, row.date)}
                                </span>
                              </span>
                              <span>
                                <span className="text-xs text-slate-500 mr-1">工時</span>
                                <span className="font-bold">
                                  {minutesCellText({
                                    pending: s.pending,
                                    working: s.open,
                                    minutes: s.pending ? 0 : s.minutes,
                                  })}
                                </span>
                              </span>
                              {s.pending && (
                                <Chip className="bg-amber-100 text-amber-800">待補登</Chip>
                              )}
                              {s.manual && (
                                <Chip className="bg-white text-slate-700 border border-slate-300">
                                  補登
                                </Chip>
                              )}
                              {s.mismatch && (
                                <Chip className="bg-red-50 text-red-700 border border-red-300">
                                  工時與時間不符
                                </Chip>
                              )}
                              {s.timeError && (
                                <Chip className="bg-red-50 text-red-700 border border-red-300">
                                  時間異常
                                </Chip>
                              )}
                              {rec && rec.locationLat != null && rec.locationLng != null && (
                                <a
                                  href={`https://www.google.com/maps?q=${rec.locationLat},${rec.locationLng}`}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  data-testid={`att-day-shift-map-${s.id}`}
                                  className="inline-flex items-center gap-1 min-h-[44px] px-2 text-xs font-bold text-blue-700 hover:bg-blue-50 rounded"
                                >
                                  <MapPin className="w-4 h-4" aria-hidden="true" />
                                  查看打卡地點
                                </a>
                              )}
                            </div>
                            {s.manual && rec?.manualReason && (
                              <span className="text-xs text-slate-600">
                                原因：{rec.manualReason}
                              </span>
                            )}
                            <div className="flex gap-2">
                              {s.pending && canManual && canManageRow(row, blockedUserId) && (
                                <button
                                  type="button"
                                  data-testid={`att-day-shift-resolve-${s.id}`}
                                  onClick={() => openResolve(row, s)}
                                  className="min-h-[44px] px-3 rounded-lg text-sm font-bold bg-amber-700 text-white hover:bg-amber-800"
                                >
                                  補登下班
                                </button>
                              )}
                              {canEdit && (
                                <button
                                  type="button"
                                  data-testid={`att-edit-btn-${s.id}`}
                                  onClick={() => void openEdit(row, s)}
                                  className="min-h-[44px] px-3 rounded-lg text-sm font-bold bg-blue-100 text-blue-700 hover:bg-blue-200"
                                >
                                  編輯
                                </button>
                              )}
                              {canManual && canManageRow(row, blockedUserId) && (
                                <button
                                  type="button"
                                  data-testid={`att-delete-btn-${s.id}`}
                                  onClick={() => void handleDelete(row, s)}
                                  className="min-h-[44px] px-3 rounded-lg text-sm font-bold bg-red-100 text-red-700 hover:bg-red-200"
                                >
                                  刪除
                                </button>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
          {filtered.length > limit && (
            <div className="text-center">
              <button
                type="button"
                data-testid="att-detail-more"
                onClick={() => setLimit((n) => n + PAGE)}
                className="min-h-[44px] px-4 rounded-lg border border-slate-300 bg-white text-sm font-bold text-slate-700 hover:bg-slate-50"
              >
                顯示更多（還有 {filtered.length - limit} 列）
              </button>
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
            afterChange();
          }}
          onStale={afterChange}
        />
      )}
      {editTarget && (
        <EditRecordSheet
          row={editTarget.row}
          shift={editTarget.shift}
          initialNote={editTarget.note}
          onClose={() => setEditTarget(null)}
          onSaved={afterChange}
        />
      )}
    </div>
  );
}
