import { User, DepartmentDef } from '../../../types';
interface ScheduleListViewProps {
  currentUser: User;
  users: User[];
  departments: DepartmentDef[];
  schedules: any[];
  loading: boolean;
  canApprove: boolean;
  canManageRules: boolean;
  selectedDepartment: string;
  rulesForm: { max_days_per_month: number; submission_deadline: number; min_on_duty_staff: number };
  canReviewItem: (ownerId: string) => boolean;
  setShowRulesModal: (show: boolean) => void;
  setShowScheduleModal: (show: boolean) => void;
  loadScheduleRules: (deptId?: string) => Promise<void>;
  handleWithdrawSchedule: (scheduleId: string, scheduleMonth: string) => Promise<void>;
  handleEditSchedule: (schedule: any) => void;
  handleDeleteSchedule: (
    scheduleId: string,
    scheduleName: string,
    scheduleMonth: string
  ) => Promise<void>;
  handleApproveSchedule: (scheduleId: string) => Promise<void>;
  openRejectModal: (kind: 'leave' | 'schedule', id: string) => void;
}

export function ScheduleListView({
  currentUser,
  users,
  departments,
  schedules,
  loading,
  canApprove,
  canManageRules,
  selectedDepartment,
  rulesForm,
  canReviewItem,
  setShowRulesModal,
  setShowScheduleModal,
  loadScheduleRules,
  handleWithdrawSchedule,
  handleEditSchedule,
  handleDeleteSchedule,
  handleApproveSchedule,
  openRejectModal,
}: ScheduleListViewProps) {
  return (
    <div className="space-y-4">
      {/* Rules Info Banner */}
      <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <span className="text-blue-700 font-bold">📋 部門規則：</span>
            </div>
            <div className="flex items-center gap-4 text-sm">
              <span className="text-blue-800">
                每月最多 <span className="font-bold text-lg">{rulesForm.max_days_per_month}</span>{' '}
                天休息
              </span>
              <span className="text-slate-400">|</span>
              <span className="text-blue-800">
                每月 <span className="font-bold">{rulesForm.submission_deadline}</span> 號前提交
              </span>
              <span className="text-slate-400">|</span>
              <span className="text-blue-800">
                最少 <span className="font-bold">{rulesForm.min_on_duty_staff}</span> 人在職
              </span>
            </div>
          </div>
          {canManageRules && (
            <button
              onClick={() => {
                setShowRulesModal(true);
                loadScheduleRules();
              }}
              className="text-sm px-3 py-1 bg-blue-600 text-white rounded hover:bg-blue-700 transition"
            >
              修改規則
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="text-center py-12">
          <p className="text-slate-500">載入中...</p>
        </div>
      ) : schedules.length === 0 ? (
        <div className="bg-white rounded-lg border border-slate-200 p-6">
          <div className="text-center py-12">
            <p className="text-2xl mb-4">📅</p>
            <p className="text-lg font-bold text-slate-800 mb-2">月度排班系統</p>
            <p className="text-slate-600 mb-4">點擊「提交排班」開始規劃下個月的休息日</p>
            <button
              onClick={() => setShowScheduleModal(true)}
              className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-bold"
            >
              📅 提交排班
            </button>
          </div>
        </div>
      ) : (
        [...schedules]
          .filter((schedule) => !canApprove || schedule.department_id === selectedDepartment)
          // 待審在前（sort 穩定，其餘維持原順序）
          .sort((a, b) => Number(b.status === 'PENDING') - Number(a.status === 'PENDING'))
          .map((schedule) => {
            const user = users.find((u) => u.id === schedule.user_id);
            const dept = departments.find((d) => d.id === schedule.department_id);
            const selectedDays = JSON.parse(schedule.selected_days || '[]');
            const reviewable = canReviewItem(schedule.user_id);
            const canReview = reviewable && schedule.status === 'PENDING';
            const canManageApproved = reviewable && schedule.status === 'APPROVED';
            // 後端對過去月份的已批准排假一律拒絕刪除，所以過去月份不顯示刪除鈕
            const nowLocal = new Date();
            const isPastMonthSchedule =
              schedule.year < nowLocal.getFullYear() ||
              (schedule.year === nowLocal.getFullYear() &&
                schedule.month < nowLocal.getMonth() + 1);
            const canDeleteApproved = canManageApproved && !isPastMonthSchedule;
            const isOwnSchedule = schedule.user_id === currentUser.id;
            const canWithdraw = isOwnSchedule && schedule.status === 'PENDING';
            const needsUpperReview =
              canApprove && !reviewable && isOwnSchedule && schedule.status === 'PENDING';

            return (
              <div
                key={schedule.id}
                data-testid="schedule-card"
                className="bg-white rounded-lg border border-slate-200 p-4"
              >
                <div className="flex items-start justify-between">
                  <div className="flex-1">
                    <div className="flex items-center gap-3 mb-2">
                      <h3 className="font-bold text-slate-800">
                        {user?.name || (isOwnSchedule ? currentUser.name : '未知用戶')}
                      </h3>
                      <span className="text-sm text-slate-500">{dept?.name || '未知部門'}</span>
                      <span
                        className={`px-2 py-1 rounded text-xs font-bold ${
                          schedule.status === 'PENDING'
                            ? 'bg-yellow-100 text-yellow-800'
                            : schedule.status === 'APPROVED'
                              ? 'bg-green-100 text-green-800'
                              : schedule.status === 'CANCELLED'
                                ? 'bg-stone-100 text-slate-800'
                                : 'bg-red-100 text-red-800'
                        }`}
                      >
                        {schedule.status === 'PENDING'
                          ? '待審核'
                          : schedule.status === 'APPROVED'
                            ? '已批准'
                            : schedule.status === 'CANCELLED'
                              ? '已取消'
                              : '已駁回'}
                      </span>
                      {schedule.has_conflict === 1 && (
                        <span className="px-2 py-1 rounded text-xs font-bold bg-orange-100 text-orange-800">
                          ⚠️ 有衝突
                        </span>
                      )}
                    </div>

                    <div className="space-y-1 text-sm text-slate-600">
                      <p>
                        📅 排班月份: {schedule.year} 年 {schedule.month} 月
                      </p>
                      <p>🗓️ 休息天數: {schedule.total_days} 天</p>
                      <p>
                        📆 休息日期: {selectedDays.sort((a: number, b: number) => a - b).join(', ')}
                      </p>
                      <p>⏰ 提交時間: {new Date(schedule.submitted_at).toLocaleString('zh-TW')}</p>
                      {schedule.has_conflict === 1 && schedule.conflict_details && (
                        <div className="mt-2 p-2 bg-orange-50 border border-orange-200 rounded">
                          <p className="font-bold text-orange-800 mb-1">⚠️ 衝突詳情：</p>
                          {(() => {
                            try {
                              const conflicts = JSON.parse(schedule.conflict_details);
                              return (
                                <ul className="text-xs text-orange-700 space-y-1">
                                  {conflicts.map((c: any, idx: number) => (
                                    <li key={idx}>
                                      • {schedule.month}/{c.day}: 僅 {c.onDuty} 人上班（需要{' '}
                                      {c.required} 人）
                                    </li>
                                  ))}
                                </ul>
                              );
                            } catch (e) {
                              return <p className="text-xs text-orange-700">衝突信息解析失敗</p>;
                            }
                          })()}
                        </div>
                      )}
                      {schedule.reviewed_by && (
                        <>
                          <p>
                            👤 審核人:{' '}
                            {users.find((u) => u.id === schedule.reviewed_by)?.name || '主管'}
                          </p>
                          <p>
                            ⏰ 審核時間: {new Date(schedule.reviewed_at).toLocaleString('zh-TW')}
                          </p>
                          {schedule.review_notes && <p>💬 審核備註: {schedule.review_notes}</p>}
                        </>
                      )}
                    </div>
                  </div>

                  {(canReview || canManageApproved || canWithdraw || needsUpperReview) && (
                    <div className="flex flex-col gap-2 ml-4">
                      {needsUpperReview && (
                        <span className="text-xs text-slate-500">需由上一層主管審核</span>
                      )}
                      {canWithdraw && (
                        <button
                          data-testid="schedule-withdraw"
                          onClick={() =>
                            handleWithdrawSchedule(
                              schedule.id,
                              `${schedule.year}年${schedule.month}月`
                            )
                          }
                          className="px-3 py-1 bg-slate-600 text-white rounded text-sm hover:bg-slate-700 transition"
                        >
                          撤回
                        </button>
                      )}
                      {(canReview || canManageApproved) && (
                        <>
                          {schedule.status === 'APPROVED' ? (
                            <>
                              <button
                                onClick={() => handleEditSchedule(schedule)}
                                className="px-3 py-1 bg-blue-600 text-white rounded text-sm hover:bg-blue-700 transition"
                              >
                                ✏️ 調整
                              </button>
                              {canDeleteApproved && (
                                <button
                                  onClick={() =>
                                    handleDeleteSchedule(
                                      schedule.id,
                                      users.find((u) => u.id === schedule.user_id)?.name || '未知',
                                      `${schedule.year}年${schedule.month}月`
                                    )
                                  }
                                  className="px-3 py-1 bg-red-600 text-white rounded text-sm hover:bg-red-700 transition"
                                >
                                  🗑️ 刪除
                                </button>
                              )}
                            </>
                          ) : (
                            <>
                              <button
                                onClick={() => handleEditSchedule(schedule)}
                                className="px-3 py-1 bg-blue-600 text-white rounded text-sm hover:bg-blue-700 transition"
                              >
                                ✏️ 調整
                              </button>
                              <button
                                data-testid="schedule-approve"
                                onClick={() => handleApproveSchedule(schedule.id)}
                                className="px-3 py-1 bg-green-600 text-white rounded text-sm hover:bg-green-700 transition"
                              >
                                ✓ 批准
                              </button>
                              <button
                                data-testid="schedule-reject"
                                onClick={() => openRejectModal('schedule', schedule.id)}
                                className="px-3 py-1 bg-red-600 text-white rounded text-sm hover:bg-red-700 transition"
                              >
                                ✗ 駁回
                              </button>
                            </>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })
      )}
    </div>
  );
}
