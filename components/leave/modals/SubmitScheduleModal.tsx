import { getDaysInMonth, getFirstDayOfMonth } from '../leaveModel';
interface SubmitScheduleModalProps {
  scheduleForm: { month: number; year: number; selectedDays: number[]; maxDays: number };
  setShowScheduleModal: (show: boolean) => void;
  changeScheduleMonth: (direction: 'prev' | 'next') => void;
  toggleScheduleDay: (day: number) => void;
  handleSubmitSchedule: () => void;
  submitting: boolean;
}

export function SubmitScheduleModal({
  scheduleForm,
  setShowScheduleModal,
  changeScheduleMonth,
  toggleScheduleDay,
  handleSubmitSchedule,
  submitting,
}: SubmitScheduleModalProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-sm animate-fade-in"
      onClick={() => setShowScheduleModal(false)}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="bg-white rounded-2xl p-6 max-w-4xl w-full max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-2xl font-bold mb-6 text-slate-800">提交月度排休</h2>

        <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 mb-6">
          <p className="text-sm text-blue-800">
            <span className="font-bold">📅 說明：</span>
            請選擇 {scheduleForm.year} 年 {scheduleForm.month} 月要休息的日期。已選擇{' '}
            {scheduleForm.selectedDays.length} 天，最多可選 {scheduleForm.maxDays} 天。
          </p>
        </div>

        {/* Month Selector */}
        <div className="flex items-center justify-between mb-4 bg-slate-50 border border-slate-200 rounded-lg p-3">
          <button
            onClick={() => changeScheduleMonth('prev')}
            className="px-3 py-2 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition text-sm font-bold text-slate-700"
          >
            ← 上個月
          </button>
          <div className="text-center">
            <p className="text-lg font-bold text-slate-800">
              {scheduleForm.year} 年 {scheduleForm.month} 月
            </p>
            <p className="text-xs text-slate-500 mt-1">可選擇：當月至未來 3 個月</p>
          </div>
          <button
            onClick={() => changeScheduleMonth('next')}
            className="px-3 py-2 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition text-sm font-bold text-slate-700"
          >
            下個月 →
          </button>
        </div>

        {/* Calendar */}
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-center mb-4">
            <h3 className="text-lg font-bold text-slate-800">
              {scheduleForm.year} 年 {scheduleForm.month} 月
            </h3>
          </div>

          {/* Weekday headers */}
          <div className="grid grid-cols-7 gap-2 mb-2">
            {['日', '一', '二', '三', '四', '五', '六'].map((day) => (
              <div key={day} className="text-center font-bold text-slate-600 py-2">
                {day}
              </div>
            ))}
          </div>

          {/* Calendar days */}
          <div className="grid grid-cols-7 gap-2">
            {(() => {
              const daysInMonth = getDaysInMonth(scheduleForm.year, scheduleForm.month);
              const firstDay = getFirstDayOfMonth(scheduleForm.year, scheduleForm.month);
              const days = [];

              // Empty cells for days before month starts
              for (let i = 0; i < firstDay; i++) {
                days.push(<div key={`empty-${i}`} className="aspect-square" />);
              }

              // Days of the month
              for (let day = 1; day <= daysInMonth; day++) {
                const isSelected = scheduleForm.selectedDays.includes(day);
                const isWeekend = (firstDay + day - 1) % 7 === 0 || (firstDay + day - 1) % 7 === 6;

                days.push(
                  <button
                    key={day}
                    onClick={() => toggleScheduleDay(day)}
                    className={`aspect-square rounded-lg font-bold transition ${
                      isSelected
                        ? 'bg-blue-600 text-white hover:bg-blue-700'
                        : isWeekend
                          ? 'bg-slate-100 text-slate-400 hover:bg-blue-100 hover:text-blue-600'
                          : 'bg-white border border-slate-300 text-slate-700 hover:bg-blue-50 hover:border-blue-300'
                    }`}
                  >
                    {day}
                  </button>
                );
              }

              return days;
            })()}
          </div>

          {/* Selected days summary */}
          {scheduleForm.selectedDays.length > 0 && (
            <div className="mt-4 p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <p className="text-sm font-bold text-slate-700 mb-2">已選擇的休息日：</p>
              <div className="flex flex-wrap gap-2">
                {scheduleForm.selectedDays
                  .sort((a, b) => a - b)
                  .map((day) => (
                    <span
                      key={day}
                      className="px-3 py-1 bg-blue-100 text-blue-800 rounded-full text-sm font-bold"
                    >
                      {scheduleForm.month}/{day}
                    </span>
                  ))}
              </div>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex gap-3 mt-6">
          <button
            onClick={handleSubmitSchedule}
            disabled={scheduleForm.selectedDays.length === 0 || submitting}
            className={`flex-1 px-4 py-2 rounded-lg transition font-bold ${
              scheduleForm.selectedDays.length === 0 || submitting
                ? 'bg-slate-300 text-slate-500 cursor-not-allowed'
                : 'bg-blue-600 text-white hover:bg-blue-700'
            }`}
          >
            提交排休 ({scheduleForm.selectedDays.length}/{scheduleForm.maxDays} 天)
          </button>
          <button
            onClick={() => setShowScheduleModal(false)}
            className="px-4 py-2 bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300 transition font-bold"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
