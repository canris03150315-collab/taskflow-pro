import { useState } from 'react';
import { Loader2, Info } from 'lucide-react';
import { BottomSheet } from './parts/BottomSheet';
import {
  LEAVE_TYPES,
  toDateString,
  calculateDays,
  getLeaveShortcutRange,
  nextEndDate,
  formatMd,
} from './leaveModel';

export interface ApplyForm {
  leave_type: string;
  start_date: string;
  end_date: string;
  days: number;
  reason: string;
}

interface ApplyLeaveSheetProps {
  form: ApplyForm;
  setForm: (form: ApplyForm) => void;
  /** 本人在所選日期內已有的排休日（YYYY-MM-DD），只做提示 */
  scheduleDates: string[];
  error?: string | null;
  submitting: boolean;
  onSubmit: () => void;
  onClose: () => void;
  /** 面板頂端的提示（例如改期重送時顯示上次駁回原因） */
  notice?: string;
  /** 日期區塊的初始模式；帶入日期時要用 'custom'，否則日期欄看不到 */
  initialMode?: DateMode;
}

export type DateMode = 'none' | 'today' | 'tomorrow' | 'custom';

const QUICK_TYPES = ['ANNUAL', 'SICK', 'PERSONAL'];
const OTHER_TYPES = LEAVE_TYPES.filter((t) => !QUICK_TYPES.includes(t.value));
const FIELD =
  'w-full min-h-[44px] px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500';
const CHOICE = 'min-h-[44px] px-4 rounded-lg font-bold text-sm border transition';

export function ApplyLeaveSheet({
  form,
  setForm,
  scheduleDates,
  error,
  submitting,
  onSubmit,
  onClose,
  notice,
  initialMode = 'none',
}: ApplyLeaveSheetProps) {
  const [mode, setMode] = useState<DateMode>(initialMode);
  const [dateError, setDateError] = useState('');
  const today = toDateString(new Date());

  const setRange = (start: string, end: string) => {
    setDateError('');
    setForm({
      ...form,
      start_date: start,
      end_date: end,
      days: start && end ? calculateDays(start, end) : 1,
    });
  };

  const pickShortcut = (kind: 'today' | 'tomorrow') => {
    setMode(kind);
    const r = getLeaveShortcutRange(kind);
    setRange(r.start, r.end);
  };

  const handleSubmit = () => {
    if (!form.start_date || !form.end_date) {
      setDateError('請選擇請假日期');
      return;
    }
    onSubmit();
  };

  const isOther = !QUICK_TYPES.includes(form.leave_type);
  const choice = (active: boolean) =>
    `${CHOICE} ${
      active
        ? 'bg-blue-600 text-white border-blue-600'
        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
    }`;

  return (
    <BottomSheet
      title="我要請假"
      testId="leave-apply-sheet"
      size="md"
      onClose={onClose}
      footer={
        <div className="space-y-2">
          {error && (
            <p
              role="alert"
              data-testid="sheet-error"
              className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2"
            >
              {error}
            </p>
          )}
          <button
            type="button"
            data-testid="leave-apply-submit"
            disabled={submitting || !form.start_date || !form.end_date}
            onClick={handleSubmit}
            className="w-full min-h-[44px] rounded-lg font-bold bg-blue-600 text-white hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {submitting ? '送出中' : '送出'}
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {notice && (
          <p
            data-testid="leave-resubmit-notice"
            className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3 break-words"
          >
            {notice}
          </p>
        )}
        <div>
          <p className="block text-sm font-bold text-slate-700 mb-2">假別</p>
          <div className="flex flex-wrap gap-2">
            {QUICK_TYPES.map((v) => (
              <button
                key={v}
                type="button"
                data-testid={`leave-type-${v}`}
                aria-pressed={form.leave_type === v}
                onClick={() => setForm({ ...form, leave_type: v })}
                className={choice(form.leave_type === v)}
              >
                {LEAVE_TYPES.find((t) => t.value === v)?.label}
              </button>
            ))}
            <select
              data-testid="leave-type-other"
              aria-label="其他假別"
              value={isOther ? form.leave_type : ''}
              onChange={(e) => e.target.value && setForm({ ...form, leave_type: e.target.value })}
              className={`${CHOICE} ${isOther ? 'bg-blue-600 text-white border-blue-600' : 'bg-white text-slate-700 border-slate-300'}`}
            >
              <option value="">其他假別</option>
              {OTHER_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div
          role="group"
          aria-labelledby="leave-date-label"
          aria-describedby={dateError ? 'leave-date-error' : undefined}
        >
          <p id="leave-date-label" className="block text-sm font-bold text-slate-700 mb-2">
            日期
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="leave-date-today"
              aria-pressed={mode === 'today'}
              onClick={() => pickShortcut('today')}
              className={choice(mode === 'today')}
            >
              今天
            </button>
            <button
              type="button"
              data-testid="leave-date-tomorrow"
              aria-pressed={mode === 'tomorrow'}
              onClick={() => pickShortcut('tomorrow')}
              className={choice(mode === 'tomorrow')}
            >
              明天
            </button>
            <button
              type="button"
              data-testid="leave-date-custom"
              aria-pressed={mode === 'custom'}
              onClick={() => {
                setMode('custom');
                setRange('', '');
              }}
              className={choice(mode === 'custom')}
            >
              自訂
            </button>
          </div>

          {mode === 'custom' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
              <label className="block text-sm text-slate-600">
                開始
                <input
                  type="date"
                  data-testid="leave-start"
                  value={form.start_date}
                  min={today}
                  aria-invalid={!!dateError}
                  aria-describedby={dateError ? 'leave-date-error' : undefined}
                  onChange={(e) => {
                    const s = e.target.value;
                    setRange(s, s ? nextEndDate(s, form.end_date) : '');
                  }}
                  className={FIELD}
                />
              </label>
              <label className="block text-sm text-slate-600">
                結束
                <input
                  type="date"
                  data-testid="leave-end"
                  value={form.end_date}
                  min={form.start_date || today}
                  aria-invalid={!!dateError}
                  aria-describedby={dateError ? 'leave-date-error' : undefined}
                  onChange={(e) => setRange(form.start_date, e.target.value)}
                  className={FIELD}
                />
              </label>
            </div>
          )}

          {form.start_date && form.end_date && (
            <p className="text-sm text-slate-600 mt-2">
              {formatMd(form.start_date)}
              {form.end_date !== form.start_date && `－${formatMd(form.end_date)}`}，共{' '}
              <span className="font-bold">{form.days}</span> 天
            </p>
          )}
          {dateError && (
            <p id="leave-date-error" role="alert" className="text-sm text-red-700 mt-2">
              {dateError}
            </p>
          )}
          {scheduleDates.length > 0 && (
            <p
              data-testid="leave-schedule-hint"
              className="mt-2 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3 flex gap-2"
            >
              <Info className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                這段期間你有排休（{scheduleDates.map((d) => formatMd(d)).join('、')}
                ），送出可能被擋。
              </span>
            </p>
          )}
        </div>

        <div>
          <label htmlFor="leave-days" className="block text-sm font-bold text-slate-700 mb-2">
            天數
          </label>
          <input
            id="leave-days"
            data-testid="leave-days"
            type="text"
            value={form.start_date && form.end_date ? String(form.days) : '—'}
            readOnly
            className={`${FIELD} bg-slate-100 text-slate-600 cursor-not-allowed`}
          />
          <p className="text-xs text-slate-500 mt-1">依日期自動計算</p>
        </div>

        <div>
          <label htmlFor="leave-reason" className="block text-sm font-bold text-slate-700 mb-2">
            原因（選填）
          </label>
          <textarea
            id="leave-reason"
            value={form.reason}
            onChange={(e) => setForm({ ...form, reason: e.target.value })}
            rows={2}
            className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
            placeholder="請簡述請假原因"
          />
        </div>
      </div>
    </BottomSheet>
  );
}
