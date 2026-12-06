import { User } from '../../../types';
import { EmptyState } from '../../EmptyState';
import {
  LeaveRequest,
  LEAVE_TYPES,
  STATUS_CONFIG,
  normalizeLeaveType,
  toDateString,
  isPendingLeave,
} from '../leaveModel';
interface LeaveListViewProps {
  currentUser: User;
  filteredLeaves: LeaveRequest[];
  canApprove: boolean;
  canReviewItem: (ownerId: string) => boolean;
  getUserName: (userId: string) => string;
  getDeptName: (deptId: string) => string;
  handleApprove: (leaveId: string, overrideConflict?: boolean) => Promise<void>;
  openRejectModal: (kind: 'leave' | 'schedule', id: string) => void;
  handleCancel: (leaveId: string) => Promise<void>;
}

export function LeaveListView({
  currentUser,
  filteredLeaves,
  canApprove,
  canReviewItem,
  getUserName,
  getDeptName,
  handleApprove,
  openRejectModal,
  handleCancel,
}: LeaveListViewProps) {
  return (
    <div className="space-y-4">
      {filteredLeaves.length === 0 ? (
        <EmptyState icon="📭" title="目前沒有假期記錄" description="點擊「申請假期」開始使用" />
      ) : (
        filteredLeaves.map((leave) => {
          const leaveType = LEAVE_TYPES.find(
            (t) => t.value === normalizeLeaveType(leave.leave_type)
          );
          const status = STATUS_CONFIG[leave.status as keyof typeof STATUS_CONFIG];
          const isOwn = leave.user_id === currentUser.id;
          const reviewable = canReviewItem(leave.user_id);
          // 只有可審核者（非自己的單，BOSS 例外）才有批准／駁回
          const canApproveThis = reviewable && isPendingLeave(leave.status);
          // 自己的待審單：主管不能自批，改顯示提示
          const needsUpperReview =
            canApprove && !reviewable && isOwn && isPendingLeave(leave.status);
          // 取消：待審／有衝突／已批准，且（本人或可審核者）
          // 本人的已批准單且結束日已過（休完了）不能自己取消（後端 400）；可審核者仍可
          const endedApproved =
            leave.status === 'APPROVED' && leave.end_date < toDateString(new Date());
          const canCancelThis =
            (leave.status === 'PENDING' ||
              leave.status === 'CONFLICT' ||
              leave.status === 'APPROVED') &&
            (reviewable || (isOwn && !endedApproved));

          return (
            <div
              key={leave.id}
              data-testid="leave-card"
              data-leave-id={leave.id}
              data-status={leave.status}
              className="bg-white rounded-lg border border-slate-200 p-4 hover:shadow-md transition"
            >
              <div className="flex items-start justify-between">
                <div className="flex-1">
                  <div className="flex items-center gap-2 mb-2">
                    <span
                      className={`px-2 py-1 rounded text-xs font-bold ${leaveType?.color || 'bg-stone-100 text-slate-800'}`}
                    >
                      {leaveType?.label || leave.leave_type || '未知假別'}
                    </span>
                    <span className={`px-2 py-1 rounded text-xs font-bold ${status?.color}`}>
                      {status?.label}
                    </span>
                    {(leave.has_conflict === 1 || leave.status === 'CONFLICT') && (
                      <span className="px-2 py-1 rounded text-xs font-bold bg-orange-100 text-orange-800">
                        ⚠️ 與本人另一張假單重疊
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-4 text-sm">
                    <div>
                      <span className="text-slate-500">申請人:</span>
                      <span className="ml-2 font-bold">{getUserName(leave.user_id)}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">部門:</span>
                      <span className="ml-2 font-bold">{getDeptName(leave.department_id)}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">開始:</span>
                      <span className="ml-2 font-bold">{leave.start_date}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">結束:</span>
                      <span className="ml-2 font-bold">{leave.end_date}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">天數:</span>
                      <span className="ml-2 font-bold">{leave.days} 天</span>
                    </div>
                    {leave.reason && (
                      <div className="col-span-2">
                        <span className="text-slate-500">原因:</span>
                        <span className="ml-2">{leave.reason}</span>
                      </div>
                    )}
                  </div>

                  {leave.conflict_details && (
                    <div className="mt-3 p-3 bg-orange-50 border border-orange-200 rounded text-sm">
                      <p className="font-bold text-orange-800 mb-1">⚠️ 衝突詳情:</p>
                      <p className="text-orange-700">
                        {(() => {
                          try {
                            const conflicts = JSON.parse(leave.conflict_details);
                            return conflicts
                              .map(
                                (c: any) =>
                                  c.message || `與假期 ${c.start_date} - ${c.end_date} 衝突`
                              )
                              .join(', ');
                          } catch (e) {
                            return leave.conflict_details;
                          }
                        })()}
                      </p>
                    </div>
                  )}

                  {leave.approval_notes && (
                    <div className="mt-3 p-3 bg-slate-50 border border-slate-200 rounded text-sm">
                      <p className="font-bold text-slate-700 mb-1">審核備註:</p>
                      <p className="text-slate-600">{leave.approval_notes}</p>
                    </div>
                  )}
                </div>

                <div className="flex flex-col gap-2 ml-4">
                  {canApproveThis && (
                    <>
                      <button
                        data-testid="leave-approve"
                        onClick={() => handleApprove(leave.id, leave.status === 'CONFLICT')}
                        className="px-3 py-1 bg-green-600 text-white rounded text-sm hover:bg-green-700 transition"
                      >
                        ✓ 批准
                      </button>
                      <button
                        data-testid="leave-reject"
                        onClick={() => openRejectModal('leave', leave.id)}
                        className="px-3 py-1 bg-red-600 text-white rounded text-sm hover:bg-red-700 transition"
                      >
                        ✗ 駁回
                      </button>
                    </>
                  )}
                  {needsUpperReview && (
                    <span className="text-xs text-slate-500">需由上一層主管審核</span>
                  )}
                  {canCancelThis && (
                    <button
                      data-testid="leave-cancel"
                      onClick={() => handleCancel(leave.id)}
                      className="px-3 py-1 bg-slate-600 text-white rounded text-sm hover:bg-slate-700 transition"
                    >
                      取消
                    </button>
                  )}
                </div>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}
