import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { User, DepartmentDef, hasPermission } from '../../types';
import { api } from '../../services/api';
import { useToast } from '../Toast';
import { showConfirm } from '../../utils/dialogService';
import {
  LeaveRequest,
  ScheduleRequest,
  getReviewScope,
  canReviewItem as canReviewItemFor,
  getRuleTargetDept,
  canPickRuleDept,
  countPendingSchedules,
  getDefaultTab,
  getSeenStorageKey,
  parseSeenMap,
  computeUnseenResults,
  buildSeenMap,
  SeenMap,
  MyItemStatus,
  getLeaveDaysInMonth,
  stripLeaveDays,
  formatRemovedNotice,
  getScheduleDatesInRange,
  getMonthNavBounds,
  getNextMonth,
  isPastMonthSchedule,
  samePendingIds,
  isStaleResponse,
  parseSelectedDays,
  formatMdRange,
  formatScheduleMonth,
  buildResubmitForm,
  toDateString,
  isActiveUser,
  isPendingLeave,
  isOffOnDate,
  evaluateStaffingItem,
  requesterDept,
  StaffingResult,
  StaffingItem,
  pickBatchApprovable,
  pickRuleDeptsToLoad,
  loadRulesLimited,
  classifyBatchApproveError,
  RULE_LOAD_LIMIT,
  expandDateRange,
  LEAVE_TYPES,
  normalizeLeaveType,
} from './leaveModel';
import { MyLeaveTab } from './MyLeaveTab';
import { ReviewInboxTab } from './ReviewInboxTab';
import { TeamCalendarTab } from './TeamCalendarTab';
import { ApplyLeaveSheet, DateMode } from './ApplyLeaveSheet';
import { RulesSheet } from './RulesSheet';
import { DayPickerSheet, DayPickerMode } from './DayPickerSheet';
import { RejectSheet } from './RejectSheet';
import { ListSkeleton } from './parts/ListSkeleton';
import { PunchRejectSheet } from '../attendance/PunchFixReviewCard';
import { userErrorMessage, withSlowGuard } from '../attendance/slowGuard';
import { NETWORK_RETRY_LATER_MESSAGE, isUncertainFailure } from '../attendance/attendanceModel';
import {
  PunchFixReviewItem,
  canSeePunchReview,
  countPendingPunchByDept,
  mergePunchFixes,
} from '../attendance/punchFixModel';

type TabKey = 'mine' | 'review' | 'team';

interface PickerState {
  mode: DayPickerMode;
  year: number;
  month: number;
  selectedDays: number[];
  /** 這張單的主人（本人，或被主管調整的人） */
  ownerId: string;
  ownerName?: string;
  /** 這張單主人所屬部門：天數上限用它的規則 */
  ownerDept: string;
  /** 天數上限；null＝還在載入 */
  maxDays: number | null;
  scheduleId?: string;
  removedNotice?: string;
  error?: string | null;
  /** 原單已被處理：不能再送 */
  locked?: boolean;
  /** 「修改」時舊單已撤回（再按送出只送新單） */
  oldWithdrawn?: boolean;
}

interface LeavePageProps {
  currentUser: User;
  users: User[];
  departments: DepartmentDef[];
  leaves: LeaveRequest[];
  onRefresh: () => void;
  /** 待審總數（由 App 持有，側欄徽章與 tab-review 共用同一個值） */
  pendingTotal: number;
  /** 排休清單抓完或動作後回寫給 App（App 自己過濾待審，不會觸發再抓） */
  onSchedulesChanged: (list: ScheduleRequest[], requestedBy?: string) => void;
  /** App 每次更新待審（回前景、60 秒）就 +1；頁內清單落後時才重抓 */
  refreshTick: number;
  /** 排休推播訊號：每收到 SCHEDULE_* 推播就 +1，變動時無條件重抓排休 */
  scheduleSignal: number;
  /** App 目前的待審排休 id */
  appPendingScheduleIds: string[];
  /** 等我確認的補登申請（App 抓；伺服器已依權限過濾，前端不另套請假的審核權限） */
  punchFixes: PunchFixReviewItem[];
  /** 補登處理後或需要重抓時，請 App 重抓等我確認的清單；回傳抓到的清單（失敗或逾時回 null） */
  onPunchFixesChanged: () => Promise<PunchFixReviewItem[] | null> | void;
  /** 每次 +1 就切到「待我審核」（從今日總覽點進來） */
  openReviewSignal: number;
}

export function LeavePage({
  currentUser,
  users,
  departments,
  leaves,
  onRefresh,
  pendingTotal,
  onSchedulesChanged,
  refreshTick,
  scheduleSignal,
  appPendingScheduleIds,
  punchFixes,
  onPunchFixesChanged,
  openReviewSignal,
}: LeavePageProps) {
  const toast = useToast();

  const reviewScope = getReviewScope(currentUser);
  const canApprove = reviewScope !== 'NONE';
  const canReviewItem = useCallback(
    (ownerId: string) => canReviewItemFor(currentUser, ownerId),
    [currentUser]
  );

  const [schedules, setSchedules] = useState<ScheduleRequest[]>([]);
  // 目前登入者 id：非同步回應回來時比對（登出／換人後才到的回應要丟掉）
  const currentUserIdRef = useRef<string | null>(currentUser.id);
  useEffect(() => {
    currentUserIdRef.current = currentUser.id;
    return () => {
      currentUserIdRef.current = null;
    };
  }, [currentUser.id]);

  const [schedulesLoaded, setSchedulesLoaded] = useState(false);
  const [schedulesLoadFailed, setSchedulesLoadFailed] = useState(false);

  // ---- 結果提示：我的單狀態變了而且還沒看 → 新結果／tab-mine-dot ----
  const seenStorageKey = getSeenStorageKey(currentUser.id);
  const [seenMap, setSeenMap] = useState<SeenMap | null>(() => {
    try {
      return parseSeenMap(localStorage.getItem(seenStorageKey));
    } catch {
      return null;
    }
  });
  const myItems: MyItemStatus[] = useMemo(
    () => [
      ...leaves
        .filter((l) => l.user_id === currentUser.id)
        .map((l) => ({ key: `leave:${l.id}`, status: l.status })),
      ...schedules
        .filter((s) => s.user_id === currentUser.id)
        .map((s) => ({ key: `schedule:${s.id}`, status: s.status })),
    ],
    [leaves, schedules, currentUser.id]
  );
  const myItemsRef = useRef(myItems);
  myItemsRef.current = myItems;
  const writeSeen = useCallback(() => {
    const map = buildSeenMap(myItemsRef.current);
    setSeenMap(map);
    try {
      localStorage.setItem(seenStorageKey, JSON.stringify(map));
    } catch {
      /* 瀏覽器不給寫就算了：最壞只是下次再提示一次 */
    }
  }, [seenStorageKey]);
  // 資料載入完才判斷；沒有紀錄（新裝置／第一次）→ 當作都看過，直接寫基準
  useEffect(() => {
    if (schedulesLoaded && seenMap === null) writeSeen();
  }, [schedulesLoaded, seenMap, writeSeen]);
  const newResultKeys = useMemo(
    () => (schedulesLoaded ? computeUnseenResults(myItems, seenMap) : []),
    [schedulesLoaded, myItems, seenMap]
  );

  // 預設分頁：審核者且有待審 → 待我審核；其餘 → 我的假
  const [activeTab, setActiveTab] = useState<TabKey>(() => getDefaultTab(canApprove, pendingTotal));
  // 使用者是否手動點過分頁；點過就不再自動切換
  const userPickedTabRef = useRef(false);
  const autoSwitchedRef = useRef(false);
  // 資料晚到：第一次出現待審時自動切到待我審核一次
  useEffect(() => {
    if (autoSwitchedRef.current) return;
    if (canApprove && pendingTotal > 0) {
      autoSwitchedRef.current = true;
      if (!userPickedTabRef.current) setActiveTab('review');
    }
  }, [canApprove, pendingTotal]);

  // 動作後卡片留在原位：記「本次檢視中剛處理過的單」（D-1）
  const [handledKeys, setHandledKeys] = useState<Set<string>>(new Set());
  const markHandled = (key: string) => setHandledKeys((prev) => new Set(prev).add(key));
  // 補登：剛處理過的（用伺服器回傳的新狀態）、已處理清單、卡片內的提示、退回面板
  const [handledPunches, setHandledPunches] = useState<Map<string, PunchFixReviewItem>>(new Map());
  const [donePunches, setDonePunches] = useState<PunchFixReviewItem[]>([]);
  const doneLoadedRef = useRef(false);
  const doneLoadingRef = useRef(false);
  const [punchNotes, setPunchNotes] = useState<Record<string, string>>({});
  const [punchRejectTarget, setPunchRejectTarget] = useState<PunchFixReviewItem | null>(null);
  const [punchRejectBusy, setPunchRejectBusy] = useState(false);
  const [punchRejectError, setPunchRejectError] = useState<string | null>(null);
  const showPunch = canSeePunchReview(currentUser.role);
  const clearHandled = useCallback(() => {
    setHandledKeys((prev) => (prev.size ? new Set() : prev));
    setHandledPunches((prev) => (prev.size ? new Map() : prev));
    setPunchNotes((prev) => (Object.keys(prev).length ? {} : prev));
  }, []);

  const pickTab = (tab: TabKey) => {
    userPickedTabRef.current = true;
    clearHandled();
    setActiveTab(tab);
  };

  // 從今日總覽點「N 筆補登等你確認」：切到待我審核，之後不會被資料晚到的自動切換搶走（已掛載也有效）
  useEffect(() => {
    if (openReviewSignal <= 0 || !canApprove) return;
    autoSwitchedRef.current = true;
    pickTab('review');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openReviewSignal]);

  // 停在「我的假」滿 3 秒，或離開這個分頁／頁面時，把目前狀態寫回「已看過」
  // （資料還沒載入時不動作，也避免開發模式 StrictMode 的假卸載提早寫入）
  useEffect(() => {
    if (activeTab !== 'mine' || !schedulesLoaded) return;
    const timer = window.setTimeout(writeSeen, 3000);
    return () => {
      window.clearTimeout(timer);
      writeSeen();
    };
  }, [activeTab, schedulesLoaded, writeSeen]);

  const [showApplyModal, setShowApplyModal] = useState(false);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // 駁回小視窗（請假與排休共用）
  const [rejectTarget, setRejectTarget] = useState<{
    kind: 'leave' | 'schedule';
    id: string;
  } | null>(null);
  const [rejectNotes, setRejectNotes] = useState('');
  // 選日面板（新送／修改後重送／待審修改／主管調整共用）
  const [picker, setPicker] = useState<PickerState | null>(null);
  // 面板內的伺服器錯誤（請假面板）
  const [applyError, setApplyError] = useState<string | null>(null);
  // 改期重送：面板頂端提示與日期區塊初始模式
  const [applyNotice, setApplyNotice] = useState<string | undefined>(undefined);
  const [applyInitialMode, setApplyInitialMode] = useState<DateMode>('none');
  const [selectedDepartment, setSelectedDepartment] = useState<string>(currentUser.department);
  const [selectedMonth, setSelectedMonth] = useState({
    year: new Date().getFullYear(),
    month: new Date().getMonth() + 1,
  });
  // Apply form state
  const [applyForm, setApplyForm] = useState({
    leave_type: 'ANNUAL',
    start_date: '',
    end_date: '',
    days: 1,
    reason: '',
  });

  // Rules form state（排休規則）
  // 規則面板的草稿：取消時不汙染 rulesForm（班表規則小字用的）
  const [rulesDraft, setRulesDraft] = useState({
    max_days_per_month: 8,
    submission_deadline: 25,
    min_on_duty_staff: 3,
  });
  const [rulesForm, setRulesForm] = useState({
    max_days_per_month: 8,
    submission_deadline: 25,
    min_on_duty_staff: 3,
  });

  // Permission checks
  const ruleTargetDept = getRuleTargetDept(currentUser, selectedDepartment);
  const canManageRules =
    (currentUser.role === 'BOSS' ||
      currentUser.role === 'MANAGER' ||
      currentUser.role === 'SUPERVISOR' ||
      hasPermission(currentUser, 'MANAGE_LEAVE_RULES')) &&
    // 正在看別的部門時，非 BOSS／MANAGER 不能改規則（鈕不顯示）
    (canPickRuleDept(currentUser) || selectedDepartment === currentUser.department);

  // Get user name
  const getUserName = (userId: string) => {
    const user = users.find((u) => u.id === userId);
    if (user) return user.name || '未知用戶';
    // Fallback: if it's the current user's own ID, show their name
    if (userId === currentUser.id) return currentUser.name;
    return '未知用戶';
  };

  // Get department name
  const getDeptName = (deptId: string) => {
    const dept = departments.find((d) => d.id === deptId);
    return dept?.name || '未知部門';
  };

  // ---- 請假動作 ----
  const handleApproveLeave = async (leave: LeaveRequest): Promise<boolean> => {
    const overrideConflict = leave.status === 'CONFLICT';
    try {
      await api.leaves.approve(leave.id, {
        approval_notes: overrideConflict ? '主管覆蓋衝突批准' : '',
        conflict_override: overrideConflict,
      });
      toast.success('假期已批准');
      markHandled(`leave:${leave.id}`);
      onRefresh();
      return true;
    } catch (error: any) {
      console.error('批准失敗:', error);
      // 409：這張其實已被處理（多半是第一次批准成功了），靜默重新載入
      if (error?.status === 409) {
        onRefresh();
        return false;
      }
      toast.error(error?.message || '批准失敗');
      return false;
    }
  };

  // ---- 批准後人力（審核卡片的 staffing-hint）----
  // 只有 BOSS／MANAGER／SUPERVISOR 拿得到 /api/users；拿不到名單的審核者一律「無法計算人力」
  const canListUsers = ['BOSS', 'MANAGER', 'SUPERVISOR'].includes(currentUser.role);
  // 各部門最少在職人數：對待審單出現的部門各抓一次；失敗或未載入視為未知
  const [rulesByDept, setRulesByDept] = useState<Record<string, number | null>>({});
  // 規則載入有上限：同時最多 2 個請求、每次進頁最多 RULE_LOAD_LIMIT 個部門（超過的維持未知）；
  // 已嘗試過（含失敗）的部門不重抓；任何一次失敗（含 429）就停止後續佇列、不重試
  const rulesRequestedRef = useRef<Set<string>>(new Set());
  const rulesBudgetRef = useRef(RULE_LOAD_LIMIT);
  const rulesStoppedRef = useRef(false);
  const rulesChainRef = useRef<Promise<void>>(Promise.resolve());
  const fetchRuleMin = async (dept: string): Promise<number | null> => {
    const r = await api.schedules.getRules(dept);
    return typeof r?.min_on_duty_staff === 'number' ? r.min_on_duty_staff : null;
  };
  const pendingItems = useMemo<StaffingItem[]>(() => {
    const out: StaffingItem[] = [];
    for (const l of leaves) {
      if (!isPendingLeave(l.status) || !canReviewItem(l.user_id)) continue;
      out.push({
        key: `leave:${l.id}`,
        kind: 'leave',
        ownerId: l.user_id,
        deptId: l.department_id,
        leave: l,
      });
    }
    for (const s of schedules) {
      if (s.status !== 'PENDING' || !canReviewItem(s.user_id)) continue;
      out.push({
        key: `schedule:${s.id}`,
        kind: 'schedule',
        ownerId: s.user_id,
        deptId: s.department_id,
        schedule: s,
      });
    }
    return out;
  }, [leaves, schedules, canReviewItem]);
  const staffingUsers = useMemo(() => (canListUsers ? users : []), [canListUsers, users]);
  useEffect(() => {
    if (!canApprove || !canListUsers || rulesStoppedRef.current) return;
    const todo = pickRuleDeptsToLoad(
      pendingItems,
      rulesRequestedRef.current,
      staffingUsers,
      rulesBudgetRef.current
    );
    if (todo.length === 0) return;
    todo.forEach((d) => rulesRequestedRef.current.add(d));
    rulesBudgetRef.current -= todo.length;
    rulesChainRef.current = rulesChainRef.current.then(() => {
      if (rulesStoppedRef.current) return;
      return loadRulesLimited(todo, fetchRuleMin, (d, v) => {
        if (v === null) rulesStoppedRef.current = true;
        setRulesByDept((prev) => ({ ...prev, [d]: v }));
      });
    });
  }, [pendingItems, staffingUsers, canApprove, canListUsers]);
  const staffingByKey = useMemo(() => {
    const out: Record<string, StaffingResult> = {};
    const ctx = { users: staffingUsers, minByDept: rulesByDept, leaves, schedules };
    for (const it of pendingItems) out[it.key] = evaluateStaffingItem(it, ctx);
    return out;
  }, [pendingItems, staffingUsers, rulesByDept, leaves, schedules]);

  // ---- D 批次批准 ----
  const [batchBusy, setBatchBusy] = useState(false);
  const batchBusyRef = useRef(false);
  /** 批次進行中收到排休推播：延到批次結束後再重抓一次 */
  const pendingSignalRef = useRef(false);
  const batchPickKeys = useMemo(
    () =>
      new Set(
        pickBatchApprovable(
          pendingItems,
          { users: staffingUsers, minByDept: rulesByDept, leaves, schedules },
          { currentUserId: currentUser.id, canReviewItem }
        ).map((it) => it.key)
      ),
    [pendingItems, staffingUsers, rulesByDept, leaves, schedules, currentUser.id, canReviewItem]
  );

  const batchLine = (it: StaffingItem): string => {
    const name = getUserName(it.ownerId);
    if (it.kind === 'leave' && it.leave) {
      const type = LEAVE_TYPES.find((t) => t.value === normalizeLeaveType(it.leave!.leave_type));
      return `${name} ${formatMdRange(it.leave.start_date, it.leave.end_date)} ${type?.label || it.leave.leave_type || '請假'}`;
    }
    const s = it.schedule!;
    return `${name} ${formatScheduleMonth(s.year, s.month)} ${parseSelectedDays(s.selected_days).join('、')} 日 排休`;
  };

  /** 批准「人力足夠」的待審單。allowedKeys＝畫面上目前可見的候選單；實際名單以最新資料重算，只會少不會多 */
  const handleBatchApprove = async (allowedKeys: string[]) => {
    if (batchBusyRef.current) return;
    batchBusyRef.current = true;
    setBatchBusy(true);
    let approved = 0;
    let skipped = 0;
    let failedAt: { line: string; reason: string } | null = null;
    let untouched = 0;
    try {
      // ① 重抓排休、請假與涉及部門的規則，用最新資料重算（規則同樣受上限；抓不到的部門視為未知、不納入）
      const recompute = async (keys: string[]): Promise<StaffingItem[] | null> => {
        let freshLeaves: LeaveRequest[];
        let freshSchedules: ScheduleRequest[];
        try {
          const [l, s] = await Promise.all([api.leaves.getAll(), api.schedules.getAll()]);
          freshLeaves = Array.isArray(l) ? l : [];
          freshSchedules = Array.isArray(s) ? s : [];
        } catch (error: any) {
          toast.error(error?.message || '重新載入資料失敗，未批准任何單');
          return null;
        }
        const allowed = new Set(keys);
        const items: StaffingItem[] = [];
        for (const l of freshLeaves) {
          if (!isPendingLeave(l.status) || !canReviewItem(l.user_id)) continue;
          items.push({
            key: `leave:${l.id}`,
            kind: 'leave',
            ownerId: l.user_id,
            deptId: l.department_id,
            leave: l,
          });
        }
        for (const s of freshSchedules) {
          if (s.status !== 'PENDING' || !canReviewItem(s.user_id)) continue;
          items.push({
            key: `schedule:${s.id}`,
            kind: 'schedule',
            ownerId: s.user_id,
            deptId: s.department_id,
            schedule: s,
          });
        }
        const candidates = items.filter((it) => allowed.has(it.key));
        const freshMin: Record<string, number | null> = {};
        const depts = pickRuleDeptsToLoad(candidates, new Set(), staffingUsers, RULE_LOAD_LIMIT);
        const job = rulesChainRef.current.then(() =>
          loadRulesLimited(depts, fetchRuleMin, (d, v) => {
            if (v === null) rulesStoppedRef.current = true;
            freshMin[d] = v;
          })
        );
        rulesChainRef.current = job.catch(() => {});
        await job;
        setRulesByDept((prev) => ({ ...prev, ...freshMin }));
        // 只用這次剛抓到的規則；沒抓到的部門不在 freshMin 裡 → 未知 → 不收
        return pickBatchApprovable(
          candidates,
          {
            users: staffingUsers,
            minByDept: freshMin,
            leaves: freshLeaves,
            schedules: freshSchedules,
          },
          { currentUserId: currentUser.id, canReviewItem }
        );
      };
      const first = await recompute(allowedKeys);
      if (!first) return;
      if (first.length === 0) {
        toast.info('目前沒有人力足夠、可批次批准的單');
        return;
      }
      const shown = first;

      // ② 確認視窗：逐行列出（最多 10 筆）
      const lines = shown.slice(0, 10).map(batchLine);
      const more = shown.length > 10 ? '\n…等 ' + (shown.length - 10) + ' 張' : '';
      const ok = await showConfirm(
        `以下 ${shown.length} 張單批准後人力都足夠，確定一次批准？\n\n${lines.join('\n')}${more}`,
        { title: '批次批准', confirmText: `批准 ${shown.length} 張` }
      );
      if (!ok) return;

      // 確認後再重抓、重算一次：只送「確認時名單 ∩ 重算後仍合格」的單；被剔除的算進略過
      const second = await recompute(shown.map((it) => it.key));
      if (!second) return;
      const shownKeys = new Set(shown.map((it) => it.key));
      const picked = second.filter((it) => shownKeys.has(it.key));
      skipped += shown.length - picked.length;

      // ③ 依序批准；不逐張 toast、不逐張重抓
      for (let i = 0; i < picked.length; i++) {
        const it = picked[i];
        try {
          if (it.kind === 'leave') {
            await api.leaves.approve(it.leave!.id, {
              approval_notes: '',
              conflict_override: false,
            });
          } else {
            await api.schedules.approve(it.schedule!.id, {});
          }
          approved++;
          markHandled(it.key);
        } catch (error: any) {
          // 已被處理（409／404／已非待審的 400）算略過；其他錯誤立即停止
          if (classifyBatchApproveError(it.kind, error?.status, error?.message) === 'skip') {
            skipped++;
            continue;
          }
          failedAt = { line: batchLine(it), reason: error?.message || '未知錯誤' };
          untouched = picked.length - i - 1;
          break; // 網路、403、500：立即停止，不回滾、不重試
        }
      }
    } finally {
      // ④ 結束後重抓一次＋一個總結 toast
      batchBusyRef.current = false;
      setBatchBusy(false);
      const reloaded = approved + skipped > 0 || !!failedAt;
      if (reloaded) {
        onRefresh();
        loadSchedules();
        const failed = failedAt ? 1 + untouched : 0;
        let msg = `已批准 ${approved} 張，略過 ${skipped} 張（已被處理或人力已變），未成功 ${failed} 張`;
        if (failedAt) {
          msg += `。停在「${(failedAt as { line: string }).line}」（${(failedAt as { reason: string }).reason}），其後 ${untouched} 張未處理`;
        }
        if (failed > 0) toast.error(msg);
        else toast.success(msg);
      }
      // 批次進行中收到的推播訊號：上面已重抓過就不再抓，否則補抓一次
      if (pendingSignalRef.current) {
        pendingSignalRef.current = false;
        if (!reloaded) loadSchedules();
      }
    }
  };

  // ---- 補登（等我確認的申請；不進批次批准）----
  const punchItems = useMemo(
    () => (showPunch ? mergePunchFixes(punchFixes, donePunches, handledPunches) : []),
    [showPunch, punchFixes, donePunches, handledPunches]
  );
  const rememberPunchHandled = (fix: PunchFixReviewItem, res: Partial<PunchFixReviewItem>) => {
    setHandledPunches((prev) => new Map(prev).set(fix.id, { ...fix, ...res }));
    markHandled(`punch:${fix.id}`);
  };
  const setPunchNote = (id: string, text: string | null) =>
    setPunchNotes((prev) => {
      if (text === null) {
        if (!(id in prev)) return prev;
        const { [id]: _drop, ...rest } = prev;
        return rest;
      }
      return { ...prev, [id]: text };
    });

  /** 已處理分頁第一次打開才抓（失敗下次再試）；之後只在待確認清單變動時悄悄更新 */
  const loadDonePunches = async () => {
    if (!showPunch || doneLoadingRef.current) return;
    doneLoadingRef.current = true;
    const requestedBy = currentUser.id;
    try {
      const list = await api.attendance.fixes.review('done');
      if (isStaleResponse(requestedBy, currentUserIdRef.current)) return;
      setDonePunches(Array.isArray(list) ? list : []);
      doneLoadedRef.current = true;
    } catch (error) {
      console.error('載入已處理補登失敗:', error);
    } finally {
      doneLoadingRef.current = false;
    }
  };
  const openPunchDone = () => {
    if (!doneLoadedRef.current) void loadDonePunches();
  };
  const punchIdsKey = punchFixes.map((f) => `${f.id}:${f.version}`).join(',');
  useEffect(() => {
    if (doneLoadedRef.current) void loadDonePunches();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [punchIdsKey]);

  /**
   * 確認或退回沒拿到回應（斷線、逾時）：伺服器可能已經處理了。重抓待確認清單，
   * 這筆已不在清單裡就是已處理完成（回 true），不要讓主管以為失敗；否則回 false，由呼叫端顯示「網路不穩」。
   */
  const punchAlreadyHandled = async (fix: PunchFixReviewItem): Promise<boolean> => {
    const list = await onPunchFixesChanged();
    if (!Array.isArray(list) || list.some((f) => f.id === fix.id && f.status === 'PENDING')) {
      return false;
    }
    setPunchNote(fix.id, null);
    toast.success('這筆已處理完成');
    return true;
  };

  const handleApprovePunch = async (fix: PunchFixReviewItem): Promise<boolean> => {
    setPunchNote(fix.id, null);
    try {
      const res = await withSlowGuard(api.attendance.fixes.approve(fix.id, fix.version));
      toast.success('已確認補登');
      rememberPunchHandled(fix, res);
      onPunchFixesChanged();
      return true;
    } catch (error: any) {
      if (isUncertainFailure(error)) {
        if (!(await punchAlreadyHandled(fix))) toast.error(NETWORK_RETRY_LATER_MESSAGE);
        return false;
      }
      const msg = userErrorMessage(error, '確認失敗');
      if (error?.status === 400 || error?.code === 'CLOCK_IN_CHANGED') {
        // 時間檢查沒過（含部分重疊）、上班時間被改：留在卡片內，主管可以退回
        setPunchNote(fix.id, msg);
      } else {
        // 409 已變更、404／403：顯示伺服器文字並重抓
        toast.error(msg);
        onPunchFixesChanged();
      }
      return false;
    }
  };

  const openPunchReject = (fix: PunchFixReviewItem) => {
    setPunchRejectError(null);
    setPunchRejectTarget(fix);
  };
  const closePunchReject = () => {
    setPunchRejectTarget(null);
    setPunchRejectError(null);
  };
  const handleConfirmPunchReject = async (reason: string) => {
    if (!punchRejectTarget || punchRejectBusy || !reason) return;
    // 用主管打開面板那一刻看到的版本：員工剛改過就讓伺服器回 409，主管看到文字後重抓再決定
    const fix = punchRejectTarget;
    setPunchRejectBusy(true);
    setPunchRejectError(null);
    try {
      const res = await withSlowGuard(api.attendance.fixes.reject(fix.id, fix.version, reason));
      toast.success('已退回補登');
      rememberPunchHandled(fix, res);
      setPunchNote(fix.id, null);
      closePunchReject();
      onPunchFixesChanged();
    } catch (error: any) {
      if (isUncertainFailure(error)) {
        if (await punchAlreadyHandled(fix)) closePunchReject();
        else setPunchRejectError(NETWORK_RETRY_LATER_MESSAGE);
        return;
      }
      const msg = userErrorMessage(error, '退回失敗');
      if (error?.status === 400) {
        setPunchRejectError(msg);
      } else {
        toast.error(msg);
        closePunchReject();
        onPunchFixesChanged();
      }
    } finally {
      setPunchRejectBusy(false);
    }
  };

  // 駁回小視窗（請假與排休共用）
  const openRejectModal = (kind: 'leave' | 'schedule', id: string) => {
    setRejectNotes('');
    setRejectTarget({ kind, id });
  };
  function closeRejectModal() {
    setRejectTarget(null);
    setRejectNotes('');
  }

  const handleReject = async (leaveId: string, notes: string): Promise<boolean> => {
    try {
      await api.leaves.reject(leaveId, { approval_notes: notes });
      toast.success('假期已駁回');
      markHandled(`leave:${leaveId}`);
      onRefresh();
      return true;
    } catch (error: any) {
      console.error('駁回失敗:', error);
      toast.error(error?.message || '駁回失敗');
      return false;
    }
  };

  const handleConfirmReject = async () => {
    const notes = rejectNotes.trim();
    if (!rejectTarget || !notes || submitting) return;
    setSubmitting(true);
    try {
      const ok =
        rejectTarget.kind === 'leave'
          ? await handleReject(rejectTarget.id, notes)
          : await handleRejectSchedule(rejectTarget.id, notes);
      if (ok) closeRejectModal();
    } finally {
      setSubmitting(false);
    }
  };

  /** 撤回自己待審的請假（owner） */
  const handleWithdrawLeave = async (leave: LeaveRequest) => {
    if (
      !(await showConfirm(
        `確定要撤回 ${formatMdRange(leave.start_date, leave.end_date)} 的請假申請嗎？`
      ))
    )
      return;
    try {
      await api.leaves.delete(leave.id);
      toast.success('請假申請已撤回');
      onRefresh();
    } catch (error: any) {
      console.error('撤回失敗:', error);
      toast.error(error?.message || '撤回失敗');
    }
  };

  /** 取消已批准的請假（本人在我的紀錄、審核者在收件匣選單；後者要讓卡片留在原位） */
  const handleCancelLeave = async (leave: LeaveRequest, fromInbox: boolean) => {
    if (
      !(await showConfirm(`確定要取消 ${formatMdRange(leave.start_date, leave.end_date)} 的假嗎？`))
    )
      return;
    try {
      await api.leaves.delete(leave.id);
      toast.success('假期已取消');
      if (fromInbox) markHandled(`leave:${leave.id}`);
      onRefresh();
    } catch (error: any) {
      console.error('取消失敗:', error);
      toast.error(error?.message || '取消失敗');
    }
  };

  const openApply = () => {
    setApplyForm({ leave_type: 'ANNUAL', start_date: '', end_date: '', days: 1, reason: '' });
    setApplyError(null);
    setApplyNotice(undefined);
    setApplyInitialMode('none');
    setShowApplyModal(true);
  };
  /** 被駁回的請假「改期重送」：帶入假別／原因（日期未過則一併帶入），新增一張單，舊單保留 REJECTED */
  const openResubmitLeave = (leave: LeaveRequest) => {
    const form = buildResubmitForm(leave, toDateString(new Date()));
    setApplyForm(form);
    setApplyError(null);
    setApplyNotice(`上次被駁回：${leave.approval_notes || '（未填原因）'}`);
    setApplyInitialMode(form.start_date ? 'custom' : 'none');
    setShowApplyModal(true);
  };
  const closeApply = () => {
    setShowApplyModal(false);
    setApplyError(null);
    setApplyNotice(undefined);
    setApplyInitialMode('none');
  };

  const handleApplyLeave = async () => {
    if (!applyForm.start_date || !applyForm.end_date) {
      setApplyError('請選擇請假日期');
      return;
    }
    if (submitting) return;

    setSubmitting(true);
    setApplyError(null);
    try {
      await api.leaves.create(applyForm);
      toast.success('假期申請已提交');
      closeApply();
      onRefresh();
    } catch (error: any) {
      console.error('申請失敗:', error);
      const msg = error?.message || '申請失敗';
      setApplyError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const leaveDaysFor = (userId: string, year: number, month: number) =>
    getLeaveDaysInMonth(leaves, userId, year, month);

  /** 選日面板的天數上限：用「這張單主人所屬部門」的規則，不是班表分頁正在看的部門 */
  const loadPickerMax = (deptId: string) => {
    api.schedules
      .getRules(deptId)
      .then((r) =>
        setPicker((p) =>
          p && p.ownerDept === deptId ? { ...p, maxDays: r?.max_days_per_month ?? 8 } : p
        )
      )
      .catch(() => setPicker((p) => (p && p.ownerDept === deptId ? { ...p, maxDays: 8 } : p)));
  };

  /** 新送：預設下個月，面板內可切月份 */
  const openSubmitPicker = () => {
    const nm = getNextMonth();
    setPicker({
      mode: 'submit',
      year: nm.year,
      month: nm.month,
      selectedDays: [],
      ownerId: currentUser.id,
      ownerDept: currentUser.department,
      maxDays: null,
    });
    loadPickerMax(currentUser.department);
  };

  /** 修改（待審）與修改後重送（已駁回）：帶入原日子，剔除本人已請假的日子 */
  const openReplacePicker = (mode: 'edit' | 'resubmit', schedule: ScheduleRequest) => {
    const { kept, removed } = stripLeaveDays(
      parseSelectedDays(schedule.selected_days),
      leaveDaysFor(currentUser.id, schedule.year, schedule.month)
    );
    setPicker({
      mode,
      year: schedule.year,
      month: schedule.month,
      selectedDays: kept,
      ownerId: currentUser.id,
      ownerDept: currentUser.department,
      maxDays: null,
      scheduleId: schedule.id,
      removedNotice: formatRemovedNotice(schedule.month, removed),
    });
    loadPickerMax(currentUser.department);
  };

  /** 主管調整別人的單（「自己」指被調整的那個人；上限用被調整者的部門） */
  const handleEditSchedule = (schedule: ScheduleRequest) => {
    const ownerDept =
      users.find((u) => u.id === schedule.user_id)?.department || schedule.department_id;
    setPicker({
      mode: 'adjust',
      year: schedule.year,
      month: schedule.month,
      selectedDays: parseSelectedDays(schedule.selected_days),
      ownerId: schedule.user_id,
      ownerName: getUserName(schedule.user_id),
      ownerDept,
      maxDays: null,
      scheduleId: schedule.id,
    });
    loadPickerMax(ownerDept);
  };

  const togglePickerDay = (day: number) =>
    setPicker((p) =>
      p
        ? {
            ...p,
            selectedDays: p.selectedDays.includes(day)
              ? p.selectedDays.filter((d) => d !== day)
              : [...p.selectedDays, day],
          }
        : p
    );

  const changePickerMonth = (direction: 'prev' | 'next') =>
    setPicker((p) => {
      if (!p) return p;
      const { canPrev, canNext } = getMonthNavBounds(p.year, p.month);
      if ((direction === 'prev' && !canPrev) || (direction === 'next' && !canNext)) return p;
      const d = new Date(p.year, p.month - 1 + (direction === 'prev' ? -1 : 1), 1);
      // 切換月份時清空已選日期（同現況）
      return {
        ...p,
        year: d.getFullYear(),
        month: d.getMonth() + 1,
        selectedDays: [],
        error: null,
      };
    });

  /** 關閉選日面板：送出中不可關；「原申請已撤回」時要先確認 */
  const closePicker = async () => {
    if (submitting) return;
    if (picker?.oldWithdrawn) {
      const ok = await showConfirm(
        '原申請已撤回、新的還沒送出，確定要離開嗎？離開後這個月的排休需要重新提交。'
      );
      if (!ok) return;
      setPicker(null);
      loadSchedules();
      onRefresh();
      return;
    }
    setPicker(null);
  };

  /** 「這張單剛被主管處理了」：後端對已被處理的單回 409／404，本人不是審核者時 DELETE 回 403（或 400） */
  const isHandledByOther = (e: any) => [400, 403, 404, 409].includes(e?.status);

  const handlePickerSubmit = async () => {
    if (!picker || submitting) return;
    let p = picker;
    const fail = (msg: string, extra: Partial<PickerState> = {}) =>
      setPicker((cur) => (cur ? { ...cur, ...p, ...extra, error: msg } : cur));
    if (p.selectedDays.length === 0) return fail('請至少選擇一天休息日');
    if (p.mode !== 'adjust' && p.maxDays != null && p.selectedDays.length > p.maxDays)
      return fail(`最多只能選擇 ${p.maxDays} 天`);
    // 先做前端驗證，再動任何舊單（修改要先撤回舊單）
    if (p.mode !== 'adjust') {
      // 後端不收過去月份的新單；先撤回舊單再被擋，舊單就整筆消失了
      if (isPastMonthSchedule({ year: p.year, month: p.month }))
        return fail('不可送出已過去月份的排休');
      const taken = leaveDaysFor(p.ownerId, p.year, p.month);
      const bad = p.selectedDays.filter((d) => taken.includes(d));
      if (bad.length)
        return fail(`${bad.map((d) => `${p.month}/${d}`).join('、')} 已請假，請取消這些日子`);
    }

    setSubmitting(true);
    setPicker({ ...p, error: null });
    try {
      if (p.mode === 'adjust') {
        try {
          await api.schedules.update(p.scheduleId as string, { selectedDays: p.selectedDays });
        } catch (error: any) {
          console.error('調整失敗:', error);
          fail(error?.message || '調整失敗');
          toast.error(error?.message || '調整失敗');
          return;
        }
        toast.success('排休已調整並重新檢查衝突');
        setPicker(null);
        loadSchedules();
        return;
      }

      if (p.mode === 'edit' && !p.oldWithdrawn) {
        try {
          await api.schedules.delete(p.scheduleId as string);
        } catch (error: any) {
          console.error('撤回舊單失敗:', error);
          if (isHandledByOther(error)) {
            fail('這張單剛被主管處理了', { locked: true });
            loadSchedules();
            onRefresh();
          } else {
            fail(error?.message || '撤回失敗');
            toast.error(error?.message || '撤回失敗');
          }
          return;
        }
        p = { ...p, oldWithdrawn: true };
      }

      try {
        await api.schedules.submit({
          year: p.year,
          month: p.month,
          selectedDays: p.selectedDays,
        });
      } catch (error: any) {
        console.error('提交失敗:', error);
        if (p.oldWithdrawn) {
          // 舊單已撤回：面板不關、日子保留，再按一次只送新單；同時用 toast 說清楚（面板之後才被關也看得到）
          fail('原申請已撤回，請再按一次送出', { oldWithdrawn: true });
          toast.error('原申請已撤回，但新的排休沒有送出，請重新提交');
          loadSchedules();
        } else {
          fail(error?.message || '提交失敗');
          toast.error(error?.message || '提交失敗');
        }
        return;
      }
      toast.success(p.mode === 'edit' ? '排休已修改，等待主管審核' : '排休已提交，等待主管審核');
      setPicker(null);
      onRefresh();
      loadSchedules();
    } finally {
      setSubmitting(false);
    }
  };

  // Load schedules（靜默重抓：不切換成載入畫面，避免卡片閃動）
  const loadSchedules = async () => {
    try {
      const requestedBy = currentUser.id;
      const data = await api.schedules.getAll();
      // 回應回來時使用者已登出或換人：丟棄，不寫進頁內也不寫進 App
      if (isStaleResponse(requestedBy, currentUserIdRef.current)) return;
      setSchedules(data);
      setSchedulesLoaded(true);
      setSchedulesLoadFailed(false);
      onSchedulesChanged(data, requestedBy);
    } catch (error: any) {
      // 失敗：保留舊資料，顯示可重試的提示，不當成空清單
      console.error('載入排休失敗:', error);
      setSchedulesLoadFailed(true);
    }
  };

  // 摘要卡的「建議每月 N 號前提交」用本人部門的規則，不跟著班表分頁的部門選單走
  const [ownDeadline, setOwnDeadline] = useState(25);
  useEffect(() => {
    if (!currentUser.department) return;
    let alive = true;
    api.schedules
      .getRules(currentUser.department)
      .then((r: any) => {
        if (alive && r?.submission_deadline) setOwnDeadline(r.submission_deadline);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [currentUser.id, currentUser.department]);

  // Load schedule rules
  const loadScheduleRules = async (deptId?: string) => {
    const targetDept = deptId || selectedDepartment || currentUser.department;

    try {
      const rules = await api.schedules.getRules(targetDept);
      if (rules) {
        const next = {
          max_days_per_month: rules.max_days_per_month ?? 8,
          submission_deadline: rules.submission_deadline ?? 25,
          min_on_duty_staff: rules.min_on_duty_staff ?? 3,
        };
        setRulesForm(next);
        return next;
      }
    } catch (error: any) {
      console.error('載入規則失敗:', error);
    }
    return null;
  };

  // Save schedule rules
  const handleSaveScheduleRules = async () => {
    try {
      // 只有 BOSS／MANAGER 可選部門；其他人一律存自己部門（後端權限同此）
      await api.schedules.updateRules(ruleTargetDept, rulesDraft);
      setRulesForm(rulesDraft);
      rulesRequestedRef.current.delete(ruleTargetDept);
      setRulesByDept((prev) => ({ ...prev, [ruleTargetDept]: rulesDraft.min_on_duty_staff }));
      if (ruleTargetDept === currentUser.department) setOwnDeadline(rulesDraft.submission_deadline);
      toast.success('規則設定已保存');
      setShowRulesModal(false);
    } catch (error: any) {
      console.error('保存規則失敗:', error);
      toast.error(error?.message || '保存規則失敗');
    }
  };

  // ---- 排休動作 ----
  const handleApproveSchedule = async (scheduleId: string): Promise<boolean> => {
    try {
      await api.schedules.approve(scheduleId, {});
      toast.success('排休已批准');
      markHandled(`schedule:${scheduleId}`);
      loadSchedules();
      return true;
    } catch (error: any) {
      console.error('批准失敗:', error);
      toast.error(error?.message || '批准失敗');
      return false;
    }
  };

  const handleRejectSchedule = async (scheduleId: string, notes: string): Promise<boolean> => {
    try {
      await api.schedules.reject(scheduleId, { review_notes: notes });
      toast.success('排休已駁回');
      markHandled(`schedule:${scheduleId}`);
      loadSchedules();
      return true;
    } catch (error: any) {
      console.error('駁回失敗:', error);
      toast.error(error?.message || '駁回失敗');
      return false;
    }
  };

  // 員工撤回自己尚在待審的排休（後端直接刪除該筆）
  const handleWithdrawSchedule = async (schedule: ScheduleRequest) => {
    if (!(await showConfirm(`確定要撤回 ${schedule.month} 月的排休申請嗎？`))) return;

    try {
      await api.schedules.delete(schedule.id);
      toast.success('排休已撤回');
      loadSchedules();
    } catch (error: any) {
      console.error('撤回失敗:', error);
      toast.error(error?.message || '撤回失敗');
    }
  };

  // 審核者取消（已批准）排休：沿用 DELETE，後端把狀態改成 CANCELLED
  const handleDeleteSchedule = async (schedule: ScheduleRequest) => {
    const name = getUserName(schedule.user_id);
    const label = formatScheduleMonth(schedule.year, schedule.month);
    const msg =
      schedule.status === 'APPROVED'
        ? `確定要取消 ${name} 的 ${label}排休嗎？\n\n取消後該排休將被標記為已取消。`
        : `確定要刪除 ${name} 的 ${label}排休申請嗎？`;
    if (!(await showConfirm(msg))) return;

    try {
      await api.schedules.delete(schedule.id);
      toast.success('排休已取消');
      markHandled(`schedule:${schedule.id}`);
      loadSchedules();
    } catch (error: any) {
      console.error('取消失敗:', error);
      toast.error(error?.message || '取消失敗');
    }
  };

  // 進頁就載入排休（待審數、我的紀錄、班表都要用）
  useEffect(() => {
    loadSchedules();
  }, []);

  // App 每次更新待審（回前景、60 秒）：只在 App 的待審 id 與頁內不同時才重抓，
  // 不是每分鐘無條件重抓整張表；重抓完回寫 App 後兩邊相同，不會形成迴圈
  const lastTickRef = useRef(refreshTick);
  useEffect(() => {
    if (lastTickRef.current === refreshTick) return;
    lastTickRef.current = refreshTick;
    if (!samePendingIds(appPendingScheduleIds, schedules)) loadSchedules();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  // 排休推播：別人的批准不改待審 id 集合、卻會改人力數字，所以無條件重抓（略過首次）
  const lastSignalRef = useRef(scheduleSignal);
  useEffect(() => {
    if (lastSignalRef.current === scheduleSignal) return;
    lastSignalRef.current = scheduleSignal;
    if (batchBusyRef.current) {
      pendingSignalRef.current = true; // 批次進行中：等批次結束再重抓
      return;
    }
    loadSchedules();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduleSignal]);

  // 規則：進頁與所選部門改變時載入（選日上限、班表規則小字都用它）
  useEffect(() => {
    loadScheduleRules(canApprove ? selectedDepartment : currentUser.department);
  }, [selectedDepartment]);

  // 班表月曆看得到的排休（審核者看所選部門；其他人看自己與自己部門的）
  const calendarSchedules = schedules.filter((s) =>
    canApprove
      ? s.department_id === selectedDepartment
      : s.user_id === currentUser.id || s.department_id === currentUser.department
  );

  // 各部門待審排休數（部門下拉選項顯示用）
  const pendingByDept = (deptId: string) => countPendingSchedules(schedules, currentUser, deptId);

  // Memoized department users
  const deptUsers = useMemo(() => {
    return users.filter((u) => u.department === selectedDepartment && isActiveUser(u));
  }, [users, selectedDepartment]);

  // 人力算法只有 leaveModel 一份（isOffOnDate），這裡只負責組日期字串
  const isOffOn = (user: User, year: number, month: number, day: number) =>
    isOffOnDate(
      user.id,
      `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
      leaves,
      calendarSchedules
    );

  const getUsersOnDuty = (year: number, month: number, day: number) =>
    deptUsers.filter((user) => !isOffOn(user, year, month, day));

  const getUsersOffDuty = (year: number, month: number, day: number) =>
    deptUsers.filter((user) => isOffOn(user, year, month, day));

  // Memoized daily stats for calendar rendering
  const dailyStats = useMemo(() => {
    const daysInMonth = new Date(selectedMonth.year, selectedMonth.month, 0).getDate();
    const stats: Record<number, { onDuty: User[]; offDuty: User[] }> = {};

    for (let day = 1; day <= daysInMonth; day++) {
      stats[day] = {
        onDuty: getUsersOnDuty(selectedMonth.year, selectedMonth.month, day),
        offDuty: getUsersOffDuty(selectedMonth.year, selectedMonth.month, day),
      };
    }
    return stats;
  }, [
    schedules,
    deptUsers,
    selectedMonth,
    leaves,
    selectedDepartment,
    canApprove,
    currentUser.id,
    currentUser.department,
  ]);

  // 排休清單第一次載入前（失敗時改顯示重試提示，不一直轉）：我的假與收件匣顯示骨架
  const showSkeleton = !schedulesLoaded && !schedulesLoadFailed && activeTab !== 'team';

  const tabs: { key: TabKey; label: string; testId: string }[] = [
    { key: 'mine', label: '我的假', testId: 'tab-mine' },
    ...(canApprove
      ? [
          {
            key: 'review' as const,
            label: `待我審核${pendingTotal > 0 ? ` (${pendingTotal})` : ''}`,
            testId: 'tab-review',
          },
        ]
      : []),
    { key: 'team', label: '部門班表', testId: 'tab-team' },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      {/* Header */}
      <div className="bg-white border-b border-slate-200 px-4 sm:px-6 pt-4">
        <h1 className="text-2xl font-bold text-slate-800">假表管理</h1>
        <p className="text-sm text-slate-500 mt-1">管理排休與請假</p>

        <div role="tablist" aria-label="假表管理分頁" className="flex gap-1 mt-4">
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              id={`leave-tab-${t.key}`}
              aria-selected={activeTab === t.key}
              aria-controls="leave-tabpanel"
              data-testid={t.testId}
              onClick={() => pickTab(t.key)}
              className={`flex-1 sm:flex-none min-h-[44px] px-2 sm:px-6 py-2 text-sm sm:text-base font-bold border-b-2 transition whitespace-nowrap ${
                activeTab === t.key
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-slate-600 hover:text-slate-800'
              }`}
            >
              {t.label}
              {t.key === 'mine' && newResultKeys.length > 0 && (
                <span
                  data-testid="tab-mine-dot"
                  aria-label="有新結果"
                  className="ml-1 inline-block w-2 h-2 rounded-full bg-red-500 align-middle"
                />
              )}
            </button>
          ))}
        </div>
      </div>

      {schedulesLoadFailed && (
        <div
          role="alert"
          data-testid="schedules-load-error"
          className="mx-3 sm:mx-6 mt-3 p-3 rounded-lg bg-orange-50 border border-orange-200 text-sm text-orange-800 flex items-center justify-between gap-3"
        >
          <span>排休資料沒更新成功，顯示的可能不是最新的。</span>
          <button
            type="button"
            data-testid="schedules-load-retry"
            onClick={() => loadSchedules()}
            className="min-h-[44px] px-4 rounded-lg font-bold bg-orange-600 text-white whitespace-nowrap"
          >
            重試
          </button>
        </div>
      )}

      <div
        role="tabpanel"
        id="leave-tabpanel"
        aria-labelledby={`leave-tab-${activeTab}`}
        className="flex-1 p-3 sm:p-6"
      >
        {showSkeleton && <ListSkeleton />}

        {activeTab === 'mine' && !showSkeleton && (
          <MyLeaveTab
            currentUser={currentUser}
            leaves={leaves}
            schedules={schedules}
            canApprove={canApprove}
            canReviewItem={canReviewItem}
            scheduleMonth={getNextMonth()}
            submissionDeadline={ownDeadline}
            newResultKeys={newResultKeys}
            onOpenApply={openApply}
            onResubmitLeave={openResubmitLeave}
            onOpenSchedule={openSubmitPicker}
            onEditSchedule={(s) => openReplacePicker('edit', s)}
            onResubmitSchedule={(s) => openReplacePicker('resubmit', s)}
            onWithdrawLeave={handleWithdrawLeave}
            onCancelApprovedLeave={(l) => handleCancelLeave(l, false)}
            onWithdrawSchedule={handleWithdrawSchedule}
          />
        )}

        {activeTab === 'review' && canApprove && !showSkeleton && (
          <ReviewInboxTab
            currentUser={currentUser}
            users={users}
            departments={departments}
            leaves={leaves}
            schedules={schedules}
            reviewScope={reviewScope}
            canReviewItem={canReviewItem}
            handledKeys={handledKeys}
            onClearHandled={clearHandled}
            pendingByDept={(deptId) =>
              pendingByDept(deptId) + (showPunch ? countPendingPunchByDept(punchFixes, deptId) : 0)
            }
            getUserName={getUserName}
            getDeptName={getDeptName}
            punchFixes={punchItems}
            punchNotes={punchNotes}
            onApprovePunch={handleApprovePunch}
            onRejectPunch={openPunchReject}
            onOpenDone={openPunchDone}
            onApproveLeave={handleApproveLeave}
            onApproveSchedule={(s) => handleApproveSchedule(s.id)}
            onReject={openRejectModal}
            onEditSchedule={handleEditSchedule}
            onDeleteSchedule={handleDeleteSchedule}
            onCancelApprovedLeave={(l) => handleCancelLeave(l, true)}
            staffingByKey={staffingByKey}
            batchPickKeys={batchPickKeys}
            batchBusy={batchBusy}
            onBatchApprove={handleBatchApprove}
          />
        )}

        {activeTab === 'team' && (
          <TeamCalendarTab
            users={users}
            departments={departments}
            reviewScope={reviewScope}
            canManageRules={canManageRules}
            selectedDepartment={selectedDepartment}
            setSelectedDepartment={setSelectedDepartment}
            pendingByDept={pendingByDept}
            selectedMonth={selectedMonth}
            setSelectedMonth={setSelectedMonth}
            rulesForm={rulesForm}
            onOpenRules={async () => {
              setRulesDraft(rulesForm);
              setShowRulesModal(true);
              const loaded = await loadScheduleRules();
              if (loaded) setRulesDraft(loaded);
            }}
            getUsersOnDuty={getUsersOnDuty}
            getUsersOffDuty={getUsersOffDuty}
            dailyStats={dailyStats}
          />
        )}
      </div>

      {showApplyModal && (
        <ApplyLeaveSheet
          form={applyForm}
          setForm={setApplyForm}
          scheduleDates={getScheduleDatesInRange(
            schedules,
            currentUser.id,
            applyForm.start_date,
            applyForm.end_date
          )}
          error={applyError}
          submitting={submitting}
          onSubmit={handleApplyLeave}
          onClose={closeApply}
          notice={applyNotice}
          initialMode={applyInitialMode}
        />
      )}

      {showRulesModal && (
        <RulesSheet
          form={rulesDraft}
          setForm={setRulesDraft}
          onSave={handleSaveScheduleRules}
          onClose={() => setShowRulesModal(false)}
        />
      )}

      {picker && (
        <DayPickerSheet
          mode={picker.mode}
          ownerName={picker.ownerName}
          year={picker.year}
          month={picker.month}
          selectedDays={picker.selectedDays}
          maxDays={picker.maxDays}
          leaveDays={leaveDaysFor(picker.ownerId, picker.year, picker.month)}
          removedNotice={picker.removedNotice}
          error={picker.error}
          locked={picker.locked}
          submitting={submitting}
          onToggleDay={togglePickerDay}
          onChangeMonth={picker.mode === 'submit' ? changePickerMonth : undefined}
          onSubmit={handlePickerSubmit}
          dismissible={!submitting}
          onClose={closePicker}
        />
      )}

      {punchRejectTarget && (
        <PunchRejectSheet
          fix={punchRejectTarget}
          userName={punchRejectTarget.userName}
          submitting={punchRejectBusy}
          error={punchRejectError}
          onConfirm={(reason) => void handleConfirmPunchReject(reason)}
          onClose={closePunchReject}
        />
      )}

      {rejectTarget && (
        <RejectSheet
          kind={rejectTarget.kind}
          notes={rejectNotes}
          setNotes={setRejectNotes}
          submitting={submitting}
          onConfirm={handleConfirmReject}
          onClose={closeRejectModal}
        />
      )}
    </div>
  );
}

// 轉出名稱：App 與舊 import 都用 LeaveManagementView
export { LeavePage as LeaveManagementView };
