import { User } from '../../../types';
import { getDaysInMonth, getFirstDayOfMonth } from '../leaveModel';
interface ScheduleCalendarViewProps {
  users: User[];
  canApprove: boolean;
  canManageRules: boolean;
  selectedDepartment: string;
  selectedMonth: { year: number; month: number };
  setSelectedMonth: (month: { year: number; month: number }) => void;
  showFullCalendar: boolean;
  setShowFullCalendar: (show: boolean) => void;
  rulesForm: { max_days_per_month: number; submission_deadline: number; min_on_duty_staff: number };
  setShowRulesModal: (show: boolean) => void;
  loadScheduleRules: (deptId?: string) => Promise<void>;
  getUsersOnDuty: (year: number, month: number, day: number) => User[];
  getUsersOffDuty: (year: number, month: number, day: number) => User[];
  dailyStats: Record<number, { onDuty: User[]; offDuty: User[] }>;
}

export function ScheduleCalendarView({
  users,
  canApprove,
  canManageRules,
  selectedDepartment,
  selectedMonth,
  setSelectedMonth,
  showFullCalendar,
  setShowFullCalendar,
  rulesForm,
  setShowRulesModal,
  loadScheduleRules,
  getUsersOnDuty,
  getUsersOffDuty,
  dailyStats,
}: ScheduleCalendarViewProps) {
  return (
    <div className="bg-white rounded-lg border border-slate-200 p-3 sm:p-6">
      {/* Rules Info Banner */}
      <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 sm:p-4 mb-4 sm:mb-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
            <div className="flex items-center gap-2">
              <span className="text-blue-700 font-bold text-sm sm:text-base">📋 部門規則：</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 sm:gap-4 text-xs sm:text-sm">
              <span className="text-blue-800">
                每月最多{' '}
                <span className="font-bold text-base sm:text-lg">
                  {rulesForm.max_days_per_month}
                </span>{' '}
                天休息
              </span>
              <span className="text-slate-400 hidden sm:inline">|</span>
              <span className="text-blue-800">
                每月 <span className="font-bold">{rulesForm.submission_deadline}</span> 號前提交
              </span>
              <span className="text-slate-400 hidden sm:inline">|</span>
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
              className="text-xs sm:text-sm px-3 py-1.5 sm:py-1 bg-blue-600 text-white rounded hover:bg-blue-700 transition w-full sm:w-auto"
            >
              修改規則
            </button>
          )}
        </div>
      </div>

      {/* Today Card View - All screen sizes */}
      <div className="mb-4">
        {(() => {
          const today = new Date();
          // 今日卡固定用真正的今天（年、月、日與資料來源都不跟著月曆選的月份）
          const todayYear = today.getFullYear();
          const todayMonth = today.getMonth() + 1;
          const todayDay = today.getDate();
          const onDuty = getUsersOnDuty(todayYear, todayMonth, todayDay);
          const offDuty = getUsersOffDuty(todayYear, todayMonth, todayDay);
          const deptUsers = users.filter((u) => u.department === selectedDepartment);
          const minOnDuty = rulesForm.min_on_duty_staff;
          // 員工拿不到部門人員名單（/api/users 403）時名單是空的：不能把「不知道」當成「0 人上班」
          const rosterUnknown = deptUsers.length === 0;
          const hasConflict = !rosterUnknown && onDuty.length < minOnDuty;

          return (
            <div className="bg-gradient-to-br from-blue-50 to-indigo-50 rounded-xl border-2 border-blue-200 p-4 shadow-lg min-h-[400px]">
              {/* Header */}
              <div className="text-center mb-4">
                <div className="text-3xl font-bold text-blue-600 mb-1">{today.getDate()}</div>
                <div className="text-sm text-slate-600">
                  {today.getFullYear()} 年 {today.getMonth() + 1} 月{' '}
                  {['日', '一', '二', '三', '四', '五', '六'][today.getDay()]}
                </div>
                <div className="text-xs text-slate-500 mt-1">今日排班狀態</div>
              </div>

              {/* Status Cards */}
              <div className="space-y-3 mb-4">
                {rosterUnknown && (
                  <div
                    data-testid="roster-unknown"
                    className="bg-white border border-slate-200 rounded-lg p-3 text-sm text-slate-500 text-center"
                  >
                    部門人員名單僅主管可查看
                  </div>
                )}
                {/* Conflict Warning */}
                {hasConflict && (
                  <div className="bg-orange-100 border-2 border-orange-400 rounded-lg p-3">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-2xl">⚠️</span>
                      <span className="font-bold text-orange-800 text-lg">人力不足警告</span>
                    </div>
                    <div className="text-orange-700 text-sm">
                      需要 <span className="font-bold text-lg">{minOnDuty}</span> 人，目前僅{' '}
                      <span className="font-bold text-lg">{onDuty.length}</span> 人上班
                    </div>
                  </div>
                )}

                {/* Off Duty */}
                {offDuty.length > 0 && (
                  <div className="bg-red-50 border-2 border-red-300 rounded-lg p-3">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-2xl">🏖️</span>
                      <span className="font-bold text-red-800 text-lg">
                        休息人員 ({offDuty.length})
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {offDuty.map((user) => (
                        <span
                          key={user.id}
                          className="bg-red-200 text-red-800 px-3 py-1 rounded-full text-sm font-medium"
                        >
                          {user.name}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* On Duty */}
                {onDuty.length > 0 && (
                  <div
                    className={`border-2 rounded-lg p-3 ${
                      hasConflict
                        ? 'bg-orange-50 border-orange-300'
                        : 'bg-green-50 border-green-300'
                    }`}
                  >
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-2xl">✓</span>
                      <span
                        className={`font-bold text-lg ${hasConflict ? 'text-orange-800' : 'text-green-800'}`}
                      >
                        上班人員 ({onDuty.length})
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {onDuty.map((user) => (
                        <span
                          key={user.id}
                          className={`px-3 py-1 rounded-full text-sm font-medium ${
                            hasConflict
                              ? 'bg-orange-200 text-orange-800'
                              : 'bg-green-200 text-green-800'
                          }`}
                        >
                          {user.name}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* View Full Calendar Button */}
              <div className="sticky bottom-0 bg-gradient-to-t from-indigo-50 pt-3 -mx-4 px-4 -mb-4 pb-4">
                <button
                  onClick={() => setShowFullCalendar(!showFullCalendar)}
                  className="w-full py-3 bg-blue-600 text-white rounded-lg font-bold hover:bg-blue-700 transition flex items-center justify-center gap-2 shadow-lg"
                >
                  <span>{showFullCalendar ? '收起' : '查看'}完整月曆</span>
                  <span>{showFullCalendar ? '▲' : '▼'}</span>
                </button>
              </div>
            </div>
          );
        })()}
      </div>

      {/* Month Selector - Only visible when calendar is expanded */}
      <div
        className={`flex items-center justify-between mb-4 sm:mb-6 gap-2 ${showFullCalendar ? '' : 'hidden'}`}
      >
        <button
          onClick={() => {
            const newMonth = selectedMonth.month === 1 ? 12 : selectedMonth.month - 1;
            const newYear = selectedMonth.month === 1 ? selectedMonth.year - 1 : selectedMonth.year;
            setSelectedMonth({ year: newYear, month: newMonth });
          }}
          className="px-2 sm:px-4 py-2 bg-slate-100 rounded-lg hover:bg-slate-200 transition text-sm sm:text-base flex-shrink-0"
        >
          <span className="hidden sm:inline">← 上個月</span>
          <span className="sm:hidden">←</span>
        </button>
        <h2 className="text-base sm:text-xl font-bold text-slate-800 text-center">
          {selectedMonth.year} 年 {selectedMonth.month} 月
          <span className="hidden sm:inline">排班表</span>
          {!canApprove && (
            <span className="text-xs sm:text-sm text-slate-500 block sm:inline sm:ml-2">
              （我的排班）
            </span>
          )}
        </h2>
        <button
          onClick={() => {
            const newMonth = selectedMonth.month === 12 ? 1 : selectedMonth.month + 1;
            const newYear =
              selectedMonth.month === 12 ? selectedMonth.year + 1 : selectedMonth.year;
            setSelectedMonth({ year: newYear, month: newMonth });
          }}
          className="px-2 sm:px-4 py-2 bg-slate-100 rounded-lg hover:bg-slate-200 transition text-sm sm:text-base flex-shrink-0"
        >
          <span className="hidden sm:inline">下個月 →</span>
          <span className="sm:hidden">→</span>
        </button>
      </div>

      {/* Calendar Grid - Only visible when expanded */}
      <div className={`space-y-2 ${showFullCalendar ? '' : 'hidden'}`}>
        {/* Weekday Headers */}
        <div className="grid grid-cols-7 gap-1 sm:gap-2 mb-2">
          {['日', '一', '二', '三', '四', '五', '六'].map((day) => (
            <div
              key={day}
              className="text-center font-bold text-slate-600 py-1 sm:py-2 text-sm sm:text-base"
            >
              {day}
            </div>
          ))}
        </div>

        {/* Calendar Days */}
        <div className="grid grid-cols-7 gap-1 sm:gap-2">
          {(() => {
            const daysInMonth = getDaysInMonth(selectedMonth.year, selectedMonth.month);
            const firstDay = getFirstDayOfMonth(selectedMonth.year, selectedMonth.month);
            const days = [];
            const today = new Date();
            const isCurrentMonth =
              today.getFullYear() === selectedMonth.year &&
              today.getMonth() + 1 === selectedMonth.month;

            // Empty cells
            for (let i = 0; i < firstDay; i++) {
              days.push(<div key={`empty-${i}`} className="aspect-square" />);
            }

            // Days
            for (let day = 1; day <= daysInMonth; day++) {
              const isToday = isCurrentMonth && today.getDate() === day;
              const onDuty = dailyStats[day]?.onDuty || [];
              const offDuty = dailyStats[day]?.offDuty || [];
              const isWeekend = (firstDay + day - 1) % 7 === 0 || (firstDay + day - 1) % 7 === 6;

              days.push(
                <div
                  key={day}
                  className={`border rounded-lg p-1 sm:p-2 min-h-[80px] sm:min-h-[120px] ${
                    isToday
                      ? 'border-blue-500 border-2 bg-blue-50'
                      : isWeekend
                        ? 'bg-slate-50'
                        : 'bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span
                      className={`font-bold text-sm sm:text-base ${isToday ? 'text-blue-600' : 'text-slate-700'}`}
                    >
                      {day}
                    </span>
                    {isToday && <span className="text-xs sm:text-[10px] text-blue-600">今天</span>}
                  </div>

                  <div className="space-y-0.5 sm:space-y-1 text-xs sm:text-[10px]">
                    {(() => {
                      const deptUsers = users.filter((u) => u.department === selectedDepartment);
                      const totalStaff = deptUsers.length;
                      const minOnDuty = rulesForm.min_on_duty_staff; // 使用規則中的值
                      const hasConflict = totalStaff > 0 && onDuty.length < minOnDuty;

                      return (
                        <>
                          {hasConflict && (
                            <div className="bg-orange-50 border border-orange-300 rounded px-1 py-0.5">
                              <p className="text-orange-700 font-bold text-xs sm:text-[10px]">
                                <span className="hidden sm:inline">⚠️ 人力不足</span>
                                <span className="sm:hidden">
                                  ⚠️ {onDuty.length}/{minOnDuty}
                                </span>
                              </p>
                              <p className="text-orange-600 text-[10px] sm:text-[9px] hidden sm:block">
                                需{minOnDuty}人，僅{onDuty.length}人
                              </p>
                            </div>
                          )}
                          {offDuty.length > 0 && (
                            <div className="bg-red-50 border border-red-200 rounded px-1 py-0.5">
                              <p className="text-red-700 font-bold text-xs sm:text-[10px] mb-1">
                                <span className="hidden sm:inline">休息 {offDuty.length}人</span>
                                <span className="sm:hidden">🏖️ {offDuty.length}</span>
                              </p>
                              <div className="flex flex-wrap gap-1 hidden sm:flex">
                                {offDuty.map((u) => (
                                  <span
                                    key={u.id}
                                    className="px-1.5 py-0.5 bg-red-100 text-red-700 rounded text-xs sm:text-[9px] font-medium"
                                  >
                                    {u.name}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                          {onDuty.length > 0 && !hasConflict && (
                            <div className="bg-green-50 border border-green-200 rounded px-1 py-0.5">
                              <p className="text-green-700 font-bold text-xs sm:text-[10px] mb-1">
                                <span className="hidden sm:inline">上班 {onDuty.length}人</span>
                                <span className="sm:hidden">✓ {onDuty.length}</span>
                              </p>
                              <div className="flex flex-wrap gap-1 hidden sm:flex">
                                {onDuty.map((u) => (
                                  <span
                                    key={u.id}
                                    className="px-1.5 py-0.5 bg-green-100 text-green-700 rounded text-xs sm:text-[9px] font-medium"
                                  >
                                    {u.name}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>
                </div>
              );
            }

            return days;
          })()}
        </div>
      </div>

      {/* Legend */}
      <div className="flex flex-wrap gap-3 sm:gap-4 mt-4 sm:mt-6 text-xs sm:text-sm">
        <div className="flex items-center gap-1.5 sm:gap-2">
          <div className="w-3 h-3 sm:w-4 sm:h-4 bg-red-50 border border-red-200 rounded"></div>
          <span>休息</span>
        </div>
        <div className="flex items-center gap-1.5 sm:gap-2">
          <div className="w-3 h-3 sm:w-4 sm:h-4 bg-green-50 border border-green-200 rounded"></div>
          <span>上班</span>
        </div>
        <div className="flex items-center gap-1.5 sm:gap-2">
          <div className="w-3 h-3 sm:w-4 sm:h-4 bg-orange-50 border border-orange-300 rounded"></div>
          <span className="hidden sm:inline">人力不足</span>
          <span className="sm:hidden">不足</span>
        </div>
        <div className="flex items-center gap-1.5 sm:gap-2">
          <div className="w-3 h-3 sm:w-4 sm:h-4 border-2 border-blue-500 rounded"></div>
          <span>今天</span>
        </div>
      </div>
    </div>
  );
}
