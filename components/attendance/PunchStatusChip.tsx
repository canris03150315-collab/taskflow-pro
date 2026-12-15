import { PUNCH_STATUS, PunchStatus } from './punchFixModel';

/** 補登申請狀態標籤（外觀同假表頁的 StatusChip：顏色加文字，不只靠顏色） */
export function PunchStatusChip({ status }: { status: PunchStatus | string }) {
  const cfg = PUNCH_STATUS[status as PunchStatus];
  return (
    <span
      data-testid="punch-status-chip"
      data-status={status}
      className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-bold whitespace-nowrap ${cfg?.color || 'bg-stone-100 text-slate-800'}`}
    >
      {cfg?.label || status}
    </span>
  );
}
