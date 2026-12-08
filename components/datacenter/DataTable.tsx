import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Column, cellText, DASH, num } from './dataCenterModel';

const PAGE = 100;

/** 桌面表格與手機卡片擇一渲染（不是兩套都放進 DOM 再用 CSS 藏） */
function useIsDesktop(): boolean {
  const q = '(min-width: 768px)';
  const get = () =>
    typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(q).matches : true;
  const [on, setOn] = useState(get);
  useEffect(() => {
    if (!window.matchMedia) return;
    const m = window.matchMedia(q);
    const h = () => setOn(m.matches);
    h();
    m.addEventListener('change', h);
    return () => m.removeEventListener('change', h);
  }, []);
  return on;
}

interface Props<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (r: T) => string;
  /** 換分頁或換條件時變，用來重設「顯示更多」與展開狀態 */
  resetKey: string;
}

/** 橫向捲動容器：右緣有漸層陰影（捲到底就消失）＋一行「可左右捲動」提示（只在真的有得捲時出現） */
const ScrollBox: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setMore(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
  }, []);
  useEffect(() => {
    measure();
    const el = ref.current;
    if (!el) return;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [measure]);
  return (
    <>
      <div ref={ref} onScroll={measure} data-testid="dc-scroll" className="overflow-x-auto">
        {children}
      </div>
      {more && (
        <>
          <div
            data-testid="dc-scroll-shadow"
            aria-hidden="true"
            className="pointer-events-none absolute right-0 top-0 bottom-6 w-10 bg-gradient-to-l from-slate-300/70 to-transparent"
          />
          <div data-testid="dc-scroll-hint" className="text-xs text-slate-600 text-right pt-1">
            ← 可左右捲動，看更多欄位 →
          </div>
        </>
      )}
    </>
  );
};

export function DataTable<T>({ columns, rows, rowKey, resetKey }: Props<T>) {
  const desktop = useIsDesktop();
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState<Set<string>>(new Set());
  useEffect(() => {
    setLimit(PAGE);
    setOpen(new Set());
  }, [resetKey]);

  const shown = rows.slice(0, limit);
  const toggle = (k: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(k)) n.delete(k);
      else n.add(k);
      return n;
    });

  const cell = (c: Column<T>, r: T, id: string) => {
    const t = cellText(c, r);
    if (c.bar) {
      const v = Math.min(100, Math.max(0, num(c.get(r))));
      return (
        <div className="flex items-center gap-2 min-w-[96px]">
          <div className="flex-1 bg-slate-200 h-2 rounded-full overflow-hidden" aria-hidden="true">
            <div className="bg-blue-500 h-full" style={{ width: `${v}%` }} />
          </div>
          <span className="text-xs font-bold text-slate-700 w-10 text-right">{t}</span>
        </div>
      );
    }
    const chip = c.chip ? c.chip(r) : undefined;
    if (chip && t !== DASH) {
      return (
        <span className={`inline-block px-2 py-0.5 rounded text-xs font-bold ${chip}`}>{t}</span>
      );
    }
    if (c.long && t !== DASH && (t.length > 24 || t.includes('\n'))) {
      const k = `${id}|${c.key}`;
      const isOpen = open.has(k);
      return (
        <div>
          <div className={isOpen ? 'whitespace-pre-wrap break-words' : 'line-clamp-2 break-words'}>
            {t}
          </div>
          <button
            type="button"
            data-testid={`dc-expand-${id}-${c.key}`}
            aria-expanded={isOpen}
            onClick={() => toggle(k)}
            className="min-h-[44px] md:min-h-0 text-xs font-bold text-blue-700 underline underline-offset-2"
          >
            {isOpen ? '收合' : '展開全文'}
          </button>
        </div>
      );
    }
    if (c.signed) {
      const v = num(c.get(r));
      return <span className={v < 0 ? 'text-red-700' : ''}>{t}</span>;
    }
    return <>{t}</>;
  };

  const more =
    rows.length > limit ? (
      <div className="text-center p-3">
        <button
          type="button"
          data-testid="dc-more"
          onClick={() => setLimit((n) => n + PAGE)}
          className="min-h-[44px] px-4 rounded-lg border border-slate-300 bg-white text-sm font-bold text-slate-700 hover:bg-slate-50"
        >
          顯示更多（還有 {rows.length - limit} 列）
        </button>
      </div>
    ) : null;

  if (desktop) {
    return (
      <div>
        <div className="relative">
          <ScrollBox>
            <table data-testid="dc-table" className="w-full text-left border-collapse">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-600 whitespace-nowrap">
                <tr>
                  {columns.map((c) => (
                    <th
                      key={c.key}
                      scope="col"
                      className={`p-3 ${c.align === 'right' ? 'text-right' : ''} ${c.sticky ? 'sticky left-0 z-10 bg-slate-50' : ''}`}
                    >
                      {c.title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm text-slate-700">
                {shown.map((r) => {
                  const id = rowKey(r);
                  return (
                    <tr
                      key={id}
                      data-testid={`dc-row-${id}`}
                      className="hover:bg-slate-50 align-top"
                    >
                      {columns.map((c) => (
                        <td
                          key={c.key}
                          className={`p-3 ${c.align === 'right' ? 'text-right font-mono' : ''} ${
                            c.long ? 'min-w-[10rem] max-w-xs' : 'whitespace-nowrap'
                          } ${c.sticky ? 'sticky left-0 z-10 bg-white' : ''}`}
                        >
                          {cell(c, r, id)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </ScrollBox>
        </div>
        {more}
      </div>
    );
  }

  return (
    <div data-testid="dc-cards" className="space-y-3">
      {shown.map((r) => {
        const id = rowKey(r);
        return (
          <div
            key={id}
            data-testid={`dc-row-${id}`}
            className="bg-slate-50 p-3 rounded-lg border border-slate-200 text-sm"
          >
            <dl className="space-y-1.5">
              {columns.map((c) => (
                <div key={c.key} className="flex justify-between gap-3 items-start">
                  <dt className="text-xs text-slate-600 flex-shrink-0 pt-0.5">{c.title}</dt>
                  <dd className="text-right text-slate-800 min-w-0 break-words">
                    {cell(c, r, id)}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        );
      })}
      {more}
    </div>
  );
}
