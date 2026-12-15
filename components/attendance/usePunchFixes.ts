import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../services/api';
import type { MyFixes } from './punchFixModel';

/**
 * 員工自己的補登資料（漏卡清單與申請狀態）。
 *  - 載入、回前景、收到 `punch-fix-updated`（App 收到推播後送出）時更新。
 *  - 失敗回 null，只 console.error；不丟例外，打卡不受影響。
 *  - 用 ref 記住帳號：回應回來時帳號已換、或元件已卸載就丟棄；帳號變動時立刻清空（不會短暫看到上一個人的橫幅）。
 *  - 同時多個請求時只採用最後送出的那一個。
 */
export function usePunchFixes(userId: string | undefined): {
  mine: MyFixes | null;
  refresh: () => Promise<MyFixes | null>;
} {
  // 資料連同它屬於誰一起存；讀的時候帳號對不上就當作沒有
  const [state, setState] = useState<{ uid: string | undefined; data: MyFixes | null }>({
    uid: userId,
    data: null,
  });
  const userIdRef = useRef(userId);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async (): Promise<MyFixes | null> => {
    const uid = userIdRef.current;
    if (!uid) return null;
    const seq = ++seqRef.current;
    try {
      const res = await api.attendance.fixes.mine();
      // 帳號換了、元件卸載、或已有更新的請求：這份回應過期，丟棄
      if (!mountedRef.current || userIdRef.current !== uid || seq !== seqRef.current) return null;
      const data: MyFixes = {
        nowIso: res.nowIso,
        missing: Array.isArray(res.missing) ? res.missing : [],
        requests: Array.isArray(res.requests) ? res.requests : [],
      };
      setState({ uid, data });
      return data;
    } catch (error) {
      console.error('Failed to load punch fixes', error);
      return null;
    }
  }, []);

  // 帳號變動：立刻清空，再載入新帳號的資料
  useEffect(() => {
    userIdRef.current = userId;
    seqRef.current++; // 讓還在路上的舊請求過期
    setState({ uid: userId, data: null });
    if (userId) void refresh();
  }, [userId, refresh]);

  // 回前景、推播通知
  useEffect(() => {
    const onBack = () => {
      if (document.hidden) return;
      void refresh();
    };
    const onUpdated = () => void refresh();
    document.addEventListener('visibilitychange', onBack);
    window.addEventListener('focus', onBack);
    window.addEventListener('punch-fix-updated', onUpdated);
    return () => {
      document.removeEventListener('visibilitychange', onBack);
      window.removeEventListener('focus', onBack);
      window.removeEventListener('punch-fix-updated', onUpdated);
    };
  }, [refresh]);

  return { mine: state.uid === userId ? state.data : null, refresh };
}
