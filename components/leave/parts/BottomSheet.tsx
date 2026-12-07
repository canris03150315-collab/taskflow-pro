import { KeyboardEvent as ReactKeyboardEvent, ReactNode, useEffect, useRef } from 'react';
import { X } from 'lucide-react';

interface BottomSheetProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** 固定在面板底部的一列（不跟內容捲動） */
  footer?: ReactNode;
  /** 掛在 role="dialog" 元素上的 data-testid */
  testId?: string;
  /** 桌面寬度：md 約 448px、lg 約 576px、xl 約 768px */
  size?: 'md' | 'lg' | 'xl';
  /** false＝Esc、點背景、關閉鈕都無效（送出中） */
  dismissible?: boolean;
}

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const SIZE_CLASS = { md: 'sm:max-w-md', lg: 'sm:max-w-xl', xl: 'sm:max-w-3xl' } as const;

let sheetSeq = 0;

/**
 * 假表頁共用面板（計畫 4.1）：手機自下滑出、桌面置中；role=dialog＋aria-modal；
 * 焦點鎖定、關閉後焦點回到原本的按鈕；Esc／點背景關閉；開著時鎖背景捲動。
 */
export function BottomSheet({
  title,
  onClose,
  children,
  footer,
  testId,
  size = 'lg',
  dismissible = true,
}: BottomSheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const downOnBackdrop = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const dismissibleRef = useRef(dismissible);
  dismissibleRef.current = dismissible;
  const titleId = useRef(`sheet-title-${++sheetSeq}`).current;

  // 開啟時記住原焦點、鎖背景捲動；關閉時還原
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const panel = panelRef.current;
    if (panel && !panel.contains(document.activeElement)) {
      // 沒有元素自己要焦點（autoFocus）時，焦點放到面板本身
      panel.focus();
    }
    return () => {
      document.body.style.overflow = prevOverflow;
      if (opener && document.contains(opener)) opener.focus();
    };
  }, []);

  // Esc 掛在 document：送出中按鈕被 disabled 後焦點會掉到 body，掛在面板上就收不到了
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // 上面蓋著確認視窗時，Esc 屬於確認視窗
      if (document.querySelector('[data-testid="confirm-dialog"]')) return;
      if (dismissibleRef.current) onCloseRef.current();
    };
    document.addEventListener('keydown', onEsc);
    return () => document.removeEventListener('keydown', onEsc);
  }, []);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return;
    const panel = panelRef.current;
    if (!panel) return;
    const items = (
      Array.prototype.slice.call(panel.querySelectorAll(FOCUSABLE)) as HTMLElement[]
    ).filter((el) => el.offsetParent !== null);
    if (items.length === 0) {
      e.preventDefault();
      panel.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && (active === first || active === panel)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-slate-900/60 animate-sheet-backdrop"
      onMouseDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        // 按下與放開都在背景上才關（從面板內拖出來不算）；用 click 才不會被點擊後的焦點移動蓋掉還原
        if (e.target === e.currentTarget && downOnBackdrop.current && dismissibleRef.current)
          onCloseRef.current();
        downOnBackdrop.current = false;
      }}
      data-testid="sheet-backdrop"
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid={testId}
        onKeyDown={onKeyDown}
        className={`bg-white w-full ${SIZE_CLASS[size]} max-h-[90dvh] flex flex-col rounded-t-2xl sm:rounded-2xl shadow-2xl outline-none animate-sheet-panel`}
      >
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 pt-4 pb-2 shrink-0">
          <h2 id={titleId} className="text-lg sm:text-xl font-bold text-slate-800">
            {title}
          </h2>
          <button
            type="button"
            data-testid="sheet-close"
            aria-label="關閉"
            disabled={!dismissible}
            onClick={() => onCloseRef.current()}
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-2">{children}</div>
        {footer && (
          <div className="shrink-0 border-t border-slate-200 px-4 sm:px-6 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
