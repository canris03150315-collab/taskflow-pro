import { Fragment, useMemo, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronRight, Plane } from 'lucide-react';
import { User } from '../../types';
import {
  LeaveRequest,
  ScheduleRequest,
  LEAVE_TYPES,
  normalizeLeaveType,
  isPendingLeave,
  toDateString,
  buildMyRecords,
  pickScheduleForCard,
  formatLeaveDates,
  formatScheduleMonth,
  formatDayList,
  parseSelectedDays,
  yearMonthKey,
  canEditPendingSchedule,
  canResubmitSchedule,
  MyRecord,
} from './leaveModel';
import { StatusChip } from './parts/StatusChip';

interface MyLeaveTabProps {
  currentUser: User;
  leaves: LeaveRequest[];
  schedules: ScheduleRequest[];
  canApprove: boolean;
  canReviewItem: (ownerId: string) => boolean;
  scheduleMonth: { year: number; month: number }; // 摘要卡帶的月份（預設下個月）
  submissionDeadline: number;
  newResultKeys: string[]; // 有新結果的單（leave:ID / schedule:ID）
  onOpenApply: () => void;
  onOpenSchedule: () => void;
  onWithdrawLeave: (leave: LeaveRequest) => void;
  onCancelApprovedLeave: (leave: LeaveRequest) => void;
  onResubmitLeave: (leave: LeaveRequest) => void;
  onWithdrawSchedule: (schedule: ScheduleRequest) => void;
  onEditSchedule: (schedule: ScheduleRequest) => void;
  onResubmitSchedule: (schedule: ScheduleRequest) => void;
}

const btnBase =
  'min-h-[44px] px-4 rounded-lg font-bold text-sm transition inline-flex items-center justify-center whitespace-nowrap';

export function MyLeaveTab({
  currentUser,
  leaves,
  schedules,
  canApprove,
  canReviewItem,
  scheduleMonth,
  submissionDeadline,
  newResultKeys,
  onOpenApply,
  onOpenSchedule,
  onWithdrawLeave,
  onCancelApprovedLeave,
  onResubmitLeave,
  onWithdrawSchedule,
  onEditSchedule,
  onResubmitSchedule,
}: MyLeaveTabProps) {
  const [showEarlier, setShowEarlier] = useState(false);
  const now = new Date();
  const today = toDateString(now);

  const { upcoming, earlier } = useMemo(
    () => buildMyRecords(leaves, schedules, currentUser.id, new Date()),
    [leaves, schedules, currentUser.id]
  );

  // ---- 摘要：排休卡（下個月）----
  const card = pickScheduleForCard(
    schedules,
    currentUser.id,
    scheduleMonth.year,
    scheduleMonth.month
  );
  const cardResubmit = !!card && canResubmitSchedule(card, schedules, currentUser.id);
  const cardDays = card ? parseSelectedDays(card.selected_days).length : 0;
  const m = scheduleMonth.month;
  let scheduleText = `${m} 月排休尚未提交（建議每月 ${submissionDeadline} 號前提交）`;
  if (card?.status === 'PENDING') scheduleText = `${m} 月排休待審中，共 ${cardDays} 天`;
  else if (card?.status === 'APPROVED') scheduleText = `${m} 月排休已批准，共 ${cardDays} 天`;
  else if (card?.status === 'REJECTED')
    scheduleText = `${m} 月排休被駁回：${card.review_notes || '（未填原因）'}`;

  // 本月排休狀態（小字）
  const curSchedule = pickScheduleForCard(
    schedules,
    currentUser.id,
    now.getFullYear(),
    now.getMonth() + 1
  );
  const curText = curSchedule
    ? `本月排休：${{ PENDING: '待審中', APPROVED: '已批准', REJECTED: '已駁回' }[curSchedule.status as 'PENDING' | 'APPROVED' | 'REJECTED'] || ''}`
    : '';

  // ---- 摘要：請假卡 ----
  const myLeaves = leaves.filter((l) => l.user_id === currentUser.id);
  const pendingCount = myLeaves.filter((l) => isPendingLeave(l.status)).length;
  const nextApproved = myLeaves
    .filter((l) => l.status === 'APPROVED' && l.end_date >= today)
    .sort((a, b) => a.start_date.localeCompare(b.start_date))[0];

  const renderRecord = (rec: MyRecord) =>
    rec.kind === 'leave' ? (
      <Fragment key={`leave-${rec.leave.id}`}>
        <LeaveRow
          leave={rec.leave}
          needsUpperReview={
            canApprove && !canReviewItem(rec.leave.user_id) && isPendingLeave(rec.leave.status)
          }
          today={today}
          isNew={newResultKeys.includes(`leave:${rec.leave.id}`)}
          onWithdraw={onWithdrawLeave}
          onCancelApproved={onCancelApprovedLeave}
          onResubmit={onResubmitLeave}
        />
      </Fragment>
    ) : (
      <Fragment key={`schedule-${rec.schedule.id}`}>
        <ScheduleRow
          schedule={rec.schedule}
          needsUpperReview={
            canApprove && !canReviewItem(rec.schedule.user_id) && rec.schedule.status === 'PENDING'
          }
          isNew={newResultKeys.includes(`schedule:${rec.schedule.id}`)}
          canEdit={canEditPendingSchedule(rec.schedule)}
          canResubmit={canResubmitSchedule(rec.schedule, schedules, currentUser.id)}
          onWithdraw={onWithdrawSchedule}
          onEdit={onEditSchedule}
          onResubmit={onResubmitSchedule}
        />
      </Fragment>
    );

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <section
          data-testid="schedule-summary-card"
          className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-3"
        >
          <div className="flex items-start gap-2">
            <CalendarDays className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="font-bold text-slate-800">排休</h2>
              <p className="text-sm text-slate-600 break-words">{scheduleText}</p>
              {curText && <p className="text-xs text-slate-500 mt-1">{curText}</p>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {(card?.status === 'PENDING' || card?.status === 'APPROVED') && (
              <button
                type="button"
                data-testid="schedule-view"
                onClick={() =>
                  document
                    .querySelector(`[data-schedule-id="${card.id}"]`)
                    ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                }
                className={`${btnBase} bg-blue-600 text-white hover:bg-blue-700`}
              >
                查看
              </button>
            )}
            <button
              type="button"
              data-testid="schedule-open"
              onClick={() => (cardResubmit && card ? onResubmitSchedule(card) : onOpenSchedule())}
              className={`${btnBase} ${
                card?.status === 'PENDING' || card?.status === 'APPROVED'
                  ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  : 'bg-blue-600 text-white hover:bg-blue-700'
              }`}
            >
              {cardResubmit ? '修改後重送' : card ? '排其他月份的休' : `排 ${m} 月的休`}
            </button>
          </div>
        </section>

        <section
          data-testid="leave-summary-card"
          className="bg-white rounded-xl border border-slate-200 p-4 flex flex-col gap-3"
        >
          <div className="flex items-start gap-2">
            <Plane className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="font-bold text-slate-800">請假</h2>
              <p className="text-sm text-slate-600">待審 {pendingCount} 張</p>
              <p className="text-xs text-slate-500 mt-1">
                {nextApproved
                  ? `最近一筆已批准：${formatLeaveDates(nextApproved.start_date, nextApproved.end_date, now)}`
                  : '目前沒有已批准的請假'}
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="leave-apply-open"
            onClick={onOpenApply}
            className={`${btnBase} bg-blue-600 text-white hover:bg-blue-700`}
          >
            我要請假
          </button>
        </section>
      </div>

      <section aria-label="我的紀錄" className="space-y-3">
        <h2 className="font-bold text-slate-800">我的紀錄</h2>
        {upcoming.length === 0 && earlier.length === 0 ? (
          <div
            data-testid="my-records-empty"
            className="bg-white rounded-xl border border-slate-200 p-6 text-center text-sm text-slate-500"
          >
            目前沒有請假或排休紀錄
          </div>
        ) : (
          upcoming.map(renderRecord)
        )}
        {earlier.length > 0 && (
          <div>
            <button
              type="button"
              data-testid="earlier-records"
              aria-expanded={showEarlier}
              onClick={() => setShowEarlier((v) => !v)}
              className="min-h-[44px] inline-flex items-center gap-1 text-sm font-bold text-slate-600 hover:text-slate-800"
            >
              {showEarlier ? (
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              ) : (
                <ChevronRight className="w-4 h-4" aria-hidden="true" />
              )}
              較早的紀錄（{earlier.length}）
            </button>
            {showEarlier && <div className="space-y-3 mt-2">{earlier.map(renderRecord)}</div>}
          </div>
        )}
      </section>
    </div>
  );
}

function NewResultTag() {
  return (
    <span
      data-testid="result-new"
      className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-blue-600 text-white whitespace-nowrap"
    >
      新結果
    </span>
  );
}

function LeaveRow({
  leave,
  needsUpperReview,
  today,
  isNew,
  onWithdraw,
  onCancelApproved,
  onResubmit,
}: {
  leave: LeaveRequest;
  needsUpperReview: boolean;
  today: string;
  isNew: boolean;
  onWithdraw: (l: LeaveRequest) => void;
  onCancelApproved: (l: LeaveRequest) => void;
  onResubmit: (l: LeaveRequest) => void;
}) {
  const type = LEAVE_TYPES.find((t) => t.value === normalizeLeaveType(leave.leave_type));
  const canWithdraw = isPendingLeave(leave.status);
  // 已批准且還沒休完才可自己取消（後端：結束日已過 400）
  const canCancelApproved = leave.status === 'APPROVED' && leave.end_date >= today;
  return (
    <div
      data-testid="my-leave-row"
      data-leave-id={leave.id}
      data-status={leave.status}
      className="bg-white rounded-xl border border-slate-200 p-4 flex items-start justify-between gap-3"
    >
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-bold text-slate-800 break-words">
          <span className="whitespace-nowrap">
            {formatLeaveDates(leave.start_date, leave.end_date)}
          </span>
          {' · '}
          <span data-testid="leave-type">{type?.label || leave.leave_type || '未知假別'}</span>
          {' · '}
          <span className="whitespace-nowrap">{leave.days} 天</span>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={leave.status} />
          {isNew && <NewResultTag />}
          {(leave.has_conflict === 1 || leave.status === 'CONFLICT') && (
            <span className="text-xs text-orange-700">與其他假重疊，待主管決定</span>
          )}
          {needsUpperReview && <span className="text-xs text-slate-500">需由上一層主管審核</span>}
        </div>
        {leave.reason && <p className="text-xs text-slate-500 break-words">原因：{leave.reason}</p>}
        {leave.status === 'REJECTED' && leave.approval_notes && (
          <p className="text-xs text-red-700 break-words">駁回原因：{leave.approval_notes}</p>
        )}
      </div>
      {canWithdraw && (
        <button
          type="button"
          data-testid="leave-withdraw"
          onClick={() => onWithdraw(leave)}
          className={`${btnBase} bg-slate-600 text-white hover:bg-slate-700 shrink-0`}
        >
          撤回
        </button>
      )}
      {canCancelApproved && (
        <button
          type="button"
          data-testid="leave-cancel-approved"
          onClick={() => onCancelApproved(leave)}
          className={`${btnBase} bg-slate-600 text-white hover:bg-slate-700 shrink-0`}
        >
          取消這張假
        </button>
      )}
      {leave.status === 'REJECTED' && (
        <button
          type="button"
          data-testid="leave-resubmit"
          onClick={() => onResubmit(leave)}
          className={`${btnBase} bg-blue-600 text-white hover:bg-blue-700 shrink-0`}
        >
          改期重送
        </button>
      )}
    </div>
  );
}

function ScheduleRow({
  schedule,
  needsUpperReview,
  isNew,
  canEdit,
  canResubmit,
  onWithdraw,
  onEdit,
  onResubmit,
}: {
  schedule: ScheduleRequest;
  needsUpperReview: boolean;
  isNew: boolean;
  /** 待審且不是過去月份才能修改（過去月份新單會被後端擋，舊單卻已被撤回） */
  canEdit: boolean;
  /** 已駁回、不是過去月份、同月沒有待審／已批准才能重送 */
  canResubmit: boolean;
  onWithdraw: (s: ScheduleRequest) => void;
  onEdit: (s: ScheduleRequest) => void;
  onResubmit: (s: ScheduleRequest) => void;
}) {
  const days = parseSelectedDays(schedule.selected_days);
  return (
    <div
      data-testid="my-schedule-row"
      data-schedule-id={schedule.id}
      data-status={schedule.status}
      data-year-month={yearMonthKey(schedule.year, schedule.month)}
      className="bg-white rounded-xl border border-slate-200 p-4 flex items-start justify-between gap-3"
    >
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-bold text-slate-800 break-words">
          {formatScheduleMonth(schedule.year, schedule.month)}排休 · {formatDayList(days)} 日（共{' '}
          {days.length} 天）
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <StatusChip status={schedule.status} />
          {isNew && <NewResultTag />}
          {needsUpperReview && <span className="text-xs text-slate-500">需由上一層主管審核</span>}
        </div>
        {schedule.status === 'REJECTED' && schedule.review_notes && (
          <p className="text-xs text-red-700 break-words">駁回原因：{schedule.review_notes}</p>
        )}
        {schedule.status === 'APPROVED' && (
          <p className="text-xs text-slate-500">已批准的排休要調整請找主管</p>
        )}
      </div>
      {schedule.status === 'PENDING' && (
        <div className="flex flex-col sm:flex-row gap-2 shrink-0">
          {canEdit && (
            <button
              type="button"
              data-testid="schedule-edit"
              onClick={() => onEdit(schedule)}
              className={`${btnBase} bg-blue-600 text-white hover:bg-blue-700`}
            >
              修改
            </button>
          )}
          <button
            type="button"
            data-testid="schedule-withdraw"
            onClick={() => onWithdraw(schedule)}
            className={`${btnBase} bg-slate-100 text-slate-700 hover:bg-slate-200`}
          >
            撤回
          </button>
        </div>
      )}
      {schedule.status === 'REJECTED' && canResubmit && (
        <button
          type="button"
          data-testid="schedule-resubmit"
          onClick={() => onResubmit(schedule)}
          className={`${btnBase} bg-blue-600 text-white hover:bg-blue-700 shrink-0`}
        >
          修改後重送
        </button>
      )}
    </div>
  );
}
