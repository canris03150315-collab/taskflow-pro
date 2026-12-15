import { Fragment, useEffect, useMemo, useState, ReactNode } from 'react';
import { Check, Inbox, Loader2, Search, X as XIcon } from 'lucide-react';
import { User, DepartmentDef } from '../../types';
import {
  LeaveRequest,
  ScheduleRequest,
  LEAVE_TYPES,
  normalizeLeaveType,
  isPendingLeave,
  isPastMonthSchedule,
  getDaysInMonth,
  parseSelectedDays,
  formatLeaveDates,
  formatScheduleMonth,
  formatDayList,
  yearMonthKey,
  StaffingResult,
  formatStaffingHint,
} from './leaveModel';
import { StatusChip } from './parts/StatusChip';
import { CardMenu, MenuItem } from './parts/CardMenu';
import { PunchFixReviewCard } from '../attendance/PunchFixReviewCard';
import { PunchFixReviewItem, canSeePunchReview } from '../attendance/punchFixModel';

type StatusView = 'pending' | 'done';
type KindFilter = 'all' | 'leave' | 'schedule' | 'punch';

interface InboxItem {
  key: string; // 'leave:<id>' | 'schedule:<id>' | 'punch:<id>'
  kind: 'leave' | 'schedule' | 'punch';
  ownerId: string;
  deptId: string;
  status: string;
  dateKey: string; // 排序用：請假 start_date／排休該月 1 日
  leave?: LeaveRequest;
  schedule?: ScheduleRequest;
  punch?: PunchFixReviewItem;
}

const DONE_PAGE = 30;

interface ReviewInboxTabProps {
  currentUser: User;
  users: User[];
  departments: DepartmentDef[];
  leaves: LeaveRequest[];
  schedules: ScheduleRequest[];
  reviewScope: 'ALL' | 'DEPT' | 'NONE';
  canReviewItem: (ownerId: string) => boolean;
  /** 本次檢視中剛處理過的單（動作後卡片留在原位，直到切換篩選／換分頁／重新載入） */
  handledKeys: Set<string>;
  onClearHandled: () => void;
  pendingByDept: (deptId: string) => number;
  getUserName: (userId: string) => string;
  getDeptName: (deptId: string) => string;
  onApproveLeave: (leave: LeaveRequest) => Promise<boolean | void>;
  onApproveSchedule: (schedule: ScheduleRequest) => Promise<boolean | void>;
  onReject: (kind: 'leave' | 'schedule', id: string) => void;
  onEditSchedule: (schedule: ScheduleRequest) => void;
  onDeleteSchedule: (schedule: ScheduleRequest) => void;
  onCancelApprovedLeave: (leave: LeaveRequest) => void;
  /** 待審單的「批准後人力」（鍵為 'leave:<id>'／'schedule:<id>'）；LeavePage 算好傳入 */
  staffingByKey: Record<string, StaffingResult>;
  /** 目前人力足夠、可批次批准的單（pickBatchApprovable 的結果） */
  batchPickKeys: Set<string>;
  /** 批次批准進行中：鎖住批次鈕與所有單張批准／駁回鈕 */
  batchBusy: boolean;
  onBatchApprove: (keys: string[]) => void;
  /** 補登申請（已與剛處理過的合併；伺服器已依權限過濾，這裡不套請假的審核權限） */
  punchFixes: PunchFixReviewItem[];
  /** 補登卡片內的提示（鍵為申請編號） */
  punchNotes: Record<string, string>;
  onApprovePunch: (fix: PunchFixReviewItem) => Promise<boolean | void>;
  onRejectPunch: (fix: PunchFixReviewItem) => void;
  /** 切到「已處理」時通知 LeavePage（第一次才會去抓補登的已處理清單） */
  onOpenDone: () => void;
}

const btn =
  'min-h-[44px] px-4 rounded-lg font-bold text-sm transition inline-flex items-center justify-center gap-1 whitespace-nowrap';

const chipBtn = (active: boolean) =>
  `min-h-[44px] px-4 rounded-lg font-bold text-sm transition ${
    active ? 'bg-blue-100 text-blue-800' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
  }`;

const fmtSent = (iso?: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export function ReviewInboxTab(props: ReviewInboxTabProps) {
  const {
    currentUser,
    users,
    departments,
    leaves,
    schedules,
    reviewScope,
    canReviewItem,
    handledKeys,
    onClearHandled,
    pendingByDept,
    getUserName,
    getDeptName,
  } = props;

  const [statusView, setStatusView] = useState<StatusView>('pending');
  const [kind, setKind] = useState<KindFilter>('all');
  const [leaveType, setLeaveType] = useState('all');
  const [dept, setDept] = useState('all');
  const [search, setSearch] = useState('');
  const [doneLimit, setDoneLimit] = useState(DONE_PAGE);

  // 切換篩選時，剛處理過的卡片才離開「待審」
  useEffect(() => {
    onClearHandled();
    setDoneLimit(DONE_PAGE);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusView, kind, leaveType]);

  useEffect(() => {
    if (statusView === 'done') props.onOpenDone();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusView]);

  const items = useMemo<InboxItem[]>(() => {
    const out: InboxItem[] = [];
    for (const l of leaves) {
      if (!canReviewItem(l.user_id)) continue;
      out.push({
        key: `leave:${l.id}`,
        kind: 'leave',
        ownerId: l.user_id,
        deptId: l.department_id,
        status: l.status,
        dateKey: l.start_date,
        leave: l,
      });
    }
    for (const s of schedules) {
      if (!canReviewItem(s.user_id)) continue;
      out.push({
        key: `schedule:${s.id}`,
        kind: 'schedule',
        ownerId: s.user_id,
        deptId: s.department_id,
        status: s.status,
        dateKey: `${yearMonthKey(s.year, s.month)}-01`,
        schedule: s,
      });
    }
    for (const f of props.punchFixes) {
      out.push({
        key: `punch:${f.id}`,
        kind: 'punch',
        ownerId: f.userId,
        deptId: f.department,
        status: f.status,
        dateKey: f.date,
        punch: f,
      });
    }
    return out;
  }, [leaves, schedules, canReviewItem, props.punchFixes]);

  const nameOf = (it: InboxItem) =>
    it.kind === 'punch' ? it.punch!.userName || getUserName(it.ownerId) : getUserName(it.ownerId);

  const isPendingItem = (it: InboxItem) =>
    it.kind === 'leave' ? isPendingLeave(it.status) : it.status === 'PENDING';
  const isDoneItem = (it: InboxItem) =>
    it.kind === 'punch'
      ? it.status === 'APPROVED' || it.status === 'REJECTED' || it.status === 'SUPERSEDED'
      : it.status === 'APPROVED' || it.status === 'REJECTED' || it.status === 'CANCELLED';

  const q = search.trim().toLowerCase();
  const visible = useMemo(() => {
    const list = items.filter((it) => {
      if (kind !== 'all' && it.kind !== kind) return false;
      if (kind === 'leave' && leaveType !== 'all') {
        if (normalizeLeaveType(it.leave!.leave_type) !== leaveType) return false;
      }
      if (reviewScope === 'ALL' && dept !== 'all' && it.deptId !== dept) return false;
      if (q && !(nameOf(it) || '').toLowerCase().includes(q)) return false;
      return statusView === 'pending'
        ? isPendingItem(it) || handledKeys.has(it.key)
        : isDoneItem(it);
    });
    const asc = statusView === 'pending';
    return list.sort((a, b) => {
      // 組內待審在前，再依休假日期排序
      // 剛處理過的卡片視同待審，才會留在原位不往下掉
      const inPending = (it: InboxItem) =>
        statusView === 'pending' && (isPendingItem(it) || handledKeys.has(it.key));
      const pa = Number(inPending(a)),
        pb = Number(inPending(b));
      if (pa !== pb) return pb - pa;
      return asc ? a.dateKey.localeCompare(b.dateKey) : b.dateKey.localeCompare(a.dateKey);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, kind, leaveType, dept, q, statusView, handledKeys, reviewScope]);

  const shown = statusView === 'done' ? visible.slice(0, doneLimit) : visible;
  // 批次候選：只算畫面上看得到（符合目前篩選）且仍待審的單
  const batchKeys = useMemo(
    () =>
      statusView === 'pending'
        ? visible
            .filter((it) => isPendingItem(it) && props.batchPickKeys.has(it.key))
            .map((it) => it.key)
        : [],

    [visible, statusView, props.batchPickKeys]
  );

  // 分組：DEPT 範圍依申請人；ALL 範圍依部門
  const groups = useMemo(() => {
    const m = new Map<string, { title: string; rows: InboxItem[] }>();
    for (const it of shown) {
      const gk = reviewScope === 'ALL' ? it.deptId : it.ownerId;
      const title = reviewScope === 'ALL' ? getDeptName(it.deptId) : nameOf(it);
      if (!m.has(gk)) m.set(gk, { title, rows: [] });
      m.get(gk)!.rows.push(it);
    }
    return [...m.entries()];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, reviewScope, users, departments]);

  return (
    <div className="space-y-4">
      {/* 工具列 */}
      <div className="bg-white rounded-xl border border-slate-200 p-3 space-y-3">
        <div className="flex flex-wrap gap-2" role="group" aria-label="處理狀態">
          <button
            type="button"
            data-testid="inbox-status-pending"
            aria-pressed={statusView === 'pending'}
            onClick={() => setStatusView('pending')}
            className={chipBtn(statusView === 'pending')}
          >
            待審
          </button>
          <button
            type="button"
            data-testid="inbox-status-done"
            aria-pressed={statusView === 'done'}
            onClick={() => setStatusView('done')}
            className={chipBtn(statusView === 'done')}
          >
            已處理
          </button>
          {batchKeys.length > 0 && (
            <button
              type="button"
              data-testid="batch-approve"
              disabled={props.batchBusy}
              onClick={() => props.onBatchApprove(batchKeys)}
              className={`${btn} ml-auto bg-white text-blue-700 border border-blue-300 hover:bg-blue-50 disabled:text-slate-400 disabled:border-slate-200`}
            >
              {props.batchBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Check className="w-4 h-4" aria-hidden="true" />
              )}
              批准人力足夠的 {batchKeys.length} 張
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="類型">
          {(
            [
              ['all', '全部', 'inbox-filter-all'],
              ['leave', '請假', 'inbox-filter-leave'],
              ['schedule', '排休', 'inbox-filter-schedule'],
              ...(canSeePunchReview(currentUser.role)
                ? ([['punch', '補登', 'inbox-filter-punch']] as const)
                : []),
            ] as const
          ).map(([k, label, tid]) => (
            <button
              key={k}
              type="button"
              data-testid={tid}
              aria-pressed={kind === k}
              onClick={() => setKind(k)}
              className={chipBtn(kind === k)}
            >
              {label}
            </button>
          ))}
        </div>
        {(kind === 'leave' || reviewScope === 'ALL') && (
          <div className="flex flex-wrap gap-3 items-center">
            {kind === 'leave' && (
              <label className="text-sm text-slate-600 flex items-center gap-2">
                假別
                <select
                  data-testid="inbox-leave-type"
                  value={leaveType}
                  onChange={(e) => setLeaveType(e.target.value)}
                  className="min-h-[44px] px-3 border border-slate-300 rounded-lg text-sm"
                >
                  <option value="all">全部</option>
                  {LEAVE_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {reviewScope === 'ALL' && (
              <>
                <label className="text-sm text-slate-600 flex items-center gap-2">
                  部門
                  <select
                    data-testid="dept-select"
                    value={dept}
                    onChange={(e) => setDept(e.target.value)}
                    className="min-h-[44px] px-3 border border-slate-300 rounded-lg text-sm"
                  >
                    <option value="all">全部</option>
                    {departments.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name}
                        {pendingByDept(d.id) > 0 ? ` (${pendingByDept(d.id)})` : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="relative flex items-center">
                  <Search
                    className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    data-testid="inbox-search"
                    aria-label="搜尋姓名"
                    placeholder="搜尋姓名"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className="min-h-[44px] pl-9 pr-3 border border-slate-300 rounded-lg text-sm"
                  />
                </label>
              </>
            )}
          </div>
        )}
      </div>

      {/* 清單 */}
      {shown.length === 0 ? (
        <div
          data-testid="inbox-empty"
          className="bg-white rounded-xl border border-slate-200 p-8 text-center text-slate-500"
        >
          <Inbox className="w-8 h-8 mx-auto mb-2 text-slate-300" aria-hidden="true" />
          {statusView === 'pending' ? '目前沒有待審的單' : '目前沒有已處理的單'}
        </div>
      ) : (
        groups.map(([gk, g]) => (
          <section key={gk} aria-label={g.title} className="space-y-3">
            {/* DEPT 範圍依申請人分組：卡片第一行已有姓名，不再重複標題 */}
            {reviewScope === 'ALL' && (
              <h2 className="text-sm font-bold text-slate-500">{g.title}</h2>
            )}
            {g.rows.map((it) =>
              it.kind === 'punch' ? (
                <Fragment key={it.key}>
                  <PunchReviewCardHost
                    fix={it.punch!}
                    deptName={getDeptName(it.deptId)}
                    note={props.punchNotes[it.punch!.id]}
                    locked={props.batchBusy}
                    onApprove={props.onApprovePunch}
                    onReject={props.onRejectPunch}
                  />
                </Fragment>
              ) : it.kind === 'leave' ? (
                <Fragment key={it.key}>
                  <LeaveReviewCard
                    leave={it.leave!}
                    userName={getUserName(it.ownerId)}
                    deptName={getDeptName(it.deptId)}
                    reviewable={canReviewItem(it.ownerId)}
                    onApprove={props.onApproveLeave}
                    onReject={props.onReject}
                    onCancelApproved={props.onCancelApprovedLeave}
                    staffing={props.staffingByKey[it.key]}
                    locked={props.batchBusy}
                  />
                </Fragment>
              ) : (
                <Fragment key={it.key}>
                  <ScheduleReviewCard
                    schedule={it.schedule!}
                    userName={getUserName(it.ownerId)}
                    deptName={getDeptName(it.deptId)}
                    reviewerName={
                      it.schedule!.reviewed_by
                        ? users.find((u) => u.id === it.schedule!.reviewed_by)?.name ||
                          (it.schedule!.reviewed_by === currentUser.id ? currentUser.name : '主管')
                        : ''
                    }
                    reviewable={canReviewItem(it.ownerId)}
                    onApprove={props.onApproveSchedule}
                    onReject={props.onReject}
                    onEdit={props.onEditSchedule}
                    onDelete={props.onDeleteSchedule}
                    staffing={props.staffingByKey[it.key]}
                    locked={props.batchBusy}
                  />
                </Fragment>
              )
            )}
          </section>
        ))
      )}

      {statusView === 'done' && visible.length > doneLimit && (
        <div className="text-center">
          <button
            type="button"
            data-testid="inbox-load-more"
            onClick={() => setDoneLimit((n) => n + DONE_PAGE)}
            className={`${btn} bg-slate-100 text-slate-700 hover:bg-slate-200`}
          >
            載入更多（還有 {visible.length - doneLimit} 筆）
          </button>
        </div>
      )}
    </div>
  );
}

/** 送出中鎖定：按下後鎖到單的狀態改變（或失敗／4 秒保險），避免連點 */
function useBusyAction(status: string): [boolean, (run: () => Promise<boolean | void>) => void] {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setBusy(false);
  }, [status]);
  const run = (fn: () => Promise<boolean | void>) => {
    if (busy) return;
    setBusy(true);
    const timer = window.setTimeout(() => setBusy(false), 4000);
    fn()
      .then((ok) => {
        if (ok === false) setBusy(false);
      })
      .catch(() => setBusy(false))
      .finally(() => window.clearTimeout(timer));
  };
  return [busy, run];
}

/** 補登卡片：確認沿用 useBusyAction（失敗回 false 立刻解鎖），退回只是開面板 */
function PunchReviewCardHost({
  fix,
  deptName,
  note,
  locked,
  onApprove,
  onReject,
}: {
  fix: PunchFixReviewItem;
  deptName: string;
  note?: string;
  locked: boolean;
  onApprove: (f: PunchFixReviewItem) => Promise<boolean | void>;
  onReject: (f: PunchFixReviewItem) => void;
}) {
  const [busyOwn, runApprove] = useBusyAction(fix.status);
  return (
    <PunchFixReviewCard
      fix={fix}
      userName={fix.userName}
      deptName={deptName}
      busy={busyOwn || locked}
      note={note}
      onApprove={() => runApprove(() => onApprove(fix))}
      onReject={() => onReject(fix)}
    />
  );
}

/** 批准後人力提示：要有文字，不能只靠顏色 */
function StaffingHint({ result }: { result: StaffingResult }) {
  const tone =
    result.state === 'ok'
      ? 'text-green-700'
      : result.state === 'short'
        ? 'text-orange-700 font-bold'
        : 'text-slate-500';
  return (
    <p data-testid="staffing-hint" data-state={result.state} className={`text-xs ${tone}`}>
      {formatStaffingHint(result)}
    </p>
  );
}

/** ≥640px 才顯示、純顯示的迷你月曆條：整個月每天一格，排休日塗色（無文字、不可點） */
function MiniMonthStrip({ year, month, days }: { year: number; month: number; days: number[] }) {
  const n = getDaysInMonth(year, month);
  return (
    <div data-testid="mini-calendar" aria-hidden="true" className="hidden sm:flex gap-px">
      {Array.from({ length: n }, (_, i) => i + 1).map((d) => (
        <span
          key={d}
          className={`h-3 flex-1 rounded-sm ${days.includes(d) ? 'bg-blue-500' : 'bg-slate-200'}`}
        />
      ))}
    </div>
  );
}

function CardHead({
  name,
  dept,
  kindLabel,
  status,
  sent,
  menu,
}: {
  name: string;
  dept: string;
  kindLabel: string;
  status: string;
  sent: string;
  menu: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="font-bold text-slate-800 break-words">{name}</h3>
        <span className="text-sm text-slate-500">{dept}</span>
        <span className="px-2 py-0.5 rounded text-xs font-bold bg-slate-100 text-slate-700">
          {kindLabel}
        </span>
        <StatusChip status={status} />
        {sent && <span className="text-xs text-slate-400 whitespace-nowrap">送出 {sent}</span>}
      </div>
      {menu}
    </div>
  );
}

function LeaveReviewCard({
  leave,
  userName,
  deptName,
  reviewable,
  onApprove,
  onReject,
  onCancelApproved,
  staffing,
  locked,
}: {
  leave: LeaveRequest;
  userName: string;
  deptName: string;
  reviewable: boolean;
  onApprove: (l: LeaveRequest) => Promise<boolean | void>;
  onReject: (kind: 'leave' | 'schedule', id: string) => void;
  onCancelApproved: (l: LeaveRequest) => void;
  staffing?: StaffingResult;
  locked: boolean;
}) {
  const [busyOwn, runApprove] = useBusyAction(leave.status);
  const busy = busyOwn || locked;
  const type = LEAVE_TYPES.find((t) => t.value === normalizeLeaveType(leave.leave_type));
  const canApproveThis = reviewable && isPendingLeave(leave.status);
  const canCancelApproved = reviewable && leave.status === 'APPROVED';
  const conflict = leave.has_conflict === 1 || leave.status === 'CONFLICT';
  return (
    <div
      data-testid="leave-card"
      data-leave-id={leave.id}
      data-status={leave.status}
      className="bg-white rounded-xl border border-slate-200 p-4 space-y-2"
    >
      <CardHead
        name={userName}
        dept={deptName}
        kindLabel="請假"
        status={leave.status}
        sent={fmtSent(leave.created_at)}
        menu={
          canCancelApproved ? (
            <CardMenu disabled={busy}>
              <MenuItem testId="leave-cancel-approved" onClick={() => onCancelApproved(leave)}>
                取消這張假
              </MenuItem>
            </CardMenu>
          ) : null
        }
      />
      <p className="text-sm text-slate-700 break-words">
        <span className="whitespace-nowrap font-bold">
          {formatLeaveDates(leave.start_date, leave.end_date)}
        </span>
        {' · '}
        <span
          data-testid="leave-type"
          className={`px-1.5 py-0.5 rounded text-xs font-bold ${type?.color || 'bg-stone-100 text-slate-800'}`}
        >
          {type?.label || leave.leave_type || '未知假別'}
        </span>
        {' · '}
        <span className="whitespace-nowrap">{leave.days} 天</span>
        {leave.reason && <span className="text-slate-500 ml-3">{leave.reason}</span>}
      </p>
      {canApproveThis && staffing && <StaffingHint result={staffing} />}
      {conflict && (
        <div className="p-3 bg-orange-50 border border-orange-200 rounded-lg text-sm text-orange-800">
          <p className="font-bold">與本人另一張假單重疊</p>
          {leave.conflict_details && (
            <p className="text-orange-700 mt-1 break-words">
              {(() => {
                try {
                  return JSON.parse(leave.conflict_details)
                    .map((c: any) => c.message || `與假期 ${c.start_date} - ${c.end_date} 衝突`)
                    .join(', ');
                } catch {
                  return leave.conflict_details;
                }
              })()}
            </p>
          )}
        </div>
      )}
      {leave.approval_notes && (
        <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-sm">
          <span className="font-bold text-slate-700">審核備註：</span>
          <span className="text-slate-600 break-words">{leave.approval_notes}</span>
        </div>
      )}
      {canApproveThis && (
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            data-testid="leave-approve"
            disabled={busy}
            onClick={() => runApprove(() => onApprove(leave))}
            className={`${btn} flex-1 sm:flex-none bg-blue-600 text-white hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500`}
          >
            {busy ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Check className="w-4 h-4" aria-hidden="true" />
            )}
            批准
          </button>
          <button
            type="button"
            data-testid="leave-reject"
            disabled={busy}
            onClick={() => onReject('leave', leave.id)}
            className={`${btn} flex-1 sm:flex-none bg-slate-100 text-slate-700 hover:bg-slate-200`}
          >
            <XIcon className="w-4 h-4" aria-hidden="true" />
            駁回
          </button>
        </div>
      )}
    </div>
  );
}

function ScheduleReviewCard({
  schedule,
  userName,
  deptName,
  reviewerName,
  reviewable,
  onApprove,
  onReject,
  onEdit,
  onDelete,
  staffing,
  locked,
}: {
  schedule: ScheduleRequest;
  userName: string;
  deptName: string;
  reviewerName: string;
  reviewable: boolean;
  onApprove: (s: ScheduleRequest) => Promise<boolean | void>;
  onReject: (kind: 'leave' | 'schedule', id: string) => void;
  onEdit: (s: ScheduleRequest) => void;
  onDelete: (s: ScheduleRequest) => void;
  staffing?: StaffingResult;
  locked: boolean;
}) {
  const [busyOwn, runApprove] = useBusyAction(schedule.status);
  const busy = busyOwn || locked;
  const days = parseSelectedDays(schedule.selected_days);
  const canReview = reviewable && schedule.status === 'PENDING';
  const canManageApproved = reviewable && schedule.status === 'APPROVED';
  // 後端對過去月份的已批准排休一律拒絕刪除，所以過去月份不顯示刪除項
  const canDeleteApproved = canManageApproved && !isPastMonthSchedule(schedule);
  const hasMenu = canReview || canManageApproved;
  return (
    <div
      data-testid="schedule-card"
      data-schedule-id={schedule.id}
      data-status={schedule.status}
      data-year-month={yearMonthKey(schedule.year, schedule.month)}
      className="bg-white rounded-xl border border-slate-200 p-4 space-y-2"
    >
      <CardHead
        name={userName}
        dept={deptName}
        kindLabel="排休"
        status={schedule.status}
        sent={fmtSent(schedule.submitted_at)}
        menu={
          hasMenu ? (
            <CardMenu disabled={busy}>
              <MenuItem testId="menu-adjust" onClick={() => onEdit(schedule)}>
                調整日期
              </MenuItem>
              {canDeleteApproved && (
                <MenuItem testId="menu-delete-schedule" danger onClick={() => onDelete(schedule)}>
                  取消整月排休
                </MenuItem>
              )}
            </CardMenu>
          ) : null
        }
      />
      <p className="text-sm text-slate-700 break-words">
        <span className="font-bold">{formatScheduleMonth(schedule.year, schedule.month)}</span>
        {' · '}
        {formatDayList(days)} 日（共 {days.length} 天）
        {schedule.has_conflict === 1 && (
          <span className="ml-2 px-2 py-0.5 rounded text-xs font-bold bg-orange-100 text-orange-800">
            有衝突
          </span>
        )}
      </p>
      {canReview && staffing && <StaffingHint result={staffing} />}
      <MiniMonthStrip year={schedule.year} month={schedule.month} days={days} />
      {schedule.has_conflict === 1 && schedule.conflict_details && (
        <div className="p-3 bg-orange-50 border border-orange-200 rounded-lg">
          <p className="font-bold text-orange-800 text-sm mb-1">衝突詳情</p>
          {(() => {
            try {
              const conflicts = JSON.parse(schedule.conflict_details!);
              return (
                <ul className="text-xs text-orange-700 space-y-1">
                  {conflicts.map((c: any, idx: number) => (
                    <li key={idx}>
                      • {schedule.month}/{c.day}：僅 {c.onDuty} 人上班（需要 {c.required} 人）
                    </li>
                  ))}
                </ul>
              );
            } catch {
              return <p className="text-xs text-orange-700">衝突資訊解析失敗</p>;
            }
          })()}
        </div>
      )}
      {schedule.reviewed_by && (
        <div className="text-xs text-slate-500 space-y-0.5">
          <p>
            審核人：{reviewerName}
            {' · '}審核時間：
            {schedule.reviewed_at ? new Date(schedule.reviewed_at).toLocaleString('zh-TW') : ''}
          </p>
          {schedule.review_notes && (
            <p className="break-words">審核備註：{schedule.review_notes}</p>
          )}
        </div>
      )}
      {canReview && (
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            data-testid="schedule-approve"
            disabled={busy}
            onClick={() => runApprove(() => onApprove(schedule))}
            className={`${btn} flex-1 sm:flex-none bg-blue-600 text-white hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500`}
          >
            {busy ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Check className="w-4 h-4" aria-hidden="true" />
            )}
            批准
          </button>
          <button
            type="button"
            data-testid="schedule-reject"
            disabled={busy}
            onClick={() => onReject('schedule', schedule.id)}
            className={`${btn} flex-1 sm:flex-none bg-slate-100 text-slate-700 hover:bg-slate-200`}
          >
            <XIcon className="w-4 h-4" aria-hidden="true" />
            駁回
          </button>
        </div>
      )}
    </div>
  );
}
