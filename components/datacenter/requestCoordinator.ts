// 數據中心的「請求協調」：序號、快取、只快取成功、reload 強制重抓、過期回應丟棄。
// 純 TS：不依賴 React，也不碰 services/api.ts（fetcher 由外面注入），所以可以直接用 jest 測。

export type CoordStatus = 'loading' | 'error' | 'ready';

export interface CoordState<T> {
  /** 這份狀態屬於哪一組條件 */
  key: string;
  status: CoordStatus;
  data: T;
  errorMessage: string;
}

/** 後端回的中文訊息才原樣顯示；斷線、非 JSON、API Error 之類一律用通用文字 */
export const GENERIC_LOAD_ERROR = '載入失敗，請檢查網路後再試';

export function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  if (!msg || !/[一-鿿]/.test(msg)) return GENERIC_LOAD_ERROR;
  if (
    /Failed to fetch|NetworkError|API Error|Unexpected token|JSON|Request failed|ERR_/i.test(msg)
  ) {
    return GENERIC_LOAD_ERROR;
  }
  return msg;
}

export interface Coordinator<T> {
  /** 取得（或載入）某組條件的資料。force=true 會略過快取 */
  request(key: string, fetcher: () => Promise<T>, force?: boolean): void;
  /** 清掉某組條件的快取並重抓 */
  reload(key: string, fetcher: () => Promise<T>): void;
  /** 目前快取裡有沒有這組條件 */
  has(key: string): boolean;
  /** 元件卸載後呼叫：之後的回應都不再通知 */
  dispose(): void;
  /** 取消 dispose：React StrictMode（開發模式）會「掛載→卸載→再掛載」同一個元件，再掛載時要恢復通知 */
  resume(): void;
}

export function createCoordinator<T>(
  empty: T,
  onChange: (s: CoordState<T>) => void
): Coordinator<T> {
  const cache = new Map<string, T>();
  let seq = 0;
  let disposed = false;
  const emit = (s: CoordState<T>) => {
    if (!disposed) onChange(s);
  };

  const request = (key: string, fetcher: () => Promise<T>, force = false) => {
    // 不論有沒有命中快取，每次請求都換新序號：先前還在飛的別組條件回應一律視為過期
    const my = ++seq;
    if (!force && cache.has(key)) {
      emit({ key, status: 'ready', data: cache.get(key) as T, errorMessage: '' });
      return;
    }
    emit({ key, status: 'loading', data: empty, errorMessage: '' });
    fetcher().then(
      (data) => {
        if (my !== seq) return; // 過期回應
        cache.set(key, data);
        emit({ key, status: 'ready', data, errorMessage: '' });
      },
      (e: unknown) => {
        if (my !== seq) return;
        emit({ key, status: 'error', data: empty, errorMessage: friendlyError(e) }); // 失敗不進快取
      }
    );
  };

  return {
    request,
    reload(key, fetcher) {
      cache.delete(key);
      request(key, fetcher, true);
    },
    has: (key) => cache.has(key),
    dispose() {
      disposed = true;
    },
    resume() {
      disposed = false;
    },
  };
}
