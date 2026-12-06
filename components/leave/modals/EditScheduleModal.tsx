import { User } from '../../../types';
import { getDaysInMonth, getFirstDayOfMonth } from '../leaveModel';
interface EditScheduleModalProps {
  users: User[];
  editingSchedule: any;
  setEditingSchedule: (schedule: any) => void;
  editSelectedDays: number[];
  setEditSelectedDays: (days: number[]) => void;
  setShowEditScheduleModal: (show: boolean) => void;
  toggleEditDay: (day: number) => void;
  handleSaveEditedSchedule: () => void;
}

export function EditScheduleModal({
  users,
  editingSchedule,
  setEditingSchedule,
  editSelectedDays,
  setEditSelectedDays,
  setShowEditScheduleModal,
  toggleEditDay,
  handleSaveEditedSchedule,
}: EditScheduleModalProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-sm animate-fade-in"
      onClick={() => setShowEditScheduleModal(false)}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="bg-white rounded-2xl p-6 max-w-4xl w-full max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-2xl font-bold mb-6 text-slate-800">調整排班</h2>

        <div className="bg-orange-50 border border-orange-200 rounded-lg p-4 mb-6">
          <p className="text-sm text-orange-800">
            <span className="font-bold">⚠️ 主管調整：</span>
            調整 {users.find((u) => u.id === editingSchedule.user_id)?.name} 的{' '}
            {editingSchedule.year} 年 {editingSchedule.month} 月排班。 調整後將重新檢查衝突。
          </p>
        </div>

        {/* Calendar */}
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-center mb-4">
            <h3 className="text-lg font-bold text-slate-800">
              {editingSchedule.year} 年 {editingSchedule.month} 月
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
              const daysInMonth = getDaysInMonth(editingSchedule.year, editingSchedule.month);
              const firstDay = getFirstDayOfMonth(editingSchedule.year, editingSchedule.month);
              const days = [];

              // Empty cells
              for (let i = 0; i < firstDay; i++) {
                days.push(<div key={`empty-${i}`} className="aspect-square" />);
              }

              // Days
              for (let day = 1; day <= daysInMonth; day++) {
                const isSelected = editSelectedDays.includes(day);
                const isWeekend = (firstDay + day - 1) % 7 === 0 || (firstDay + day - 1) % 7 === 6;

                days.push(
                  <button
                    key={day}
                    onClick={() => toggleEditDay(day)}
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
          {editSelectedDays.length > 0 && (
            <div className="mt-4 p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <p className="text-sm font-bold text-slate-700 mb-2">已選擇的休息日：</p>
              <div className="flex flex-wrap gap-2">
                {editSelectedDays
                  .sort((a, b) => a - b)
                  .map((day) => (
                    <span
                      key={day}
                      className="px-3 py-1 bg-blue-100 text-blue-800 rounded-full text-sm font-bold"
                    >
                      {editingSchedule.month}/{day}
                    </span>
                  ))}
              </div>
            </div>
          )}
        </div>

        {/* Actions */}
        <div className="flex gap-3 mt-6">
          <button
            onClick={handleSaveEditedSchedule}
            disabled={editSelectedDays.length === 0}
            className={`flex-1 px-4 py-2 rounded-lg transition font-bold ${
              editSelectedDays.length === 0
                ? 'bg-slate-300 text-slate-500 cursor-not-allowed'
                : 'bg-blue-600 text-white hover:bg-blue-700'
            }`}
          >
            保存調整 ({editSelectedDays.length} 天)
          </button>
          <button
            onClick={() => {
              setShowEditScheduleModal(false);
              setEditingSchedule(null);
              setEditSelectedDays([]);
            }}
            className="px-4 py-2 bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300 transition font-bold"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
