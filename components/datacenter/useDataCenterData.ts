import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../services/api';
import { DcTab, RangeResult, validateMonths, validateRange } from './dataCenterModel';

export interface DataCenterQuery {
  tab: DcTab;
  from: string; // 報表、任務、公費：起日（YYYY-MM-DD）
  to: string;
  periodFrom: string; // 績效：起月（YYYY-MM）
  periodTo: string;
  department: string; // 'ALL' 或部門 id
  /** 變動版本號：父層偵測到 props 變動時加一 */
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
 * 只抓目前分頁。用遞增序號丟棄過期回應；以「分頁＋條件＋版本號」為快取鍵，同鍵不重抓，reload() 強制重抓。
 * 只快取成功的結果（失敗不快取，切走再切回來會重試）；快取只活在元件掛載期間。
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

  const cache = useRef(new Map<string, RangeResult<any>>());
  const seq = useRef(0);
  const qRef = useRef(q);
  qRef.current = q;
  const [tick, setTick] = useState(0);
  const forceRef = useRef(false);
  const [state, setState] = useState<{
    key: string;
    status: 'loading' | 'error' | 'ready';
    data: RangeResult<any>;
    errorMessage: string;
  }>({ key: '', status: 'loading', data: EMPTY, errorMessage: '' });

  useEffect(() => {
    if (rangeError) return;
    const force = forceRef.current;
    forceRef.current = false;
    const hit = force ? undefined : cache.current.get(key);
    if (hit) {
      setState({ key, status: 'ready', data: hit, errorMessage: '' });
      return;
    }
    const my = ++seq.current;
    setState({ key, status: 'loading', data: EMPTY, errorMessage: '' });
    fetchOf(qRef.current)
      .then((res) => {
        if (my !== seq.current) return; // 過期回應
        const data: RangeResult<any> = {
          items: Array.isArray(res?.items) ? res.items : [],
          total: Number(res?.total) || 0,
          truncated: !!res?.truncated,
          unparsedCount: Number(res?.unparsedCount) || 0,
        };
        cache.current.set(key, data);
        setState({ key, status: 'ready', data, errorMessage: '' });
      })
      .catch((e: unknown) => {
        if (my !== seq.current) return;
        const msg = e instanceof Error && e.message ? e.message : '';
        setState({
          key,
          status: 'error',
          data: EMPTY,
          errorMessage: msg || '載入失敗，請稍後再試',
        });
      });
  }, [key, tick, rangeError]);

  const reload = useCallback(() => {
    cache.current.delete(key);
    forceRef.current = true;
    setTick((t) => t + 1);
  }, [key]);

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
