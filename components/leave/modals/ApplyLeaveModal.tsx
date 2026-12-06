import { LEAVE_TYPES, toDateString, calculateDays } from '../leaveModel';
interface ApplyLeaveModalProps {
  applyForm: {
    leave_type: string;
    start_date: string;
    end_date: string;
    days: number;
    reason: string;
  };
  setApplyForm: (form: ApplyLeaveModalProps['applyForm']) => void;
  setShowApplyModal: (show: boolean) => void;
  handleApplyLeave: () => void;
  submitting: boolean;
}

export function ApplyLeaveModal({
  applyForm,
  setApplyForm,
  setShowApplyModal,
  handleApplyLeave,
  submitting,
}: ApplyLeaveModalProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-sm animate-fade-in"
      onClick={() => setShowApplyModal(false)}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="bg-white rounded-2xl p-6 max-w-2xl w-full max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-2xl font-bold mb-6 text-slate-800">申請假期</h2>

        <div className="space-y-4">
          {/* Leave Type */}
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-2">假別</label>
            <select
              value={applyForm.leave_type}
              onChange={(e) => setApplyForm({ ...applyForm, leave_type: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            >
              {LEAVE_TYPES.map((type) => (
                <option key={type.value} value={type.value}>
                  {type.label}
                </option>
              ))}
            </select>
          </div>

          {/* Start Date */}
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-2">開始日期</label>
            <input
              type="date"
              value={applyForm.start_date}
              onChange={(e) => {
                const newStart = e.target.value;
                // 起始日改到比結束日晚時，清空結束日
                const newEnd =
                  applyForm.end_date && newStart > applyForm.end_date ? '' : applyForm.end_date;
                setApplyForm({
                  ...applyForm,
                  start_date: newStart,
                  end_date: newEnd,
                  days: calculateDays(newStart, newEnd),
                });
              }}
              min={toDateString(new Date())}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
          </div>

          {/* End Date */}
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-2">結束日期</label>
            <input
              type="date"
              value={applyForm.end_date}
              onChange={(e) => {
                const newEnd = e.target.value;
                setApplyForm({
                  ...applyForm,
                  end_date: newEnd,
                  days: calculateDays(applyForm.start_date, newEnd),
                });
              }}
              min={applyForm.start_date || toDateString(new Date())}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
          </div>

          {/* Days */}
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-2">天數</label>
            <input
              type="number"
              value={applyForm.days}
              readOnly
              className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-slate-100 text-slate-600 cursor-not-allowed"
            />
            <p className="text-xs text-slate-500 mt-1">依開始、結束日期自動計算</p>
          </div>

          {/* Reason */}
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-2">請假原因</label>
            <textarea
              value={applyForm.reason}
              onChange={(e) => setApplyForm({ ...applyForm, reason: e.target.value })}
              rows={3}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              placeholder="請簡述請假原因..."
            />
          </div>
        </div>

        {/* Actions */}
        <div className="flex gap-3 mt-6">
          <button
            onClick={handleApplyLeave}
            disabled={submitting}
            data-testid="leave-apply-submit"
            className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-bold disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed"
          >
            {submitting ? '送出中...' : '提交申請'}
          </button>
          <button
            onClick={() => setShowApplyModal(false)}
            className="px-4 py-2 bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300 transition font-bold"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
