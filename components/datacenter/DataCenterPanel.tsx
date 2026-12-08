import React, { useEffect, useMemo, useState } from 'react';
import { useDataCenterData } from './useDataCenterData';
import { DataSkeleton, DataError, DataEmpty } from './DataStates';
import { SummaryStrip } from './SummaryStrip';
import { DataTable } from './DataTable';
import {
  DcTab,
  ExportBundle,
  buildExport,
  columnsFor,
  matchesCard,
  rangeText,
  widenPlan,
  summaryCards,
  TAB_LABEL,
} from './dataCenterModel';

const WHAT: Record<DcTab, string> = {
  REPORTS: '工作報表',
  TASKS: '任務',
  FINANCE: '公費收支',
  PERFORMANCE: '績效考核',
};

interface Props {
  tab: DcTab;
  from: string;
  to: string;
  periodFrom: string;
  periodTo: string;
  department: string;
  deptName: string;
  version: number;
  /** 空狀態「放寬條件」：把區間改成近 30 天／近三個月 */
  onWiden: (range: { from: string; to: string } | { periodFrom: string; periodTo: string }) => void;
  /** 登記匯出資料的取得函式（目前篩選後的全部列） */
  exportRef: React.MutableRefObject<(() => ExportBundle | null) | null>;
  onExportInfo: (info: { count: number; filtered: boolean } | null) => void;
}

export const DataCenterPanel: React.FC<Props> = ({
  tab,
  from,
  to,
  periodFrom,
  periodTo,
  department,
  deptName,
  version,
  onWiden,
  exportRef,
  onExportInfo,
}) => {
  const data = useDataCenterData({ tab, from, to, periodFrom, periodTo, department, version });
  const [cardId, setCardId] = useState<string | null>(null);

  const isPerf = tab === 'PERFORMANCE';
  const condKey = `${tab}|${isPerf ? `${periodFrom}|${periodTo}` : `${from}|${to}`}|${department}|${version}`;
  useEffect(() => setCardId(null), [condKey]);

  const ready = data.status === 'ready' && !data.rangeError;
  const cards = useMemo(
    () => (ready ? summaryCards(tab, data.items) : []),
    [ready, tab, data.items]
  );
  const rows = useMemo(
    () => (ready ? data.items.filter((r) => matchesCard(tab, r, cardId)) : []),
    [ready, tab, data.items, cardId]
  );

  // 匯出：目前篩選後的全部列（不受「顯示更多」限制）
  useEffect(() => {
    if (!ready) {
      exportRef.current = null;
      onExportInfo(null);
      return;
    }
    onExportInfo({ count: rows.length, filtered: cardId !== null });
    exportRef.current = () =>
      buildExport(tab, rows, {
        deptName,
        from: isPerf ? periodFrom : from,
        to: isPerf ? periodTo : to,
        truncated: data.truncated,
        total: data.total,
      });
    return () => {
      exportRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    ready,
    rows,
    cardId,
    tab,
    deptName,
    from,
    to,
    periodFrom,
    periodTo,
    data.truncated,
    data.total,
  ]);

  useEffect(() => () => onExportInfo(null), []); // eslint-disable-line react-hooks/exhaustive-deps

  if (data.rangeError) return null; // 提示由上層篩選列顯示

  const cols = columnsFor(tab);
  const condition = `${isPerf ? rangeText(periodFrom, periodTo) : rangeText(from, to)}、${deptName}`;
  const plan = widenPlan(tab, { from, to, periodFrom, periodTo });

  return (
    <div data-testid={`dc-panel-${tab.toLowerCase()}`} className="p-3 md:p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="text-sm text-slate-600" data-testid="dc-scope-note">
          {TAB_LABEL[tab]}・{condition}
        </div>
        <button
          type="button"
          data-testid="dc-refresh"
          onClick={data.reload}
          disabled={data.status === 'loading'}
          aria-busy={data.status === 'loading'}
          className="min-h-[44px] px-3 rounded-lg border border-slate-300 bg-white text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60 flex-shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
        >
          重新整理
        </button>
      </div>

      {data.status === 'loading' && (
        <DataSkeleton cards={tab === 'TASKS' || tab === 'PERFORMANCE' ? 5 : 4} />
      )}
      {data.status === 'error' && <DataError message={data.errorMessage} onRetry={data.reload} />}
      {ready && (
        <>
          {data.items.length === 0 ? (
            <DataEmpty
              what={WHAT[tab]}
              conditionText={condition}
              widenLabel={plan ? plan.label : undefined}
              onWiden={plan ? () => onWiden(plan.range) : undefined}
            />
          ) : (
            <>
              <SummaryStrip
                cards={cards}
                activeId={cardId}
                onToggle={setCardId}
                truncated={data.truncated}
                total={data.total}
                unparsedCount={data.unparsedCount}
              />
              {rows.length === 0 ? (
                <div data-testid="dc-filter-empty" className="py-8 text-center text-slate-600">
                  沒有符合條件的資料
                  <div>
                    <button
                      type="button"
                      data-testid="dc-clear-filter"
                      onClick={() => setCardId(null)}
                      className="mt-2 min-h-[44px] px-3 text-sm font-bold text-blue-700 underline underline-offset-2"
                    >
                      清除篩選
                    </button>
                  </div>
                </div>
              ) : (
                <DataTable
                  columns={cols}
                  rows={rows}
                  rowKey={(r: any) => String(r.id)}
                  resetKey={`${condKey}|${cardId}`}
                />
              )}
            </>
          )}
          {data.items.length === 0 && data.unparsedCount > 0 && (
            <div
              data-testid="dc-unparsed-note"
              className="p-2 rounded-lg bg-orange-50 border border-orange-200 text-sm text-orange-800"
            >
              另有 {data.unparsedCount} 筆時間格式無法辨識，未列入。
            </div>
          )}
        </>
      )}
    </div>
  );
};
