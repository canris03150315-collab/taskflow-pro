import { useEffect, useRef, useState, ReactNode } from 'react';
import { MoreHorizontal } from 'lucide-react';

// 卡片右上角「⋯」選單。沒有任何選項時呼叫端不要渲染它（已取消的卡沒有選單）。
export function CardMenu({ children, disabled }: { children: ReactNode; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        data-testid="card-menu"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="更多動作"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
      >
        <MoreHorizontal className="w-5 h-5" aria-hidden="true" />
      </button>
      {open && (
        <div
          role="menu"
          onClick={() => setOpen(false)}
          className="absolute right-0 top-full mt-1 z-20 min-w-[11rem] rounded-xl border border-slate-200 bg-white shadow-lg py-1"
        >
          {children}
        </div>
      )}
    </div>
  );
}

export function MenuItem({
  children,
  onClick,
  testId,
  danger,
}: {
  children: ReactNode;
  onClick: () => void;
  testId: string;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      data-testid={testId}
      onClick={onClick}
      className={`w-full text-left px-4 min-h-[44px] text-sm font-bold hover:bg-slate-50 ${danger ? 'text-red-600' : 'text-slate-700'}`}
    >
      {children}
    </button>
  );
}
