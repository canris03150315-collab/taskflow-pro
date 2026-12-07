interface RulesModalProps {
  rulesForm: { max_days_per_month: number; submission_deadline: number; min_on_duty_staff: number };
  setRulesForm: (form: RulesModalProps['rulesForm']) => void;
  setShowRulesModal: (show: boolean) => void;
  handleSaveScheduleRules: () => void;
}

export function RulesModal({
  rulesForm,
  setRulesForm,
  setShowRulesModal,
  handleSaveScheduleRules,
}: RulesModalProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-sm animate-fade-in"
      onClick={() => setShowRulesModal(false)}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="bg-white rounded-2xl p-6 max-w-2xl w-full max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-2xl font-bold mb-6 text-slate-800">部門排休規則設定</h2>

        <div className="space-y-6">
          {/* Max Days Per Month */}
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-2">每月最多休息天數</label>
            <input
              type="number"
              value={rulesForm.max_days_per_month}
              onChange={(e) =>
                setRulesForm({
                  ...rulesForm,
                  max_days_per_month: parseInt(e.target.value) || 1,
                })
              }
              min="1"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
            <p className="text-xs text-slate-500 mt-1">員工每月最多可以選擇多少天休息</p>
          </div>

          {/* Submission Deadline */}
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-2">提交截止日期</label>
            <input
              type="number"
              value={rulesForm.submission_deadline}
              onChange={(e) =>
                setRulesForm({
                  ...rulesForm,
                  submission_deadline: parseInt(e.target.value) || 1,
                })
              }
              min="1"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
            <p className="text-xs text-slate-500 mt-1">
              每月幾號前必須提交排休（例如：3 表示每月3號前）
            </p>
          </div>

          {/* Min On Duty Staff */}
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-2">最少在職人數</label>
            <input
              type="number"
              value={rulesForm.min_on_duty_staff}
              onChange={(e) =>
                setRulesForm({
                  ...rulesForm,
                  min_on_duty_staff: parseInt(e.target.value) || 1,
                })
              }
              min="1"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            />
            <p className="text-xs text-slate-500 mt-1">部門每天必須保持的最少在職人數</p>
          </div>

          {/* Info Box */}
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
            <p className="text-sm text-blue-800">
              <span className="font-bold">💡 提示：</span>
              這些規則將應用於整個部門的排休管理。修改後將立即生效。
            </p>
          </div>
        </div>

        {/* Actions */}
        <div className="flex gap-3 mt-6">
          <button
            onClick={handleSaveScheduleRules}
            className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-bold"
          >
            保存規則
          </button>
          <button
            onClick={() => setShowRulesModal(false)}
            className="px-4 py-2 bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300 transition font-bold"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
