import { STATUS_CONFIG } from '../leaveModel';

// 狀態一律「顏色＋文字」（計畫 §1 原則 7、§4.4）
export function StatusChip({ status }: { status: string }) {
  const cfg = STATUS_CONFIG[status as keyof typeof STATUS_CONFIG];
  return (
    <span
      data-testid="status-chip"
      data-status={status}
      className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-bold whitespace-nowrap ${cfg?.color || 'bg-stone-100 text-slate-800'}`}
    >
      {cfg?.label || status}
    </span>
  );
}
