import { Info } from 'lucide-react';
import { BottomSheet } from './parts/BottomSheet';

export interface RulesForm {
  max_days_per_month: number;
  submission_deadline: number;
  min_on_duty_staff: number;
}

interface RulesSheetProps {
  form: RulesForm;
  setForm: (form: RulesForm) => void;
  onSave: () => void;
  onClose: () => void;
}

const FIELD =
  'w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500';

/** 部門排休規則設定 */
export function RulesSheet({ form, setForm, onSave, onClose }: RulesSheetProps) {
  return (
    <BottomSheet
      title="部門排休規則設定"
      testId="rules-sheet"
      size="md"
      onClose={onClose}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-lg font-bold bg-slate-200 text-slate-700 hover:bg-slate-300"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onSave}
            className="flex-1 min-h-[44px] rounded-lg font-bold bg-blue-600 text-white hover:bg-blue-700"
          >
            保存規則
          </button>
        </div>
      }
    >
      <div className="space-y-5">
        <div>
          <label htmlFor="rule-max" className="block text-sm font-bold text-slate-700 mb-2">
            每月最多休息天數
          </label>
          <input
            id="rule-max"
            type="number"
            value={form.max_days_per_month}
            onChange={(e) =>
              setForm({ ...form, max_days_per_month: parseInt(e.target.value) || 1 })
            }
            min="1"
            className={FIELD}
          />
          <p className="text-xs text-slate-500 mt-1">員工每月最多可以選擇多少天休息</p>
        </div>
        <div>
          <label htmlFor="rule-deadline" className="block text-sm font-bold text-slate-700 mb-2">
            提交截止日期
          </label>
          <input
            id="rule-deadline"
            type="number"
            value={form.submission_deadline}
            onChange={(e) =>
              setForm({ ...form, submission_deadline: parseInt(e.target.value) || 1 })
            }
            min="1"
            className={FIELD}
          />
          <p className="text-xs text-slate-500 mt-1">
            每月幾號前提交排休（例如：3 表示每月 3 號前）
          </p>
        </div>
        <div>
          <label htmlFor="rule-min" className="block text-sm font-bold text-slate-700 mb-2">
            最少在職人數
          </label>
          <input
            id="rule-min"
            type="number"
            value={form.min_on_duty_staff}
            onChange={(e) => setForm({ ...form, min_on_duty_staff: parseInt(e.target.value) || 1 })}
            min="1"
            className={FIELD}
          />
          <p className="text-xs text-slate-500 mt-1">部門每天必須保持的最少在職人數</p>
        </div>
        <p className="text-sm text-blue-800 bg-blue-50 border border-blue-200 rounded-lg p-3 flex gap-2">
          <Info className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
          <span>這些規則會套用在整個部門的排休管理，修改後立即生效。</span>
        </p>
      </div>
    </BottomSheet>
  );
}
