import { AlertTriangle, ChevronLeft, ChevronRight } from 'lucide-react';
import { User, DepartmentDef } from '../../types';
import { getDaysInMonth, getFirstDayOfMonth } from './leaveModel';

interface TeamCalendarTabProps {
  users: User[];
  departments: DepartmentDef[];
  reviewScope: 'ALL' | 'DEPT' | 'NONE';
  canManageRules: boolean;
  selectedDepartment: string;
  setSelectedDepartment: (id: string) => void;
  pendingByDept: (deptId: string) => number;
  selectedMonth: { year: number; month: number };
  setSelectedMonth: (month: { year: number; month: number }) => void;
  rulesForm: { max_days_per_month: number; submission_deadline: number; min_on_duty_staff: number };
  onOpenRules: () => void;
  getUsersOnDuty: (year: number, month: number, day: number) => User[];
  getUsersOffDuty: (year: number, month: number, day: number) => User[];
  dailyStats: Record<number, { onDuty: User[]; offDuty: User[] }>;
}

export function TeamCalendarTab({
  users,
  departments,
  reviewScope,
  canManageRules,
  selectedDepartment,
  setSelectedDepartment,
  pendingByDept,
  selectedMonth,
  setSelectedMonth,
  rulesForm,
  onOpenRules,
  getUsersOnDuty,
  getUsersOffDuty,
  dailyStats,
}: TeamCalendarTabProps) {
  const today = new Date();
  const todayOn = getUsersOnDuty(today.getFullYear(), today.getMonth() + 1, today.getDate());
  const todayOff = getUsersOffDuty(today.getFullYear(), today.getMonth() + 1, today.getDate());
  const minOnDuty = rulesForm.min_on_duty_staff;
  const deptUsers = users.filter((u) => u.department === selectedDepartment);
  // 員工拿不到部門人員名單（/api/users 403）時名單是空的：不能把「不知道」當成「0 人上班」
  const rosterUnknown = deptUsers.length === 0;
  const todayShort = !rosterUnknown && todayOn.length < minOnDuty;

  const goMonth = (delta: number) => {
    const d = new Date(selectedMonth.year, selectedMonth.month - 1 + delta, 1);
    setSelectedMonth({ year: d.getFullYear(), month: d.getMonth() + 1 });
  };

  const daysInMonth = getDaysInMonth(selectedMonth.year, selectedMonth.month);
  const firstDay = getFirstDayOfMonth(selectedMonth.year, selectedMonth.month);
  const isCurrentMonth =
    today.getFullYear() === selectedMonth.year && today.getMonth() + 1 === selectedMonth.month;

  return (
    <div className="space-y-4">
      {/* 今日摘要（取代 400px 今日卡） */}
      <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-2">
        {rosterUnknown ? (
          <p data-testid="roster-unknown" className="text-sm text-slate-500">
            部門人員名單僅主管可查看
          </p>
        ) : (
          <p
            data-testid="team-today-summary"
            className="text-sm font-bold text-slate-800 flex flex-wrap items-center gap-2"
          >
            <span>
              今天：在職 {todayOn.length} 人／休 {todayOff.length} 人
            </span>
            {todayShort && (
              <span className="inline-flex items-center gap-1 text-orange-700">
                <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                人力不足警告（需要 {minOnDuty} 人）
              </span>
            )}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p
            data-testid="team-rules-line"
            className="text-xs text-slate-500 flex flex-wrap gap-x-3"
          >
            <span>規則：</span>
            <span>{`每月最多 ${rulesForm.max_days_per_month} 天排休`}</span>
            <span>{`建議每月 ${rulesForm.submission_deadline} 號前提交`}</span>
            <span>{`最少 ${rulesForm.min_on_duty_staff} 人在職`}</span>
          </p>
          {canManageRules && (
            <button
              type="button"
              data-testid="rules-open"
              onClick={onOpenRules}
              className="min-h-[44px] px-4 rounded-lg bg-slate-100 text-slate-700 text-sm font-bold hover:bg-slate-200"
            >
              修改規則
            </button>
          )}
        </div>
        {reviewScope === 'ALL' && (
          <label className="text-sm text-slate-600 flex items-center gap-2">
            部門
            <select
              data-testid="dept-select"
              value={selectedDepartment}
              onChange={(e) => setSelectedDepartment(e.target.value)}
              className="min-h-[44px] px-3 border border-slate-300 rounded-lg text-sm"
            >
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {pendingByDept(d.id) > 0 ? ` (${pendingByDept(d.id)})` : ''}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {/* 月份切換 */}
      <div className="bg-white rounded-xl border border-slate-200 p-3 sm:p-4">
        <div className="flex items-center justify-between gap-2 mb-3">
          <button
            type="button"
            data-testid="team-prev"
            aria-label="上個月"
            onClick={() => goMonth(-1)}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg bg-slate-100 hover:bg-slate-200"
          >
            <ChevronLeft className="w-5 h-5" aria-hidden="true" />
          </button>
          <h2
            data-testid="team-month-title"
            className="text-base sm:text-xl font-bold text-slate-800 text-center"
          >
            {selectedMonth.year} 年 {selectedMonth.month} 月
          </h2>
          <button
            type="button"
            data-testid="team-next"
            aria-label="下個月"
            onClick={() => goMonth(1)}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg bg-slate-100 hover:bg-slate-200"
          >
            <ChevronRight className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-7 gap-1 sm:gap-2 mb-1">
          {['日', '一', '二', '三', '四', '五', '六'].map((d) => (
            <div key={d} className="text-center font-bold text-slate-600 py-1 text-xs sm:text-base">
              {d}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1 sm:gap-2">
          {Array.from({ length: firstDay }).map((_, i) => (
            <div key={`e${i}`} className="aspect-square" />
          ))}
          {Array.from({ length: daysInMonth }).map((_, idx) => {
            const day = idx + 1;
            const isToday = isCurrentMonth && today.getDate() === day;
            const onDuty = dailyStats[day]?.onDuty || [];
            const offDuty = dailyStats[day]?.offDuty || [];
            const isWeekend = (firstDay + day - 1) % 7 === 0 || (firstDay + day - 1) % 7 === 6;
            const short = deptUsers.length > 0 && onDuty.length < minOnDuty;
            return (
              <div
                key={day}
                className={`border rounded-lg p-1 sm:p-2 min-h-[64px] sm:min-h-[110px] min-w-0 ${
                  isToday
                    ? 'border-blue-500 border-2 bg-blue-50'
                    : isWeekend
                      ? 'bg-slate-50'
                      : 'bg-white'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span
                    className={`font-bold text-xs sm:text-base ${isToday ? 'text-blue-600' : 'text-slate-700'}`}
                  >
                    {day}
                  </span>
                  {short && (
                    <AlertTriangle className="w-3.5 h-3.5 text-orange-600" aria-label="人力不足" />
                  )}
                </div>
                {offDuty.length > 0 && (
                  <div className="bg-red-50 border border-red-200 rounded px-1 py-0.5 text-red-700 text-[10px] sm:text-xs">
                    <p className="font-bold">休 {offDuty.length}</p>
                    <div className="hidden sm:flex flex-wrap gap-1 mt-0.5">
                      {offDuty.map((u) => (
                        <span key={u.id} className="px-1 bg-red-100 rounded text-[10px]">
                          {u.name}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap gap-3 mt-4 text-xs sm:text-sm text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 bg-red-50 border border-red-200 rounded" /> 休息
          </span>
          <span className="inline-flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-orange-600" aria-hidden="true" /> 人力不足
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-3 h-3 border-2 border-blue-500 rounded" /> 今天
          </span>
        </div>
      </div>
    </div>
  );
}
