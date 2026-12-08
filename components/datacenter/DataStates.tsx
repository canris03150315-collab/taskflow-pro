import React from 'react';

/** 載入中骨架（與出勤明細同一套寫法） */
export const DataSkeleton: React.FC<{ cards?: number }> = ({ cards = 4 }) => (
  <div data-testid="dc-loading" role="status" aria-label="載入資料中" className="p-4 space-y-3">
    <div
      className={`grid grid-cols-2 gap-2 ${cards >= 5 ? 'md:grid-cols-3 lg:grid-cols-5' : 'md:grid-cols-4'}`}
    >
      {Array.from({ length: cards }, (_, i) => i).map((i) => (
        <div key={i} className="h-16 bg-slate-100 rounded-lg animate-pulse" />
      ))}
    </div>
    {[0, 1, 2, 3].map((i) => (
      <div key={i} className="h-14 bg-slate-100 rounded-lg animate-pulse" />
    ))}
  </div>
);

/** 載入失敗：講原因、附重試鈕 */
export const DataError: React.FC<{ message: string; onRetry: () => void }> = ({
  message,
  onRetry,
}) => (
  <div
    role="alert"
    data-testid="dc-load-error"
    className="m-4 p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 flex items-center justify-between gap-3"
  >
    <span>{message || '載入失敗，請檢查網路後再試'}</span>
    <button
      type="button"
      data-testid="dc-retry"
      onClick={onRetry}
      className="min-h-[44px] px-3 rounded-lg bg-white border border-red-300 font-bold text-red-700 hover:bg-red-100 flex-shrink-0"
    >
      重試
    </button>
  </div>
);

/** 空狀態：顯示目前條件＋一顆放寬條件的快選鈕 */
export const DataEmpty: React.FC<{
  what: string;
  conditionText: string;
  widenLabel?: string;
  onWiden?: () => void;
}> = ({ what, conditionText, widenLabel, onWiden }) => (
  <div data-testid="dc-empty" className="py-10 px-4 text-center text-slate-600">
    <div className="font-bold">這段期間沒有{what}</div>
    <div data-testid="dc-empty-condition" className="text-sm text-slate-500 mt-1">
      目前條件：{conditionText}
    </div>
    {onWiden && widenLabel && (
      <button
        type="button"
        data-testid="dc-empty-widen"
        onClick={onWiden}
        className="mt-3 min-h-[44px] px-4 rounded-lg border border-blue-600 bg-white text-sm font-bold text-blue-700 hover:bg-blue-50"
      >
        {widenLabel}
      </button>
    )}
  </div>
);
