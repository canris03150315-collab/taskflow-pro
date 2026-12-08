import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../services/api';
import { DcTab, RangeResult, validateMonths, validateRange } from './dataCenterModel';
import { CoordState, createCoordinator } from './requestCoordinator';

export interface DataCenterQuery {
  tab: DcTab;
  from: string; // 工作日誌、任務、公費：起日（YYYY-MM-DD）
  to: string;
  periodFrom: string; // 績效：起月（YYYY-MM）
  periodTo: string;
  department: string; // 'ALL' 或部門 id
  /** 變動版本號：父層偵測到相關資料變動時加一 */
  version: number;
}

export interface DataCenterState {
  status: 'loading' | 'error' | 'ready';
  items: any[];
  total: number;
  truncated: boolean;
  unparsedCount: number;
  errorMessage: string;
  /** 條件不合法（起 > 迄等）時的提示；此時不查詢 */
  rangeError: string | null;
  reload: () => void;
}

const EMPTY: RangeResult<any> = { items: [], total: 0, truncated: false, unparsedCount: 0 };

function fetchOf(q: DataCenterQuery): Promise<RangeResult<any>> {
  const dept = q.department && q.department !== 'ALL' ? q.department : undefined;
  switch (q.tab) {
    case 'REPORTS':
      return api.workLogs.getRange(q.from, q.to, dept);
    case 'TASKS':
      return api.tasks.getRange(q.from, q.to, dept);
    case 'FINANCE':
      return api.finance.getRange(q.from, q.to, dept);
    default:
      return api.performance.getReviewsRange(q.periodFrom, q.periodTo, dept);
  }
}

/**
 * 薄包裝：只負責把「目前條件」交給 requestCoordinator（序號、快取、只快取成功、reload、過期回應丟棄
 * 都在那邊，有 jest 測）。快取只活在元件掛載期間。
 */
export function useDataCenterData(q: DataCenterQuery): DataCenterState {
  const rangeError =
    q.tab === 'PERFORMANCE'
      ? validateMonths(q.periodFrom, q.periodTo)
      : validateRange(q.from, q.to);

  const key =
    q.tab === 'PERFORMANCE'
      ? `${q.tab}|${q.periodFrom}|${q.periodTo}|${q.department}|${q.version}`
      : `${q.tab}|${q.from}|${q.to}|${q.department}|${q.version}`;

  const qRef = useRef(q);
  qRef.current = q;
  const [state, setState] = useState<CoordState<RangeResult<any>>>({
    key: '',
    status: 'loading',
    data: EMPTY,
    errorMessage: '',
  });
  const coRef = useRef<ReturnType<typeof createCoordinator<RangeResult<any>>> | null>(null);
  if (!coRef.current) coRef.current = createCoordinator<RangeResult<any>>(EMPTY, setState);
  // 掛載時恢復、卸載時停止通知（StrictMode 的假卸載後會再掛載一次，所以一定要有 resume）
  useEffect(() => {
    coRef.current?.resume();
    return () => coRef.current?.dispose();
  }, []);

  const load = useCallback(
    () =>
      fetchOf(qRef.current).then((res) => ({
        items: Array.isArray(res?.items) ? res.items : [],
        total: Number(res?.total) || 0,
        truncated: !!res?.truncated,
        unparsedCount: Number(res?.unparsedCount) || 0,
      })),
    []
  );

  useEffect(() => {
    if (rangeError) return;
    coRef.current!.request(key, load);
  }, [key, rangeError, load]);

  const reload = useCallback(() => coRef.current!.reload(key, load), [key, load]);

  // 條件剛換、新結果還沒回來的那一拍，視為載入中（避免畫面閃出上一組條件的資料）
  const stale = state.key !== key;
  const status = rangeError ? 'ready' : stale ? 'loading' : state.status;
  const data = rangeError || stale ? EMPTY : state.data;
  return {
    status,
    items: data.items,
    total: data.total,
    truncated: data.truncated,
    unparsedCount: data.unparsedCount || 0,
    errorMessage: !rangeError && !stale && state.status === 'error' ? state.errorMessage : '',
    rangeError,
    reload,
  };
}
