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
  formatMdRange,
  formatScheduleMonth,
} from './leaveModel';
import { MyLeaveTab } from './MyLeaveTab';
import { ReviewInboxTab } from './ReviewInboxTab';
import { TeamCalendarTab } from './TeamCalendarTab';
import { ApplyLeaveModal } from './modals/ApplyLeaveModal';
import { RulesModal } from './modals/RulesModal';
import { SubmitScheduleModal } from './modals/SubmitScheduleModal';
import { EditScheduleModal } from './modals/EditScheduleModal';
import { RejectModal } from './modals/RejectModal';

type TabKey = 'mine' | 'review' | 'team';

interface LeavePageProps {
  currentUser: User;
  users: User[];
  departments: DepartmentDef[];
  leaves: LeaveRequest[];
  onRefresh: () => void;
  /** 待審總數（由 App 持有，側欄徽章與 tab-review 共用同一個值） */
  pendingTotal: number;
  /** 排休清單抓完或動作後回寫給 App（App 自己過濾待審，不會觸發再抓） */
  onSchedulesChanged: (list: ScheduleRequest[]) => void;
}

export function LeavePage({
  currentUser,
  users,
  departments,
  leaves,
  onRefresh,
  pendingTotal,
  onSchedulesChanged,
}: LeavePageProps) {
  const toast = useToast();

  const reviewScope = getReviewScope(currentUser);
  const canApprove = reviewScope !== 'NONE';
  const canReviewItem = useCallback(
    (ownerId: string) => canReviewItemFor(currentUser, ownerId),
    [currentUser]
  );

  const [schedules, setSchedules] = useState<ScheduleRequest[]>([]);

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
  const clearHandled = useCallback(
    () => setHandledKeys((prev) => (prev.size ? new Set() : prev)),
    []
  );

  const pickTab = (tab: TabKey) => {
    userPickedTabRef.current = true;
    clearHandled();
    setActiveTab(tab);
  };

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
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [selectedDepartment, setSelectedDepartment] = useState<string>(currentUser.department);
  const [selectedMonth, setSelectedMonth] = useState({
    year: new Date().getFullYear(),
    month: new Date().getMonth() + 1,
  });
  const [showEditScheduleModal, setShowEditScheduleModal] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<any>(null);
  const [editSelectedDays, setEditSelectedDays] = useState<number[]>([]);

  // ESC key handler — close any open modal
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showApplyModal) setShowApplyModal(false);
      if (showRulesModal) setShowRulesModal(false);
      if (showScheduleModal) setShowScheduleModal(false);
      if (showEditScheduleModal) setShowEditScheduleModal(false);
      if (rejectTarget) closeRejectModal();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [showApplyModal, showRulesModal, showScheduleModal, showEditScheduleModal, rejectTarget]);

  // Apply form state
  const [applyForm, setApplyForm] = useState({
    leave_type: 'ANNUAL',
    start_date: '',
    end_date: '',
    days: 1,
    reason: '',
  });

  // Rules form state（排休規則）
  const [rulesForm, setRulesForm] = useState({
    max_days_per_month: 8,
    submission_deadline: 25,
    min_on_duty_staff: 3,
  });

  // Schedule form state
  const [scheduleForm, setScheduleForm] = useState(() => {
    const today = new Date();
    const nextMonth = new Date(today.getFullYear(), today.getMonth() + 1, 1);
    return {
      month: nextMonth.getMonth() + 1,
      year: nextMonth.getFullYear(),
      selectedDays: [] as number[],
      maxDays: 8, // 預設每月8天
    };
  });
  // 摘要卡帶的月份：永遠是「下個月」（選日面板內可再切月份）
  const nextMonthDefault = useMemo(() => {
    const t = new Date();
    const d = new Date(t.getFullYear(), t.getMonth() + 1, 1);
    return { year: d.getFullYear(), month: d.getMonth() + 1 };
  }, []);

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
    if (user) return user.name;
    // Fallback: if it's the current user's own ID, show their name
    if (userId === currentUser.id) return currentUser.name;
    return userId || '未知用戶';
  };

  // Get department name
  const getDeptName = (deptId: string) => {
    const dept = departments.find((d) => d.id === deptId);
    return dept?.name || '未知部門';
  };

  // ---- 請假動作 ----
  const handleApproveLeave = async (leave: LeaveRequest) => {
    const overrideConflict = leave.status === 'CONFLICT';
    try {
      await api.leaves.approve(leave.id, {
        approval_notes: overrideConflict ? '主管覆蓋衝突批准' : '',
        conflict_override: overrideConflict,
      });
      toast.success('假期已批准');
      markHandled(`leave:${leave.id}`);
      onRefresh();
    } catch (error: any) {
      console.error('批准失敗:', error);
      toast.error(error?.message || '批准失敗');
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

  // Handle apply leave
  const handleApplyLeave = async () => {
    if (!applyForm.start_date || !applyForm.end_date) {
      toast.error('請選擇開始和結束日期');
      return;
    }
    if (submitting) return;

    setSubmitting(true);
    try {
      await api.leaves.create(applyForm);
      toast.success('假期申請已提交');
      setShowApplyModal(false);
      setApplyForm({
        leave_type: 'ANNUAL',
        start_date: '',
        end_date: '',
        days: 1,
        reason: '',
      });
      onRefresh();
    } catch (error: any) {
      console.error('申請失敗:', error);
      toast.error(error?.message || '申請失敗');
    } finally {
      setSubmitting(false);
    }
  };

  // Toggle schedule day
  const toggleScheduleDay = (day: number) => {
    const newSelectedDays = scheduleForm.selectedDays.includes(day)
      ? scheduleForm.selectedDays.filter((d) => d !== day)
      : [...scheduleForm.selectedDays, day];

    setScheduleForm({ ...scheduleForm, selectedDays: newSelectedDays });
  };

  // Change schedule month
  const changeScheduleMonth = (direction: 'prev' | 'next') => {
    const today = new Date();
    const currentMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    const selectedMonthDate = new Date(scheduleForm.year, scheduleForm.month - 1, 1);

    let newMonth: Date;
    if (direction === 'prev') {
      newMonth = new Date(selectedMonthDate.getFullYear(), selectedMonthDate.getMonth() - 1, 1);
      // 不能選擇當月之前的月份
      if (newMonth < currentMonth) {
        toast.error('不能選擇當月之前的月份');
        return;
      }
    } else {
      newMonth = new Date(selectedMonthDate.getFullYear(), selectedMonthDate.getMonth() + 1, 1);
      // 最多只能選擇未來 3 個月
      const maxMonth = new Date(today.getFullYear(), today.getMonth() + 3, 1);
      if (newMonth > maxMonth) {
        toast.error('最多只能選擇未來 3 個月');
        return;
      }
    }

    setScheduleForm({
      ...scheduleForm,
      year: newMonth.getFullYear(),
      month: newMonth.getMonth() + 1,
      selectedDays: [], // 切換月份時清空已選日期
    });
  };

  // Handle submit schedule
  const handleSubmitSchedule = async () => {
    if (scheduleForm.selectedDays.length === 0) {
      toast.error('請至少選擇一天休息日');
      return;
    }

    if (scheduleForm.selectedDays.length > scheduleForm.maxDays) {
      toast.error(`最多只能選擇 ${scheduleForm.maxDays} 天`);
      return;
    }

    if (submitting) return;

    setSubmitting(true);
    try {
      await api.schedules.submit({
        year: scheduleForm.year,
        month: scheduleForm.month,
        selectedDays: scheduleForm.selectedDays,
      });
      toast.success('排休已提交，等待主管審核');
      setShowScheduleModal(false);
      setScheduleForm({
        ...scheduleForm,
        selectedDays: [],
      });
      onRefresh();
      loadSchedules();
    } catch (error: any) {
      console.error('提交失敗:', error);
      toast.error(error?.message || '提交失敗');
    } finally {
      setSubmitting(false);
    }
  };

  // Load schedules（靜默重抓：不切換成載入畫面，避免卡片閃動）
  const loadSchedules = async () => {
    try {
      const data = await api.schedules.getAll();
      setSchedules(data);
      setSchedulesLoaded(true);
      setSchedulesLoadFailed(false);
      onSchedulesChanged(data);
    } catch (error: any) {
      // 失敗：保留舊資料，顯示可重試的提示，不當成空清單
      console.error('載入排休失敗:', error);
      setSchedulesLoadFailed(true);
    }
  };

  // Load schedule rules
  const loadScheduleRules = async (deptId?: string) => {
    const targetDept = deptId || selectedDepartment || currentUser.department;

    try {
      const rules = await api.schedules.getRules(targetDept);
      if (rules) {
        setRulesForm({
          max_days_per_month: rules.max_days_per_month ?? 8,
          submission_deadline: rules.submission_deadline ?? 25,
          min_on_duty_staff: rules.min_on_duty_staff ?? 3,
        });
      }
    } catch (error: any) {
      console.error('載入規則失敗:', error);
    }
  };

  // Save schedule rules
  const handleSaveScheduleRules = async () => {
    try {
      // 只有 BOSS／MANAGER 可選部門；其他人一律存自己部門（後端權限同此）
      await api.schedules.updateRules(ruleTargetDept, rulesForm);
      toast.success('規則設定已保存');
      setShowRulesModal(false);
    } catch (error: any) {
      console.error('保存規則失敗:', error);
      toast.error(error?.message || '保存規則失敗');
    }
  };

  // ---- 排休動作 ----
  const handleApproveSchedule = async (scheduleId: string) => {
    try {
      await api.schedules.approve(scheduleId, {});
      toast.success('排休已批准');
      markHandled(`schedule:${scheduleId}`);
      loadSchedules();
    } catch (error: any) {
      console.error('批准失敗:', error);
      toast.error(error?.message || '批准失敗');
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

  // Handle edit schedule
  const handleEditSchedule = (schedule: ScheduleRequest) => {
    setEditingSchedule(schedule);
    setEditSelectedDays(JSON.parse(schedule.selected_days || '[]'));
    setShowEditScheduleModal(true);
  };

  // Toggle edit day
  const toggleEditDay = (day: number) => {
    if (editSelectedDays.includes(day)) {
      setEditSelectedDays(editSelectedDays.filter((d) => d !== day));
    } else {
      setEditSelectedDays([...editSelectedDays, day]);
    }
  };

  // Handle save edited schedule
  const handleSaveEditedSchedule = async () => {
    if (!editingSchedule) return;

    if (editSelectedDays.length === 0) {
      toast.error('請至少選擇一天休息日');
      return;
    }

    try {
      await api.schedules.update(editingSchedule.id, {
        selectedDays: editSelectedDays,
      });
      toast.success('排休已調整並重新檢查衝突');
      setShowEditScheduleModal(false);
      setEditingSchedule(null);
      setEditSelectedDays([]);
      loadSchedules();
    } catch (error: any) {
      console.error('調整失敗:', error);
      toast.error(error?.message || '調整失敗');
    }
  };

  // 進頁就載入排休（待審數、我的紀錄、班表都要用）
  useEffect(() => {
    loadSchedules();
  }, []);

  // 規則：進頁與所選部門改變時載入（選日上限、班表規則小字都用它）
  useEffect(() => {
    loadScheduleRules(canApprove ? selectedDepartment : currentUser.department);
  }, [selectedDepartment]);

  // Update schedule form maxDays when rules change
  useEffect(() => {
    setScheduleForm((prev) => ({
      ...prev,
      maxDays: rulesForm.max_days_per_month,
    }));
  }, [rulesForm.max_days_per_month]);

  // Get approved schedules for a given year/month
  const getApprovedSchedules = (year: number, month: number) => {
    return schedules.filter(
      (s) =>
        s.status === 'APPROVED' &&
        s.year === year &&
        s.month === month &&
        (canApprove
          ? s.department_id === selectedDepartment
          : s.user_id === currentUser.id || s.department_id === currentUser.department)
    );
  };

  // 各部門待審排休數（部門下拉選項顯示用）
  const pendingByDept = (deptId: string) => countPendingSchedules(schedules, currentUser, deptId);

  // Memoized department users
  const deptUsers = useMemo(() => {
    return users.filter((u) => u.department === selectedDepartment);
  }, [users, selectedDepartment]);

  const isOffOn = (user: User, year: number, month: number, day: number) => {
    const targetDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const userSchedule = getApprovedSchedules(year, month).find((s) => s.user_id === user.id);
    if (userSchedule) {
      const offDays = JSON.parse(userSchedule.selected_days || '[]');
      if (offDays.includes(day)) return true; // 在排休日
    }
    // 有批准的請假
    return leaves.some(
      (leave) =>
        leave.user_id === user.id &&
        leave.status === 'APPROVED' &&
        leave.start_date <= targetDate &&
        leave.end_date >= targetDate
    );
  };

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
        {activeTab === 'mine' && (
          <MyLeaveTab
            currentUser={currentUser}
            leaves={leaves}
            schedules={schedules}
            canApprove={canApprove}
            canReviewItem={canReviewItem}
            scheduleMonth={nextMonthDefault}
            submissionDeadline={rulesForm.submission_deadline}
            newResultKeys={newResultKeys}
            onOpenApply={() => setShowApplyModal(true)}
            onOpenSchedule={() => setShowScheduleModal(true)}
            onWithdrawLeave={handleWithdrawLeave}
            onCancelApprovedLeave={(l) => handleCancelLeave(l, false)}
            onWithdrawSchedule={handleWithdrawSchedule}
          />
        )}

        {activeTab === 'review' && canApprove && (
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
            pendingByDept={pendingByDept}
            getUserName={getUserName}
            getDeptName={getDeptName}
            onApproveLeave={handleApproveLeave}
            onApproveSchedule={(s) => handleApproveSchedule(s.id)}
            onReject={openRejectModal}
            onEditSchedule={handleEditSchedule}
            onDeleteSchedule={handleDeleteSchedule}
            onCancelApprovedLeave={(l) => handleCancelLeave(l, true)}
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
            onOpenRules={() => {
              setShowRulesModal(true);
              loadScheduleRules();
            }}
            getUsersOnDuty={getUsersOnDuty}
            getUsersOffDuty={getUsersOffDuty}
            dailyStats={dailyStats}
          />
        )}
      </div>

      {/* Apply Modal */}
      {showApplyModal && (
        <ApplyLeaveModal
          applyForm={applyForm}
          setApplyForm={setApplyForm}
          setShowApplyModal={setShowApplyModal}
          handleApplyLeave={handleApplyLeave}
          submitting={submitting}
        />
      )}

      {/* Rules Modal */}
      {showRulesModal && (
        <RulesModal
          rulesForm={rulesForm}
          setRulesForm={setRulesForm}
          setShowRulesModal={setShowRulesModal}
          handleSaveScheduleRules={handleSaveScheduleRules}
        />
      )}

      {/* Schedule Modal */}
      {showScheduleModal && (
        <SubmitScheduleModal
          scheduleForm={scheduleForm}
          setShowScheduleModal={setShowScheduleModal}
          changeScheduleMonth={changeScheduleMonth}
          toggleScheduleDay={toggleScheduleDay}
          handleSubmitSchedule={handleSubmitSchedule}
          submitting={submitting}
        />
      )}

      {/* Reject Modal（請假與排休共用） */}
      {rejectTarget && (
        <RejectModal
          rejectTarget={rejectTarget}
          rejectNotes={rejectNotes}
          setRejectNotes={setRejectNotes}
          closeRejectModal={closeRejectModal}
          handleConfirmReject={handleConfirmReject}
          submitting={submitting}
        />
      )}

      {/* Edit Schedule Modal */}
      {showEditScheduleModal && editingSchedule && (
        <EditScheduleModal
          users={users}
          editingSchedule={editingSchedule}
          setEditingSchedule={setEditingSchedule}
          editSelectedDays={editSelectedDays}
          setEditSelectedDays={setEditSelectedDays}
          setShowEditScheduleModal={setShowEditScheduleModal}
          toggleEditDay={toggleEditDay}
          handleSaveEditedSchedule={handleSaveEditedSchedule}
        />
      )}
    </div>
  );
}

// 轉出名稱：App 與舊 import 都用 LeaveManagementView
export { LeavePage as LeaveManagementView };
