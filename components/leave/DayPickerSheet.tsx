import { ChevronLeft, ChevronRight, Info, Loader2 } from 'lucide-react';
import { BottomSheet } from './parts/BottomSheet';
import { getDaysInMonth, getFirstDayOfMonth, getMonthNavBounds } from './leaveModel';

export type DayPickerMode = 'submit' | 'resubmit' | 'edit' | 'adjust';

interface DayPickerSheetProps {
  mode: DayPickerMode;
  /** adjust 時是被調整的人 */
  ownerName?: string;
  year: number;
  month: number;
  selectedDays: number[];
  /** null＝上限還在載入 */
  maxDays: number | null;
  /** 這個人（本人／被調整的人）在本月已請假的日子：灰掉不可選 */
  leaveDays: number[];
  /** 帶入原日子時被自動剔除的說明 */
  removedNotice?: string;
  /** 面板內錯誤（role=alert） */
  error?: string | null;
  /** 送出按鈕鎖住的額外原因（例如原單已被處理） */
  locked?: boolean;
  submitting: boolean;
  /** 送出中不可關 */
  dismissible?: boolean;
  onToggleDay: (day: number) => void;
  onChangeMonth?: (direction: 'prev' | 'next') => void;
  onSubmit: () => void;
  onClose: () => void;
}

const TITLE: Record<DayPickerMode, string> = {
  submit: '提交排休',
  resubmit: '修改後重送',
  edit: '修改排休',
  adjust: '調整排休',
};

const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

/** 排休選日面板：新送／修改後重送／待審修改／主管調整共用（計畫 4.2；A2 尚無餘額顯示） */
export function DayPickerSheet({
  mode,
  ownerName,
  year,
  month,
  selectedDays,
  maxDays,
  leaveDays,
  removedNotice,
  error,
  locked,
  submitting,
  dismissible = true,
  onToggleDay,
  onChangeMonth,
  onSubmit,
  onClose,
}: DayPickerSheetProps) {
  const daysInMonth = getDaysInMonth(year, month);
  const firstDay = getFirstDayOfMonth(year, month);
  const { canPrev, canNext } = getMonthNavBounds(year, month);
  const picked = selectedDays.length;
  // 主管調整別人的單：沿用現況，不在前端卡上限
  const overMax = mode !== 'adjust' && maxDays != null && picked > maxDays;
  const disabled = picked === 0 || overMax || submitting || !!locked;
  const showMonthNav = mode === 'submit' && !!onChangeMonth;

  const cells = [];
  for (let i = 0; i < firstDay; i++) cells.push(<div key={`e-${i}`} />);
  for (let day = 1; day <= daysInMonth; day++) {
    const isLeave = leaveDays.includes(day);
    const isSelected = selectedDays.includes(day);
    cells.push(
      <button
        key={day}
        type="button"
        data-testid={`day-${day}`}
        aria-pressed={isSelected}
        disabled={isLeave && !isSelected}
        onClick={() => onToggleDay(day)}
        className={`min-h-[44px] rounded-lg font-bold transition flex flex-col items-center justify-center leading-tight ${
          isLeave
            ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
            : isSelected
              ? 'bg-blue-600 text-white hover:bg-blue-700'
              : 'bg-white border border-slate-300 text-slate-700 hover:bg-blue-50 hover:border-blue-300'
        }`}
      >
        <span>{day}</span>
        {isLeave && <span className="text-[10px] font-normal">已請假</span>}
      </button>
    );
  }

  return (
    <BottomSheet
      title={TITLE[mode]}
      testId="schedule-sheet"
      size="lg"
      dismissible={dismissible}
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
          <div className="flex items-center justify-between gap-3">
            <p
              data-testid="schedule-picked-count"
              className={`text-sm font-bold ${overMax ? 'text-red-700' : 'text-slate-700'}`}
            >
              已選 {picked}／上限 {maxDays ?? '—'} 天
            </p>
            <button
              type="button"
              data-testid="schedule-submit"
              disabled={disabled}
              onClick={onSubmit}
              className="min-h-[44px] px-6 rounded-lg font-bold bg-blue-600 text-white hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed inline-flex items-center gap-2"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
              {submitting ? '送出中' : '送出'}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-3">
        {mode === 'adjust' && (
          <p className="text-sm text-orange-800 bg-orange-50 border border-orange-200 rounded-lg p-3 flex gap-2">
            <Info className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span>
              調整 {ownerName || '員工'} 的 {year} 年 {month} 月排休，調整後會重新檢查衝突。
            </span>
          </p>
        )}
        {removedNotice && (
          <p
            data-testid="day-removed-notice"
            className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3 flex gap-2"
          >
            <Info className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span>{removedNotice}</span>
          </p>
        )}

        <div className="flex items-center justify-between gap-2">
          {showMonthNav ? (
            <button
              type="button"
              data-testid="schedule-month-prev"
              aria-label="上個月"
              disabled={!canPrev}
              onClick={() => onChangeMonth?.('prev')}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-5 h-5" aria-hidden="true" />
            </button>
          ) : (
            <span className="min-w-[44px]" />
          )}
          <p data-testid="schedule-month-title" className="font-bold text-slate-800">
            {year} 年 {month} 月
          </p>
          {showMonthNav ? (
            <button
              type="button"
              data-testid="schedule-month-next"
              aria-label="下個月"
              disabled={!canNext}
              onClick={() => onChangeMonth?.('next')}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <ChevronRight className="w-5 h-5" aria-hidden="true" />
            </button>
          ) : (
            <span className="min-w-[44px]" />
          )}
        </div>

        <div className="grid grid-cols-7 gap-1 text-center text-xs font-bold text-slate-500">
          {WEEKDAYS.map((w) => (
            <div key={w}>{w}</div>
          ))}
        </div>
        <div className="grid grid-cols-7 gap-1">{cells}</div>
        {overMax && (
          <p className="text-sm text-red-700">最多只能選 {maxDays} 天，請取消幾天再送出。</p>
        )}
      </div>
    </BottomSheet>
  );
}
