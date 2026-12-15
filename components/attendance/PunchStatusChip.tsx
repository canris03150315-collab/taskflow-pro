import { PUNCH_STATUS, PunchStatus, punchStatusLabel } from './punchFixModel';

/** 補登申請狀態標籤（外觀同假表頁的 StatusChip：顏色加文字，不只靠顏色） */
export function PunchStatusChip({
  status,
  audience = 'employee',
}: {
  status: PunchStatus | string;
  /** 員工看「等主管確認」，主管看「待確認」 */
  audience?: 'employee' | 'reviewer';
}) {
  const cfg = PUNCH_STATUS[status as PunchStatus];
  return (
    <span
      data-testid="punch-status-chip"
      data-status={status}
      className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-bold whitespace-nowrap ${cfg?.color || 'bg-stone-100 text-slate-800'}`}
    >
      {punchStatusLabel(status, audience)}
    </span>
  );
}
