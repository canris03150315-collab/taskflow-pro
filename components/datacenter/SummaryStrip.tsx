import React from 'react';
import { SummaryCard, RANGE_CAP, fmtNum } from './dataCenterModel';

interface Props {
  cards: SummaryCard[];
  activeId: string | null;
  onToggle: (id: string | null) => void;
  truncated: boolean;
  total: number;
  unparsedCount: number;
}

/** 摘要列：數字由目前已載入、套用摘要卡篩選之前的同一份資料算出；點卡片＝篩選表格，再點取消 */
export const SummaryStrip: React.FC<Props> = ({
  cards,
  activeId,
  onToggle,
  truncated,
  total,
  unparsedCount,
}) => (
  <div className="space-y-2" data-testid="dc-summary">
    <div
      className={`grid grid-cols-2 gap-2 ${cards.length >= 5 ? 'lg:grid-cols-5 md:grid-cols-3' : 'md:grid-cols-4'}`}
    >
      {cards.map((c) => {
        const inner = (
          <>
            <div className="text-xs text-slate-600 mb-1">{c.label}</div>
            <div data-testid={`dc-sum-${c.id}-value`} className={`text-xl font-bold ${c.tone}`}>
              {c.value}
            </div>
            {c.note && <div className="text-xs text-slate-500 mt-0.5">{c.note}</div>}
            {c.subs && (
              <div className="mt-1 space-y-0.5">
                {c.subs.map((s) => (
                  <div key={s.label} className="flex justify-between text-xs text-slate-600 gap-2">
                    <span>{s.label}</span>
                    <span className="font-bold">{s.value}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        );
        if (!c.clickable) {
          return (
            <div
              key={c.id}
              data-testid={`dc-sum-${c.id}`}
              className="bg-white rounded-lg p-3 border border-slate-200"
            >
              {inner}
            </div>
          );
        }
        const on = activeId === c.id;
        const empty = (c.count ?? 0) === 0;
        return (
          <button
            key={c.id}
            type="button"
            data-testid={`dc-sum-${c.id}`}
            aria-pressed={on}
            aria-disabled={empty}
            onClick={() => {
              if (empty && !on) return;
              onToggle(on ? null : c.id);
            }}
            className={`text-left rounded-lg p-3 border min-h-[44px] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400 ${
              on ? 'bg-blue-50 border-blue-500 ring-2 ring-blue-200' : 'bg-white border-slate-200'
            } ${empty ? 'cursor-default' : 'hover:bg-slate-50 cursor-pointer'}`}
          >
            {inner}
            {on && <div className="text-xs font-bold text-blue-700 mt-1">篩選中，再點取消</div>}
          </button>
        );
      })}
    </div>
    {truncated && (
      <div
        data-testid="dc-truncated-note"
        className="p-2 rounded-lg bg-orange-50 border border-orange-200 text-sm text-orange-800"
      >
        僅含前 {fmtNum(RANGE_CAP)} 筆（共 {fmtNum(total)} 筆），請縮小日期區間或選部門。
      </div>
    )}
    {unparsedCount > 0 && (
      <div
        data-testid="dc-unparsed-note"
        className="p-2 rounded-lg bg-orange-50 border border-orange-200 text-sm text-orange-800"
      >
        另有 {unparsedCount} 筆時間格式無法辨識，未列入（不限所選日期，全公司可見範圍內的筆數）。
      </div>
    )}
  </div>
);
