import {
  SUBMIT_GIVEUP_MS,
  SUBMIT_SLOW_MS,
  NETWORK_RETRY_LATER_MESSAGE,
  devSwitchMs,
  isUncertainFailure,
} from './attendanceModel';

/**
 * 送出請求的逾時防護（打卡小工具、補登面板、橫幅、主管確認／退回共用）。
 * 8 秒顯示「網路較慢」（只在有給 onSlow 時）、25 秒不再等待，當成「沒拿到回應」（TypeError）。
 * 伺服器可能其實已經寫入，所以呼叫端要自己重抓資料判斷結果。
 * 間隔可由 window.__attSlowMs／__attGiveUpMs 縮短（只在開發建置，e2e 用）。
 */
export const slowMs = (): number =>
  devSwitchMs((window as any).__attSlowMs, SUBMIT_SLOW_MS, import.meta.env.DEV);

export const giveUpMs = (): number =>
  Math.max(
    slowMs() + 500,
    devSwitchMs((window as any).__attGiveUpMs, SUBMIT_GIVEUP_MS, import.meta.env.DEV)
  );

export function withSlowGuard<T>(p: Promise<T>, onSlow?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t1 = onSlow ? setTimeout(onSlow, slowMs()) : null;
    const t2 = setTimeout(() => {
      if (t1) clearTimeout(t1);
      reject(new TypeError('Failed to fetch'));
    }, giveUpMs());
    const done = () => {
      if (t1) clearTimeout(t1);
      clearTimeout(t2);
    };
    p.then(
      (v) => {
        done();
        resolve(v);
      },
      (e) => {
        done();
        reject(e);
      }
    );
  });
}

/** 給使用者看的錯誤文字：沒拿到回應（斷線、逾時、代理層錯誤）一律「網路不穩，請稍後再試」，不顯示英文 */
export function userErrorMessage(e: unknown, fallback: string): string {
  if (isUncertainFailure(e)) return NETWORK_RETRY_LATER_MESSAGE;
  const msg = (e as { message?: unknown } | null)?.message;
  return typeof msg === 'string' && msg ? msg : fallback;
}
