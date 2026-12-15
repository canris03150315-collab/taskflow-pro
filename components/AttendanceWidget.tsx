import React, { useState, useEffect, useRef, useCallback } from 'react';
import { AlertTriangle, Copy, FilePlus2, MapPin, Moon, RefreshCw, Sun } from 'lucide-react';
import { User, AttendanceRecord } from '../types';
import { api } from '../services/api';
import { useToast } from './Toast';
import { showConfirm } from '../utils/dialogService';
import {
  parseStored,
  fmtHm,
  fmtDurationZh,
  fmtClock24,
  elapsedMinutes,
  isNetworkError,
  NETWORK_ERROR_MESSAGE,
  clockedInMessage,
  clockedOutMessage,
  forgotPrevConfirmText,
  SUBMIT_SLOW_MESSAGE,
  NETWORK_CONFIRMED_FAILED_MESSAGE,
  NETWORK_CANNOT_CONFIRM_MESSAGE,
  CONFIRM_RECHECK_MS,
  isUncertainFailure,
  devSwitchMs,
} from './attendance/attendanceModel';
import { usePunchFixes } from './attendance/usePunchFixes';
import { giveUpMs, withSlowGuard as guardRequest } from './attendance/slowGuard';
import { PunchFixBanner } from './attendance/PunchFixBanner';
import { PunchFixSheet, PunchFixTarget } from './attendance/PunchFixSheet';
import { PunchFix, pickPromptTarget, shouldWarnClockOut } from './attendance/punchFixModel';

interface AttendanceWidgetProps {
  currentUser: User;
}

/** B1a：網路失敗後等使用者按「再試一次」時要記住的事（含失敗前的狀態，用來判斷其實有沒有成功） */
type RetryInfo =
  | { kind: 'in'; forgot: boolean; prevId?: string; beforeOpenId: string | null }
  | { kind: 'out'; recordId: string };

/** 重抓狀態後，判斷剛才「網路失敗」的那次打卡其實已經成功了嗎 */
function retryConfirmed(info: RetryInfo, latest: AttendanceRecord | null): boolean {
  if (!latest) return false;
  if (info.kind === 'in') return !latest.clockOut && latest.id !== info.beforeOpenId;
  return latest.id === info.recordId && !!latest.clockOut && !latest.clockoutMissing;
}

/** B4：本頁簽退後，「再次上班」鎖住的毫秒數 */
const CLOCK_IN_COOLDOWN_MS = 2000;

// Capture current GPS — best-effort. Never throws; resolves null if blocked / timeout / unsupported.
// (Log-only mode: clock-in always succeeds even without GPS.)
const captureLocation = (): Promise<{ lat: number; lng: number } | null> =>
  new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (val: { lat: number; lng: number } | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    navigator.geolocation.getCurrentPosition(
      (pos) => finish({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
      () => finish(null),
      { timeout: 8000, maximumAge: 60000, enableHighAccuracy: true }
    );
    setTimeout(() => finish(null), 8500);
  });

// Build platform-specific instructions for re-enabling geolocation.
// Verified against official browser vendor docs (Chrome / Apple / Mozilla 2025).
type PermissionGuide = {
  platform: string;
  iconHint: string; // what to visually look for
  steps: string[];
  fallbackUrl?: string; // chrome://settings... URL the user can paste in a new tab
};

function getPermissionInstructions(): PermissionGuide {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isIOS = /iPad|iPhone|iPod/.test(ua);
  const isAndroid = /android/i.test(ua);
  const isMac = /Macintosh/.test(ua) && !isIOS;
  const isFirefox = /Firefox\//.test(ua);
  const isChromiumDesktop = !isIOS && !isAndroid && /Chrome\//.test(ua) && !isFirefox;

  if (isIOS) {
    return {
      platform: 'iPhone / iPad（Safari）',
      iconHint: '畫面最底部（或頂部）網址列上的「aA」按鈕',
      steps: [
        '點網址列上的「aA」按鈕（iOS 預設在底部）',
        '選「網站設定」→ 把「位置」改成「允許」',
        '若 iOS 18.2 以上：設定 → App → Safari → 網站設定 → 位置',
        '確認 設定 → 隱私權與安全性 → 定位服務 → Safari 網站 已開啟',
      ],
    };
  }
  if (isAndroid) {
    return {
      platform: 'Android Chrome',
      iconHint: '網址列最左邊的「查看網站資訊」圖示（兩條橫線帶滑桿的 tune 圖示）',
      steps: [
        '點網址列最左邊的「查看網站資訊」圖示',
        '點「權限」→ 找到「位置」',
        '選「造訪這個網站時允許」',
        '若仍不行：手機設定 → 應用程式 → Chrome → 權限 → 位置 → 使用時允許',
      ],
    };
  }
  if (isFirefox) {
    return {
      platform: 'Firefox',
      iconHint: '網址列鎖頭右側的「權限」滑桿圖示（不是齒輪、也不是盾牌）',
      steps: [
        '點網址列鎖頭右側的「權限」滑桿圖示',
        '找到「存取你的位置資訊」、改為「允許」',
        '若無此圖示：按 Ctrl+I（Mac 按 ⌘+I）開「頁面資訊」',
        '在「權限」分頁、把「存取你的位置」取消「使用預設值」、點「允許」',
      ],
    };
  }
  if (isMac) {
    // Safari on Mac vs Chrome on Mac
    const isSafariMac = /Safari\//.test(ua) && !/Chrome\//.test(ua);
    if (isSafariMac) {
      return {
        platform: 'Mac Safari',
        iconHint: '網址列左側智慧搜尋欄旁的「頁面選單按鈕」（小選單圖示）',
        steps: [
          '點網址列的「頁面選單按鈕」→「網站設定」',
          '把「位置」改成「允許」',
          '或：上方功能表 Safari → 設定 → 網站 → 位置 → 此網站改「允許」',
          '確認 系統設定 → 隱私權與安全性 → 定位服務 → Safari 已開啟',
        ],
      };
    }
    // Mac Chrome — fall through to chromium desktop block below
  }
  if (isChromiumDesktop) {
    return {
      platform: '電腦 Chrome / Edge',
      iconHint:
        '網址列最左邊的「查看網站資訊」圖示（兩條橫線帶圓點的滑桿圖示，2023/9 起取代舊鎖頭）',
      steps: [
        '點網址列最左邊的「查看網站資訊」圖示',
        '點下方的【重設權限】按鈕（toggle 改 ON 在某些版本沒用）',
        '關掉彈窗、按 F5 重新整理頁面',
        '再按打卡、Chrome 會跳新的詢問視窗、選「允許」',
        '進階：若上述失敗、點「網站設定」→ 權限 → 位置 → 下拉改「允許」',
      ],
      fallbackUrl: 'chrome://settings/content/location',
    };
  }
  // Generic fallback
  return {
    platform: '瀏覽器',
    iconHint: '網址列左邊的小圖示',
    steps: [
      '點網址列左邊那個小圖示（可能是滑桿、鎖頭或 ⓘ）',
      '找到「位置」或「網站設定」→「位置」',
      '改成「允許」',
      '重新整理此頁',
    ],
  };
}

export const AttendanceWidget: React.FC<AttendanceWidgetProps> = ({ currentUser }) => {
  const toast = useToast();
  const [record, setRecord] = useState<AttendanceRecord | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [currentTime, setCurrentTime] = useState(new Date());
  // B4：本頁剛由「上班中」簽退成「已下班」後 2 秒內，「再次上班」不能按（重新整理、回前景、隔天載入都不套用）
  const [coolingDown, setCoolingDown] = useState(false);
  const cooldownTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 補登：資料（失敗只記 console，不影響打卡）與面板
  const { mine, refresh: refreshFixes } = usePunchFixes(currentUser?.id);
  const [sheet, setSheet] = useState<{
    target: PunchFixTarget;
    justClockedInAt?: string | null;
    auto?: boolean;
  } | null>(null);
  // 補登確認或老闆自補後，漏卡會從清單消失：此時打卡卡片的狀態區（「上一班沒有下班卡」）要跟著重抓
  const prevMissingIdsRef = useRef<string[] | null>(null);
  const sheetOpenRef = useRef(false);
  sheetOpenRef.current = sheet !== null;
  const widgetRef = useRef<HTMLDivElement>(null);
  // B1a：網路失敗後，錯誤訊息旁的「再試一次」
  const [retry, setRetry] = useState<RetryInfo | null>(null);
  // 錯誤顯示在小工具內（role=alert）；一般提示（你已在 08:32 上班…）用 notice
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // B1b：送出超過 8 秒顯示「網路較慢」
  const [slow, setSlow] = useState(false);
  // 同步鎖：state 在同一個事件迴圈內還沒更新，連點兩下會讀到舊值；ref 立即生效
  const busyRef = useRef(false);
  // 「上一班忘了打下班？」確認框開著的同步鎖：連點只會出現一個確認框
  const confirmingRef = useRef(false);
  const mountedRef = useRef(true);
  // 網路失敗後的背景確認：每次新的送出都換一個編號，舊的確認結果就不再套用
  const attemptRef = useRef(0);
  const recheckTimers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (cooldownTimer.current) clearTimeout(cooldownTimer.current);
      recheckTimers.current.forEach((t) => clearTimeout(t));
    };
  }, []);

  useEffect(() => {
    // Clock Timer
    // Optimization: Pause timer when hidden
    const updateTime = () => {
      if (!document.hidden) {
        setCurrentTime(new Date());
      }
    };
    const timer = setInterval(updateTime, 1000);
    return () => clearInterval(timer);
  }, []);

  /**
   * 補登資料顯示某筆漏卡已不在清單（確認、主管直接補登、老闆自補）：靜默重抓一次打卡狀態。
   * 只在「清單少了一筆」的那一刻跑一次（不是看目前狀態），所以不會迴圈；打卡進行中不動，
   * 抓的途中開始了新的打卡動作也丟掉這次結果，避免蓋掉剛打卡的畫面。
   */
  useEffect(() => {
    if (!mine) return;
    const ids = mine.missing.map((m) => m.recordId);
    const prev = prevMissingIdsRef.current;
    prevMissingIdsRef.current = ids;
    if (!prev || !prev.some((id) => !ids.includes(id))) return;
    if (busyRef.current) return;
    const attempt = attemptRef.current;
    void guardRequest(api.attendance.getStatus())
      .then((data) => {
        if (!mountedRef.current || busyRef.current || attempt !== attemptRef.current) return;
        setRecord(data);
        setLoadFailed(false);
      })
      .catch((error) =>
        console.error('Failed to refresh attendance status after punch fix', error)
      );
  }, [mine]);

  /** 重抓目前狀態。回傳最新紀錄；請求失敗回 undefined（不把「查不到」當成「沒有紀錄」） */
  const refreshStatus = useCallback(
    async (silent: boolean): Promise<AttendanceRecord | null | undefined> => {
      try {
        const data = await api.attendance.getStatus();
        if (!mountedRef.current) return undefined;
        setRecord(data);
        setLoadFailed(false);
        return data;
      } catch (error) {
        console.error('Failed to load attendance status', error);
        if (mountedRef.current && !silent) setLoadFailed(true);
        return undefined;
      } finally {
        if (mountedRef.current && !silent) setIsLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    setIsLoading(true);
    void refreshStatus(false);
  }, [currentUser, refreshStatus]);

  // 頁面回到前景（切回分頁、手機解鎖）就重抓：第二台裝置打過卡時這台才不會顯示舊狀態
  useEffect(() => {
    const onBack = () => {
      if (document.hidden || busyRef.current) return;
      void refreshStatus(true);
    };
    document.addEventListener('visibilitychange', onBack);
    window.addEventListener('focus', onBack);
    return () => {
      document.removeEventListener('visibilitychange', onBack);
      window.removeEventListener('focus', onBack);
    };
  }, [refreshStatus]);

  // Detect geolocation permission state up-front so we can guide users
  // whose browser has blocked us (JS cannot re-prompt after explicit block).
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.permissions) return;
    let cancelled = false;
    let status: PermissionStatus | null = null;
    const handler = () => {
      if (!cancelled && status) setPermissionDenied(status.state === 'denied');
    };
    navigator.permissions
      .query({ name: 'geolocation' as PermissionName })
      .then((s) => {
        if (cancelled) return;
        status = s;
        setPermissionDenied(s.state === 'denied');
        s.addEventListener?.('change', handler);
      })
      .catch(() => {
        /* silent — older browsers may not support */
      });
    return () => {
      cancelled = true;
      if (status) status.removeEventListener?.('change', handler);
    };
  }, []);

  const handleRetryPermission = async () => {
    // Permissions API state is unreliable after manual toggle (Chrome bug).
    // Actually try getCurrentPosition — if it returns coords, permission really works.
    const loc = await captureLocation();
    if (loc) {
      setPermissionDenied(false);
      toast.success('位置權限已恢復，可以打卡了');
      return;
    }
    // GPS failed. Could be: still denied, or Permissions API + page state out of sync.
    // Re-check API as a second signal.
    let apiState: PermissionState | null = null;
    if (navigator.permissions) {
      try {
        const s = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
        apiState = s.state;
      } catch {
        /* ignore */
      }
    }
    if (apiState && apiState !== 'denied') {
      // Browser says OK but GPS failed — almost always needs a hard reload
      toast.error('權限看起來已開啟、但頁面狀態還沒更新。請按下方「重新整理頁面」');
    } else {
      toast.error('仍未取得位置權限。請再次確認步驟、或重新整理頁面');
    }
  };

  const handleReloadPage = () => {
    window.location.reload();
  };

  /**
   * B1b：只在小工具內處理逾時（不動共用的 request）。8 秒顯示「網路較慢」，25 秒不再等待，
   * 當成網路失敗（伺服器可能已經寫入，之後由 handleNetworkFailure 重抓狀態確認）。
   * 逾時防護與間隔設定在 attendance/slowGuard.ts（補登面板、橫幅、主管端共用）。
   */
  const withSlowGuard = <T,>(p: Promise<T>): Promise<T> =>
    guardRequest(p, () => {
      if (mountedRef.current) setSlow(true);
    });

  /** 確認狀態也套同一個逾時：逾時當成「查不到」（undefined），不會讓按鈕卡住 */
  const confirmStatus = (): Promise<AttendanceRecord | null | undefined> =>
    new Promise((resolve) => {
      const t = setTimeout(() => resolve(undefined), giveUpMs());
      void refreshStatus(true).then((v) => {
        clearTimeout(t);
        resolve(v);
      });
    });

  const clearRechecks = () => {
    recheckTimers.current.forEach((t) => clearTimeout(t));
    recheckTimers.current = [];
  };

  /** 打卡已經成功之後才在背景取位置、補到該筆紀錄；任何失敗都靜默（位置只是記錄，不擋打卡） */
  const locateInBackground = (recordId: string) => {
    void captureLocation()
      .then((loc) => (loc ? api.attendance.updateLocation(recordId, loc) : undefined))
      .catch(() => {
        /* 靜默 */
      });
  };

  /**
   * B1a：打卡請求沒拿到伺服器回應（網路層錯誤）。伺服器可能已經寫入，所以不說「失敗」：
   * 先顯示誠實的訊息，立刻自動重抓狀態；若其實已成功就改顯示成功狀態，否則留著「再試一次」。
   */
  const confirmedNotice = (info: RetryInfo, latest: AttendanceRecord) =>
    info.kind === 'in'
      ? `已確認：你已在 ${fmtHm(latest.clockIn, latest.date)} 上班`
      : `已確認：你已在 ${fmtHm(latest.clockOut, latest.date)} 下班，本班 ${fmtDurationZh(latest.durationMinutes || 0)}`;

  /**
   * 背景確認（不卡按鈕）：確認完一定改寫訊息，不再停在「畫面會自動確認」。
   * 已成功 → 成功狀態；確認沒成功 → 請再按一次；確認本身失敗 → 稍後再試。
   * 訊息還在時再排 5 秒、15 秒後各重抓一次，接住「放棄等待之後才落地」的請求。
   */
  const confirmAfterFailure = async (info: RetryInfo, attempt: number) => {
    const applyIfDone = (latest: AttendanceRecord | null | undefined): boolean => {
      if (latest && retryConfirmed(info, latest)) {
        clearRechecks();
        setErrorMsg(null);
        setRetry(null);
        setNotice(confirmedNotice(info, latest));
        return true;
      }
      return false;
    };
    const stale = () => !mountedRef.current || attempt !== attemptRef.current;
    const latest = await confirmStatus();
    if (stale()) return;
    if (applyIfDone(latest)) return;
    setErrorMsg(
      latest === undefined ? NETWORK_CANNOT_CONFIRM_MESSAGE : NETWORK_CONFIRMED_FAILED_MESSAGE
    );
    for (const ms of CONFIRM_RECHECK_MS) {
      recheckTimers.current.push(
        setTimeout(async () => {
          if (stale() || busyRef.current) return;
          const l = await confirmStatus();
          if (stale() || busyRef.current) return;
          applyIfDone(l);
        }, ms)
      );
    }
  };

  /**
   * B1a：打卡請求沒拿到可信的回應。伺服器可能已經寫入，所以不說「失敗」：
   * 先顯示誠實的訊息並立刻放開按鈕，再在背景確認狀態（見 confirmAfterFailure）。
   */
  const handleNetworkFailure = (info: RetryInfo) => {
    setSlow(false);
    setErrorMsg(NETWORK_ERROR_MESSAGE);
    setRetry(info);
    void confirmAfterFailure(info, attemptRef.current);
  };

  /** 自動跳出的面板關閉後，焦點移到打卡主按鈕（原本的上班鈕已換成下班鈕） */
  const focusMainButton = () => {
    requestAnimationFrame(() => {
      const btn = widgetRef.current?.querySelector<HTMLElement>(
        '[data-testid="att-clock-out-btn"], [data-testid="att-clock-in-btn"]'
      );
      btn?.focus();
    });
  };

  /**
   * 打卡成功「之後」才在背景讀補登資料；讀不到或很慢都不影響打卡成功的顯示。
   * 有沒申請、跳不到 2 次的漏卡就開補登面板。
   */
  const promptAfterClockIn = async (clockInIso: string) => {
    const latest = await refreshFixes();
    if (!mountedRef.current || sheetOpenRef.current) return;
    // 上班時間損毀的漏卡不自動跳（面板只會說請找老闆處理），橫幅仍會列出
    const t = pickPromptTarget(
      latest ? { ...latest, missing: latest.missing.filter((m) => m.clockIn !== null) } : null
    );
    if (!t) return;
    setSheet({
      target: { mode: 'record', recordId: t.recordId, countPrompt: true },
      justClockedInAt: clockInIso,
      auto: true,
    });
  };

  /** 下班時被判定超過 13 小時：紀錄已標成待補登，直接開面板（不計次），帶剛才按下班的時間當建議 */
  const promptAfterClockOut = async (rec: AttendanceRecord & { attemptedAt?: string }) => {
    const latest = await refreshFixes();
    if (!mountedRef.current || sheetOpenRef.current) return;
    setSheet({
      target: {
        mode: 'record',
        recordId: rec.id,
        attemptedAt: rec.attemptedAt,
        item: latest?.missing.find((m) => m.recordId === rec.id) || {
          recordId: rec.id,
          date: rec.date,
          clockIn: rec.clockIn || null,
          promptCount: 0,
          request: null,
        },
      },
      auto: true,
    });
  };

  const closeSheet = () => {
    const wasAuto = sheet?.auto;
    setSheet(null);
    void refreshFixes();
    if (wasAuto) focusMainButton();
  };

  const handleSubmitted = (req: PunchFix | null, how?: 'applied') => {
    const wasAuto = sheet?.auto;
    setSheet(null);
    if (how === 'applied') {
      // 老闆送出即生效，回應在路上掉了：重抓後那一班已經處理完，不是錯誤
      setNotice('這一班已補登完成');
      void refreshFixes();
    } else if (req && req.status === 'APPROVED') {
      // 老闆自己補登：送出即生效，不需要再看一次結果
      setNotice(`已補登，工時 ${fmtDurationZh(req.minutes)}`);
      void api.attendance.fixes
        .seen(req.id)
        .catch((e) => console.error('Failed to mark punch fix as seen', e))
        .finally(() => void refreshFixes());
    } else {
      setNotice('已送出，等主管確認');
      void refreshFixes();
    }
    if (wasAuto) focusMainButton();
  };

  const handleClockIn = async (forgotPrevious = false, forgotPreviousId?: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    attemptRef.current++;
    clearRechecks();
    setIsSubmitting(true);
    setErrorMsg(null);
    setNotice(null);
    setRetry(null);
    const beforeOpenId = record && !record.clockOut ? record.id : null;
    try {
      const res = await withSlowGuard(
        api.attendance.clockInEx(
          currentUser.id,
          forgotPrevious ? { forgotPrevious: true, forgotPreviousId } : undefined
        )
      );
      if (res.forgotPreviousAborted || !res.record) {
        // 別台裝置剛簽退：後端整個放棄，沒有開新班
        setNotice('打卡狀態剛剛已經變更，已為你重新整理，請確認目前狀態');
        await confirmStatus();
        return;
      }
      setRecord(res.record);
      if (res.alreadyClockedIn) {
        setNotice(`你已在 ${fmtHm(res.record.clockIn, res.record.date)} 上班`);
      } else if (forgotPrevious) {
        toast.success(
          `已開始新的一班（${fmtHm(res.record.clockIn, res.record.date)}），請補上一班的下班時間`
        );
        locateInBackground(res.record.id);
        void promptAfterClockIn(res.record.clockIn);
      } else {
        toast.success(clockedInMessage(res.record.clockIn));
        locateInBackground(res.record.id);
        void promptAfterClockIn(res.record.clockIn);
      }
    } catch (e: any) {
      console.error(e);
      if (isUncertainFailure(e)) {
        handleNetworkFailure({
          kind: 'in',
          forgot: forgotPrevious,
          prevId: forgotPreviousId,
          beforeOpenId,
        });
      } else {
        setErrorMsg(e?.message || '打卡失敗，請稍後再試');
        await confirmStatus();
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) {
        setIsSubmitting(false);
        setSlow(false);
      }
    }
  };

  const handleClockOut = async () => {
    if (!record || busyRef.current) return;
    busyRef.current = true;
    attemptRef.current++;
    clearRechecks();
    setIsSubmitting(true);
    setErrorMsg(null);
    setNotice(null);
    setRetry(null);
    const recordId = record.id;
    try {
      const data = await withSlowGuard(api.attendance.clockOut(record.id, null));
      setRecord(data);
      if (data.clockoutMissing) {
        void promptAfterClockOut(data);
      } else {
        toast.success(clockedOutMessage(data.durationMinutes));
        locateInBackground(data.id);
        // B4：剛由上班中轉成已下班，2 秒內「再次上班」鎖住
        setCoolingDown(true);
        if (cooldownTimer.current) clearTimeout(cooldownTimer.current);
        cooldownTimer.current = setTimeout(
          () => {
            if (mountedRef.current) setCoolingDown(false);
          },
          devSwitchMs((window as any).__attCooldownMs, CLOCK_IN_COOLDOWN_MS, import.meta.env.DEV)
        );
      }
    } catch (e: any) {
      console.error('Clock out failed', e);
      if (isUncertainFailure(e)) {
        handleNetworkFailure({ kind: 'out', recordId });
        return;
      }
      const msg: string = e?.message || '簽退失敗';
      const latest = await confirmStatus();
      if (msg.includes('尚未打卡') && latest && latest.clockOut && !latest.clockoutMissing) {
        // 第二台裝置已經下班了：不是錯誤
        setNotice(`你已在 ${fmtHm(latest.clockOut, latest.date)} 下班`);
      } else {
        setErrorMsg(msg);
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) {
        setIsSubmitting(false);
        setSlow(false);
      }
    }
  };

  const handleForgotPrevious = async () => {
    if (busyRef.current || confirmingRef.current) return;
    confirmingRef.current = true;
    // 確認的是「現在畫面上這一筆」：後端只對這個 id 生效，狀態變了（別台簽退、已被標記）就放棄
    const prevId = record && !record.clockOut ? record.id : undefined;
    let ok = false;
    try {
      ok = await showConfirm(forgotPrevConfirmText(record?.clockIn, record?.date), {
        title: '上一班忘了打下班？',
        confirmText: '確定，開始新的一班',
      });
    } finally {
      confirmingRef.current = false;
    }
    if (!ok) return;
    await handleClockIn(true, prevId);
  };

  /** B1a「再試一次」：先重抓狀態，確認仍未打卡才重送（其實已成功就只顯示成功） */
  const handleRetry = async () => {
    const info = retry;
    if (!info || busyRef.current) return;
    busyRef.current = true;
    attemptRef.current++;
    clearRechecks();
    setIsSubmitting(true);
    setErrorMsg(null);
    let stillOffline = false;
    let confirmed = false;
    try {
      const latest = await confirmStatus();
      if (latest === undefined) {
        stillOffline = true;
      } else if (retryConfirmed(info, latest)) {
        confirmed = true;
        setRetry(null);
        setNotice(confirmedNotice(info, latest!));
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) {
        setIsSubmitting(false);
        setSlow(false);
      }
    }
    if (!mountedRef.current || confirmed) return;
    if (stillOffline) {
      setErrorMsg(NETWORK_CANNOT_CONFIRM_MESSAGE);
      return;
    }
    setRetry(null);
    if (info.kind === 'in') await handleClockIn(info.forgot, info.prevId);
    else await handleClockOut();
  };

  /** 上班中已過的時間：「7 小時 1 分」 */
  const workedText = () => {
    if (!record) return fmtDurationZh(0);
    const startMs = parseStored(record.clockIn, record.date);
    return fmtDurationZh(elapsedMinutes(startMs, currentTime.getTime()));
  };

  if (isLoading)
    return (
      <div
        data-testid="att-widget-loading"
        role="status"
        aria-label="載入打卡狀態"
        className="h-32 bg-slate-100 rounded-2xl animate-pulse"
      ></div>
    );

  const isOnline = !!record && !record.clockOut;
  const isOffline = !!record && !!record.clockOut;
  const isPending = !!record && !!record.clockoutMissing;
  // 上班滿 11 小時 30 分：狀態區改橘色，提醒下班要打卡
  const workedMin = record
    ? elapsedMinutes(parseStored(record.clockIn, record.date), currentTime.getTime())
    : 0;
  const warnClockOut = isOnline && shouldWarnClockOut(workedMin);

  // B2：定位被封鎖時的說明，放在打卡鈕下方、預設收成一行
  const permissionGuide = permissionDenied
    ? (() => {
        const guide = getPermissionInstructions();
        return (
          <details
            data-testid="att-widget-permission-guide"
            className="w-full mt-2 bg-amber-50 border border-amber-200 rounded-lg px-2.5 text-left"
          >
            <summary
              data-testid="att-widget-permission-summary"
              className="min-h-[44px] text-xs font-bold text-amber-800 cursor-pointer list-none flex items-center gap-1.5"
            >
              <MapPin className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
              <span>定位未開啟，仍可打卡｜怎麼開啟</span>
            </summary>
            <div className="pb-2.5 pt-2 border-t border-amber-200">
              <div className="text-xs font-bold text-slate-600 uppercase mb-1.5">
                {guide.platform}
              </div>
              <div className="text-xs text-slate-600 bg-white border border-amber-200 rounded p-2 mb-2">
                <span className="font-bold text-amber-800">要找的圖示：</span>
                {guide.iconHint}
              </div>
              <ol className="space-y-1 text-xs text-slate-700 mb-2">
                {guide.steps.map((step, i) => (
                  <li key={i} className="flex gap-1.5">
                    <span className="font-black text-amber-800 flex-shrink-0">{i + 1}.</span>
                    <span>{step}</span>
                  </li>
                ))}
              </ol>
              {guide.fallbackUrl && (
                <button
                  onClick={async () => {
                    const url = guide.fallbackUrl!;
                    try {
                      await navigator.clipboard.writeText(url);
                      toast.success(`已複製 ${url}，請貼到新分頁網址列`);
                    } catch {
                      toast.error(`請手動複製：${url}`);
                    }
                  }}
                  className="w-full min-h-[44px] py-1 mb-1.5 bg-white border border-amber-300 hover:bg-amber-100 active:bg-amber-200 text-amber-800 rounded text-xs font-bold transition inline-flex items-center justify-center gap-1"
                >
                  <Copy className="w-4 h-4" aria-hidden="true" />
                  複製設定頁網址（{guide.fallbackUrl}）
                </button>
              )}
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  onClick={handleRetryPermission}
                  className="min-h-[44px] py-1.5 bg-amber-700 hover:bg-amber-800 active:bg-amber-900 text-white rounded text-xs font-bold transition"
                >
                  我已開啟，重試
                </button>
                <button
                  onClick={handleReloadPage}
                  className="min-h-[44px] py-1.5 bg-white border border-amber-400 hover:bg-amber-50 active:bg-amber-100 text-amber-800 rounded text-xs font-bold transition inline-flex items-center justify-center gap-1"
                >
                  <RefreshCw className="w-4 h-4" aria-hidden="true" />
                  重新整理頁面
                </button>
              </div>
              <div className="text-xs text-slate-600 mt-1.5 text-center leading-relaxed">
                <span className="font-bold">為什麼瀏覽器不會再問我？</span>
                <br />
                你之前對此網站點過「封鎖」、瀏覽器記住了、永遠不會再彈出詢問。
                <br />
                必須去網站設定把「位置」改成「允許」才能恢復。
              </div>
            </div>
          </details>
        );
      })()
    : null;

  return (
    <div
      ref={widgetRef}
      data-testid="att-widget"
      data-state={isOnline ? 'working' : isPending ? 'pending' : isOffline ? 'done' : 'idle'}
      className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-6 flex flex-col items-center justify-between relative overflow-hidden"
    >
      {/* Background Status Indicator */}
      <div
        className={`absolute top-0 left-0 w-full h-1.5 ${isOnline ? 'bg-emerald-500' : 'bg-slate-300'}`}
      ></div>

      <PunchFixBanner
        mine={mine}
        onOpen={(target) => setSheet({ target })}
        onChanged={() => void refreshFixes()}
      />

      <div className="text-center w-full mb-4">
        <h3 className="text-slate-500 font-bold text-xs uppercase mb-1">現在時間</h3>
        <div
          data-testid="att-widget-clock"
          className="text-3xl font-black font-mono text-slate-800 tracking-tight"
        >
          {fmtClock24(currentTime.getTime())}
        </div>
        {isOnline && (
          <div
            data-testid="att-widget-status"
            data-warn={warnClockOut ? 'true' : undefined}
            className={`mt-3 rounded-xl border px-3 py-2 ${
              warnClockOut
                ? 'bg-orange-50 border-orange-300 text-orange-900'
                : 'bg-green-50 border-green-200 text-green-900'
            }`}
          >
            <div
              className={`flex items-center justify-center gap-1.5 text-xs font-bold ${
                warnClockOut ? 'text-orange-800' : 'text-green-800'
              }`}
            >
              {warnClockOut ? (
                <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              ) : (
                <span
                  className="inline-block w-2 h-2 rounded-full bg-emerald-500 animate-pulse"
                  aria-hidden="true"
                />
              )}
              上班中
            </div>
            <div className="text-xl font-black">已上班 {fmtHm(record!.clockIn, record!.date)}</div>
            <div className="text-sm font-bold">
              已上班 {workedText()}
              {warnClockOut && '，下班記得打卡'}
            </div>
          </div>
        )}
        {isOffline && !isPending && (
          <div
            data-testid="att-widget-status"
            className="mt-3 rounded-xl bg-slate-100 border border-slate-200 px-3 py-2 text-slate-800"
          >
            <div className="flex items-center justify-center gap-1.5 text-lg font-black">
              <Moon className="w-5 h-5" aria-hidden="true" />
              已下班，本班 {fmtDurationZh(record!.durationMinutes || 0)}
            </div>
          </div>
        )}
        {isPending && (
          <div
            data-testid="att-widget-status"
            className="mt-3 rounded-xl bg-amber-100 border border-amber-200 px-3 py-2 text-amber-900 text-base font-bold inline-flex items-center justify-center gap-1.5"
          >
            <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
            上一班沒有下班卡
          </div>
        )}
      </div>

      {loadFailed && (
        <div
          role="alert"
          data-testid="att-widget-load-error"
          className="w-full mb-3 p-2.5 rounded-lg bg-orange-50 border border-orange-200 text-xs text-orange-800 flex items-center justify-between gap-2"
        >
          <span>無法取得目前的打卡狀態，畫面上的狀態可能不是最新的。</span>
          <button
            type="button"
            onClick={() => {
              setIsLoading(true);
              void refreshStatus(false);
            }}
            className="min-h-[44px] px-3 rounded-lg border border-orange-300 bg-white font-bold whitespace-nowrap"
          >
            重新載入
          </button>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          data-testid="att-widget-error"
          className="w-full mb-3 p-2.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 flex items-center justify-between gap-2"
        >
          <span>{errorMsg}</span>
          {retry && (
            <button
              type="button"
              data-testid="att-widget-retry"
              onClick={() => void handleRetry()}
              disabled={isSubmitting}
              className="min-h-[44px] px-3 rounded-lg border border-red-300 bg-white font-bold text-red-700 whitespace-nowrap disabled:opacity-50"
            >
              再試一次
            </button>
          )}
        </div>
      )}

      {slow && isSubmitting && (
        <div
          role="status"
          data-testid="att-widget-slow"
          className="w-full mb-3 p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-800"
        >
          {SUBMIT_SLOW_MESSAGE}
        </div>
      )}

      {notice && (
        <div
          role="status"
          data-testid="att-widget-notice"
          className="w-full mb-3 p-2.5 rounded-lg bg-blue-50 border border-blue-200 text-sm text-blue-800"
        >
          {notice}
        </div>
      )}

      {isOnline ? (
        <>
          <button
            type="button"
            data-testid="att-clock-out-btn"
            onClick={handleClockOut}
            disabled={isSubmitting}
            className="w-full min-h-[48px] py-3 bg-slate-800 hover:bg-slate-700 text-white rounded-xl font-bold shadow-lg transition flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? (
              '處理中...'
            ) : (
              <>
                <Moon className="w-5 h-5" aria-hidden="true" />
                下班簽退
              </>
            )}
          </button>
          <button
            type="button"
            data-testid="att-forgot-prev-link"
            onClick={handleForgotPrevious}
            disabled={isSubmitting}
            className="mt-5 min-h-[44px] px-3 text-sm font-bold text-slate-600 underline underline-offset-2 hover:text-slate-800 disabled:opacity-50"
          >
            上一班忘了打下班？
          </button>
        </>
      ) : (
        <button
          type="button"
          data-testid="att-clock-in-btn"
          onClick={() => handleClockIn(false)}
          disabled={isSubmitting || coolingDown}
          className={`w-full min-h-[48px] py-3 rounded-xl font-bold transition flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed ${
            record && !isPending
              ? 'bg-white text-green-700 border border-green-600 hover:bg-green-50'
              : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-lg shadow-emerald-200'
          }`}
        >
          {isSubmitting ? (
            '處理中...'
          ) : (
            <>
              <Sun className="w-5 h-5" aria-hidden="true" />
              {record && !isPending ? '再次上班' : '上班打卡'}
            </>
          )}
        </button>
      )}

      {permissionGuide}

      <button
        type="button"
        data-testid="fix-day-open"
        onClick={() => setSheet({ target: { mode: 'day' } })}
        className="mt-4 min-h-[44px] px-3 inline-flex items-center gap-1.5 text-sm font-bold text-slate-600 underline underline-offset-2 hover:text-slate-800"
      >
        <FilePlus2 className="w-4 h-4" aria-hidden="true" />
        補登打卡
      </button>
      <p className="text-xs text-slate-500 text-center">
        早上忘了打上班卡、或整天忘了打，都從這裡補
      </p>

      {record && (
        <div
          data-testid="att-widget-times"
          className="mt-4 text-xs text-slate-600 font-mono w-full flex justify-between border-t border-slate-100 pt-2"
        >
          <span>上班 {fmtHm(record.clockIn, record.date)}</span>
          {record.clockOut && !isPending && <span>下班 {fmtHm(record.clockOut, record.date)}</span>}
        </div>
      )}

      {sheet && (
        <PunchFixSheet
          target={sheet.target}
          mine={mine}
          refresh={refreshFixes}
          justClockedInAt={sheet.justClockedInAt}
          immediate={currentUser?.role === 'BOSS'}
          onClose={closeSheet}
          onSubmitted={handleSubmitted}
        />
      )}
    </div>
  );
};
