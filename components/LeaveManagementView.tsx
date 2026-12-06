import React, { useState, useMemo, useEffect, useRef } from 'react';
import { User, Role, DepartmentDef, hasPermission } from '../types';
import { api } from '../services/api';
import { useToast } from './Toast';
import { showSuccess, showError, showWarning, showConfirm } from '../utils/dialogService';
import { EmptyState } from './EmptyState';

interface LeaveRequest {
  id: string;
  user_id: string;
  department_id: string;
  leave_type: string;
  start_date: string;
  end_date: string;
  start_period: string;
  end_period: string;
  days: number;
  reason: string;
  status: string;
  has_conflict: number;
  conflict_details: string | null;
  conflict_override: number;
  approver_id: string | null;
  approval_notes: string | null;
  approved_at: string | null;
  proxy_user_id: string | null;
  created_at: string;
  updated_at: string;
}

interface LeaveManagementViewProps {
  currentUser: User;
  users: User[];
  departments: DepartmentDef[];
  leaves: LeaveRequest[];
  onRefresh: () => void;
}

const LEAVE_TYPES = [
  { value: 'SICK', label: '病假', color: 'bg-red-100 text-red-800' },
  { value: 'PERSONAL', label: '事假', color: 'bg-blue-100 text-blue-800' },
  { value: 'ANNUAL', label: '特休', color: 'bg-green-100 text-green-800' },
  { value: 'MARRIAGE', label: '婚假', color: 'bg-pink-100 text-pink-800' },
  { value: 'BEREAVEMENT', label: '喪假', color: 'bg-stone-100 text-slate-800' },
  { value: 'MATERNITY', label: '產假', color: 'bg-purple-100 text-purple-800' },
  { value: 'MENSTRUAL', label: '生理假', color: 'bg-rose-100 text-rose-800' },
];

// 舊資料／AI 寫入的假別可能是中文，與後端 normalizeLeaveType 同一張對照表
const LEAVE_TYPE_ALIASES: Record<string, string> = {
  病假: 'SICK',
  事假: 'PERSONAL',
  特休: 'ANNUAL',
  年假: 'ANNUAL',
  婚假: 'MARRIAGE',
  喪假: 'BEREAVEMENT',
  產假: 'MATERNITY',
  生理假: 'MENSTRUAL',
};

const normalizeLeaveType = (value: string | null | undefined): string | null => {
  const v = (value || '').trim();
  if (!v) return null;
  if (LEAVE_TYPES.some((t) => t.value === v)) return v;
  if (LEAVE_TYPES.some((t) => t.value === v.toUpperCase())) return v.toUpperCase();
  // 不可直接用 v 當 key 查物件：toString／__proto__／constructor 會吃到原型鏈
  return Object.prototype.hasOwnProperty.call(LEAVE_TYPE_ALIASES, v) ? LEAVE_TYPE_ALIASES[v] : null;
};

// 本機日期 YYYY-MM-DD（給日期欄位的 min 用）
const toDateString = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const STATUS_CONFIG = {
  PENDING: { label: '待審核', color: 'bg-yellow-100 text-yellow-800' },
  CONFLICT: { label: '有衝突', color: 'bg-orange-100 text-orange-800' },
  APPROVED: { label: '已批准', color: 'bg-green-100 text-green-800' },
  REJECTED: { label: '已駁回', color: 'bg-red-100 text-red-800' },
  CANCELLED: { label: '已取消', color: 'bg-stone-100 text-slate-800' },
};

export function LeaveManagementView({
  currentUser,
  users,
  departments,
  leaves,
  onRefresh,
}: LeaveManagementViewProps) {
  const toast = useToast();

  // 審核範圍（與後端 reviewScope 同一套）。
  // 注意：不可用 hasPermission()，它對 BOSS／MANAGER／SUPERVISOR 恆回 true，會讓每個主管都被當成可跨部門。
  const hasApproveLeaves = !!currentUser.permissions?.includes('APPROVE_LEAVES');
  const reviewScope: 'ALL' | 'DEPT' | 'NONE' =
    currentUser.role === 'BOSS' ||
    currentUser.role === 'MANAGER' ||
    (currentUser.role === 'SUPERVISOR' && hasApproveLeaves)
      ? 'ALL'
      : currentUser.role === 'SUPERVISOR' || (currentUser.role === 'EMPLOYEE' && hasApproveLeaves)
        ? 'DEPT'
        : 'NONE';
  const canApprove = reviewScope !== 'NONE';
  // 可審核這個人的單：有審核範圍，且不是自己的單（BOSS 上面沒有人，例外）
  // 部門為空的 DEPT 範圍審核者（後端一律 403）不能審任何人
  const canReviewItem = (ownerId: string) =>
    canApprove &&
    (reviewScope !== 'DEPT' || !!currentUser.department) &&
    (ownerId !== currentUser.id || currentUser.role === 'BOSS');
  const isPendingLeave = (status: string) => status === 'PENDING' || status === 'CONFLICT';
  const pendingLeaveCount = leaves.filter(
    (l) => isPendingLeave(l.status) && canReviewItem(l.user_id)
  ).length;

  // 預設分頁只在第一次掛載決定：有待審請假就開「請假管理」，否則維持排班
  const [activeTab, setActiveTab] = useState<'leave' | 'schedule'>(() =>
    canApprove && pendingLeaveCount > 0 ? 'leave' : 'schedule'
  );
  // 使用者是否手動點過分頁；點過就不再自動切換
  const userPickedTabRef = useRef(false);
  const autoSwitchedRef = useRef(false);
  // 資料（假單）晚到：第一次出現待審請假時自動切到請假分頁一次
  useEffect(() => {
    if (autoSwitchedRef.current) return;
    if (canApprove && pendingLeaveCount > 0) {
      autoSwitchedRef.current = true;
      if (!userPickedTabRef.current) setActiveTab('leave');
    }
  }, [canApprove, pendingLeaveCount]);
  const [viewMode, setViewMode] = useState<'list' | 'calendar'>('list');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [filterType, setFilterType] = useState<string>('all');
  const [showApplyModal, setShowApplyModal] = useState(false);
  const [showRulesModal, setShowRulesModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // 駁回小視窗（請假與排假共用）
  const [rejectTarget, setRejectTarget] = useState<{
    kind: 'leave' | 'schedule';
    id: string;
  } | null>(null);
  const [rejectNotes, setRejectNotes] = useState('');
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [selectedLeave, setSelectedLeave] = useState<LeaveRequest | null>(null);
  const [schedules, setSchedules] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [scheduleViewMode, setScheduleViewMode] = useState<'list' | 'calendar'>('calendar');
  const [selectedDepartment, setSelectedDepartment] = useState<string>(currentUser.department);
  const [selectedMonth, setSelectedMonth] = useState({
    year: new Date().getFullYear(),
    month: new Date().getMonth() + 1,
  });
  const [showEditScheduleModal, setShowEditScheduleModal] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<any>(null);
  const [editSelectedDays, setEditSelectedDays] = useState<number[]>([]);
  const [showFullCalendar, setShowFullCalendar] = useState(false); // 手機版月曆展開狀態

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

  // Rules form state（排班規則）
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

  // Permission checks
  // 只有 BOSS／MANAGER 可以對「所選部門」存規則；其他人一律存自己部門（後端規則權限同此）
  const canPickRuleDept = currentUser.role === 'BOSS' || currentUser.role === 'MANAGER';
  const ruleTargetDept = canPickRuleDept ? selectedDepartment : currentUser.department;
  const canManageRules =
    (currentUser.role === 'BOSS' ||
      currentUser.role === 'MANAGER' ||
      currentUser.role === 'SUPERVISOR' ||
      hasPermission(currentUser, 'MANAGE_LEAVE_RULES')) &&
    // 正在看別的部門時，非 BOSS／MANAGER 不能改規則（鈕不顯示）
    (canPickRuleDept || selectedDepartment === currentUser.department);

  // Filter leaves
  const filteredLeaves = useMemo(() => {
    const filtered = leaves.filter((leave) => {
      if (filterStatus !== 'all' && leave.status !== filterStatus) return false;
      if (filterType !== 'all' && normalizeLeaveType(leave.leave_type) !== filterType) return false;
      return true;
    });
    // 待審（PENDING／CONFLICT）在前，其餘維持原順序
    return [
      ...filtered.filter((l) => isPendingLeave(l.status)),
      ...filtered.filter((l) => !isPendingLeave(l.status)),
    ];
  }, [leaves, filterStatus, filterType]);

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

  // Handle approve
  const handleApprove = async (leaveId: string, overrideConflict: boolean = false) => {
    try {
      const result = await api.leaves.approve(leaveId, {
        approval_notes: overrideConflict ? '主管覆蓋衝突批准' : '',
        conflict_override: overrideConflict,
      });
      console.log('批准成功:', result);
      toast.success('假期已批准');
      onRefresh();
    } catch (error: any) {
      console.error('批准失敗:', error);
      toast.error(error?.message || '批准失敗');
    }
  };

  // 駁回小視窗（請假與排假共用）
  const openRejectModal = (kind: 'leave' | 'schedule', id: string) => {
    setRejectNotes('');
    setRejectTarget({ kind, id });
  };
  function closeRejectModal() {
    setRejectTarget(null);
    setRejectNotes('');
  }

  // Handle reject
  const handleReject = async (leaveId: string, notes: string): Promise<boolean> => {
    try {
      const result = await api.leaves.reject(leaveId, { approval_notes: notes });
      console.log('駁回成功:', result);
      toast.success('假期已駁回');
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

  // Handle cancel
  const handleCancel = async (leaveId: string) => {
    if (!(await showConfirm('確定要取消這個假期申請嗎？'))) return;

    try {
      await api.leaves.delete(leaveId);
      console.log('取消成功');
      toast.success('假期已取消');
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

  // Calculate days between dates
  const calculateDays = (start: string, end: string) => {
    if (!start || !end) return 1;
    const startDate = new Date(start);
    const endDate = new Date(end);
    const diffTime = Math.abs(endDate.getTime() - startDate.getTime());
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
    return diffDays;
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
    const selectedMonth = new Date(scheduleForm.year, scheduleForm.month - 1, 1);

    let newMonth: Date;
    if (direction === 'prev') {
      newMonth = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() - 1, 1);
      // 不能選擇當月之前的月份
      if (newMonth < currentMonth) {
        toast.error('不能選擇當月之前的月份');
        return;
      }
    } else {
      newMonth = new Date(selectedMonth.getFullYear(), selectedMonth.getMonth() + 1, 1);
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
      console.log('提交排班成功');
      toast.success('排班已提交，等待主管審核');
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

  // Get days in month
  const getDaysInMonth = (year: number, month: number) => {
    return new Date(year, month, 0).getDate();
  };

  // Get first day of month (0 = Sunday, 1 = Monday, etc.)
  const getFirstDayOfMonth = (year: number, month: number) => {
    return new Date(year, month - 1, 1).getDay();
  };

  // Load schedules
  const loadSchedules = async () => {
    setLoading(true);
    try {
      const data = await api.schedules.getAll();
      setSchedules(data);
    } catch (error: any) {
      console.error('載入排班失敗:', error);
      toast.error('載入排班失敗');
    } finally {
      setLoading(false);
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

  // Handle approve schedule
  const handleApproveSchedule = async (scheduleId: string) => {
    try {
      await api.schedules.approve(scheduleId, {});
      toast.success('排班已批准');
      loadSchedules();
    } catch (error: any) {
      console.error('批准失敗:', error);
      toast.error(error?.message || '批准失敗');
    }
  };

  // Handle reject schedule
  const handleRejectSchedule = async (scheduleId: string, notes: string): Promise<boolean> => {
    try {
      await api.schedules.reject(scheduleId, { review_notes: notes });
      toast.success('排班已駁回');
      loadSchedules();
      return true;
    } catch (error: any) {
      console.error('駁回失敗:', error);
      toast.error(error?.message || '駁回失敗');
      return false;
    }
  };

  // 員工撤回自己尚在待審的排假（後端直接刪除該筆）
  const handleWithdrawSchedule = async (scheduleId: string, scheduleMonth: string) => {
    if (!(await showConfirm(`確定要撤回 ${scheduleMonth} 的排假申請嗎？`))) return;

    try {
      await api.schedules.delete(scheduleId);
      toast.success('排假已撤回');
      loadSchedules();
    } catch (error: any) {
      console.error('撤回失敗:', error);
      toast.error(error?.message || '撤回失敗');
    }
  };

  // Handle delete schedule
  const handleDeleteSchedule = async (
    scheduleId: string,
    scheduleName: string,
    scheduleMonth: string
  ) => {
    if (
      !(await showConfirm(
        `確定要刪除 ${scheduleName} 的 ${scheduleMonth} 排班嗎？\n\n刪除後將無法恢復，該排班將被標記為已取消。`
      ))
    ) {
      return;
    }

    try {
      await api.schedules.delete(scheduleId);
      toast.success('排班已刪除');
      loadSchedules();
    } catch (error: any) {
      console.error('刪除失敗:', error);
      toast.error(error?.message || '刪除失敗');
    }
  };

  // Handle edit schedule
  const handleEditSchedule = (schedule: any) => {
    setEditingSchedule(schedule);
    const selectedDays = JSON.parse(schedule.selected_days || '[]');
    setEditSelectedDays(selectedDays);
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
      toast.success('排班已調整並重新檢查衝突');
      setShowEditScheduleModal(false);
      setEditingSchedule(null);
      setEditSelectedDays([]);
      loadSchedules();
    } catch (error: any) {
      console.error('調整失敗:', error);
      toast.error(error?.message || '調整失敗');
    }
  };

  // Load schedules and rules when tab changes
  React.useEffect(() => {
    if (activeTab === 'schedule') {
      loadSchedules();
      loadScheduleRules();
    }
  }, [activeTab]);

  // Update schedule form maxDays when rules change
  React.useEffect(() => {
    setScheduleForm((prev) => ({
      ...prev,
      maxDays: rulesForm.max_days_per_month,
    }));
  }, [rulesForm.max_days_per_month]);

  // Load rules when department changes
  React.useEffect(() => {
    if (activeTab === 'schedule') {
      loadScheduleRules(canApprove ? selectedDepartment : currentUser.department);
    }
  }, [selectedDepartment, activeTab]);

  // Get approved schedules for a given year/month（今日卡與月曆格子各自傳入自己的年月）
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

  // 待審排假數（排班分頁「排假審核」鈕用）
  // 與清單一致：只算目前所選部門（ALL 範圍主管的清單只顯示所選部門）且自己可審的
  const pendingScheduleCount = schedules.filter(
    (s) =>
      s.status === 'PENDING' &&
      canReviewItem(s.user_id) &&
      (!canApprove || s.department_id === selectedDepartment)
  ).length;
  // 各部門待審排假數（部門下拉選項顯示用）
  const pendingScheduleByDept = (deptId: string) =>
    schedules.filter(
      (s) => s.status === 'PENDING' && canReviewItem(s.user_id) && s.department_id === deptId
    ).length;

  // Memoized department users
  const deptUsers = useMemo(() => {
    return users.filter((u) => u.department === selectedDepartment);
  }, [users, selectedDepartment]);

  // Get users on duty for a specific day (use memoized data)
  const getUsersOnDuty = (year: number, month: number, day: number) => {
    const targetDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const approvedSchedules = getApprovedSchedules(year, month);

    return deptUsers.filter((user) => {
      // 檢查排班休息日
      const userSchedule = approvedSchedules.find((s) => s.user_id === user.id);
      if (userSchedule) {
        const offDays = JSON.parse(userSchedule.selected_days || '[]');
        if (offDays.includes(day)) return false; // 在排班休息日，不上班
      }

      // 檢查請假狀態
      const userLeaves = leaves.filter(
        (leave) =>
          leave.user_id === user.id &&
          leave.status === 'APPROVED' &&
          leave.start_date <= targetDate &&
          leave.end_date >= targetDate
      );
      if (userLeaves.length > 0) return false; // 有批准的請假，不上班

      return true; // 沒有休息也沒有請假，視為上班
    });
  };

  // Get users off duty for a specific day (use memoized data)
  const getUsersOffDuty = (year: number, month: number, day: number) => {
    const targetDate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const approvedSchedules = getApprovedSchedules(year, month);

    return deptUsers.filter((user) => {
      // 檢查排班休息日
      const userSchedule = approvedSchedules.find((s) => s.user_id === user.id);
      if (userSchedule) {
        const offDays = JSON.parse(userSchedule.selected_days || '[]');
        if (offDays.includes(day)) return true; // 在排班休息日
      }

      // 檢查請假狀態
      const userLeaves = leaves.filter(
        (leave) =>
          leave.user_id === user.id &&
          leave.status === 'APPROVED' &&
          leave.start_date <= targetDate &&
          leave.end_date >= targetDate
      );
      if (userLeaves.length > 0) return true; // 有批准的請假

      return false; // 既沒有休息也沒有請假
    });
  };

  // Memoized daily stats for calendar rendering
  const dailyStats = useMemo(() => {
    const getDaysInMonth = (year: number, month: number) => {
      return new Date(year, month, 0).getDate();
    };
    const daysInMonth = getDaysInMonth(selectedMonth.year, selectedMonth.month);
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

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      {/* Header */}
      <div className="bg-white border-b border-slate-200 px-6 py-4">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-slate-800">假表管理</h1>
            <p className="text-sm text-slate-500 mt-1">管理假期申請與排班</p>
          </div>
          <div className="flex gap-2">
            {activeTab === 'schedule' && (
              <button
                onClick={() => setShowScheduleModal(true)}
                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-bold flex items-center gap-1.5"
              >
                <svg className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor">
                  <path d="M5.75 2a.75.75 0 01.75.75V4h7V2.75a.75.75 0 011.5 0V4h.25A2.75 2.75 0 0118 6.75v8.5A2.75 2.75 0 0115.25 18H4.75A2.75 2.75 0 012 15.25v-8.5A2.75 2.75 0 014.75 4H5V2.75A.75.75 0 015.75 2zm-1 5.5c-.69 0-1.25.56-1.25 1.25v6.5c0 .69.56 1.25 1.25 1.25h10.5c.69 0 1.25-.56 1.25-1.25v-6.5c0-.69-.56-1.25-1.25-1.25H4.75z" />
                </svg>
                提交排班
              </button>
            )}
            {activeTab === 'leave' && (
              <button
                onClick={() => setShowApplyModal(true)}
                data-testid="leave-apply-open"
                className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-bold"
              >
                + 申請假期
              </button>
            )}
            {activeTab === 'schedule' && canManageRules && (
              <button
                onClick={() => {
                  setShowRulesModal(true);
                  loadScheduleRules();
                }}
                className="px-4 py-2 bg-slate-600 text-white rounded-lg hover:bg-slate-700 transition font-bold flex items-center gap-1.5"
              >
                <svg className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor">
                  <path
                    fillRule="evenodd"
                    d="M7.84 1.804A1 1 0 018.82 1h2.36a1 1 0 01.98.804l.331 1.652a6.993 6.993 0 011.929 1.115l1.598-.54a1 1 0 011.186.447l1.18 2.044a1 1 0 01-.205 1.251l-1.267 1.113a7.047 7.047 0 010 2.228l1.267 1.113a1 1 0 01.206 1.25l-1.18 2.045a1 1 0 01-1.187.447l-1.598-.54a6.993 6.993 0 01-1.929 1.115l-.33 1.652a1 1 0 01-.98.804H8.82a1 1 0 01-.98-.804l-.331-1.652a6.993 6.993 0 01-1.929-1.115l-1.598.54a1 1 0 01-1.186-.447l-1.18-2.044a1 1 0 01.205-1.251l1.267-1.114a7.05 7.05 0 010-2.227L1.821 7.773a1 1 0 01-.206-1.25l1.18-2.045a1 1 0 011.187-.447l1.598.54A6.993 6.993 0 017.51 3.456l.33-1.652zM10 13a3 3 0 100-6 3 3 0 000 6z"
                    clipRule="evenodd"
                  />
                </svg>
                規則設定
              </button>
            )}
          </div>
        </div>

        {/* Tab Navigation */}
        <div className="flex gap-2 mt-4 border-b border-slate-200">
          <button
            onClick={() => {
              userPickedTabRef.current = true;
              setActiveTab('schedule');
            }}
            data-testid="tab-schedule"
            className={`px-6 py-3 font-bold transition border-b-2 flex items-center gap-1.5 ${
              activeTab === 'schedule'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-600 hover:text-slate-800'
            }`}
          >
            <svg className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor">
              <path d="M5.75 2a.75.75 0 01.75.75V4h7V2.75a.75.75 0 011.5 0V4h.25A2.75 2.75 0 0118 6.75v8.5A2.75 2.75 0 0115.25 18H4.75A2.75 2.75 0 012 15.25v-8.5A2.75 2.75 0 014.75 4H5V2.75A.75.75 0 015.75 2zm-1 5.5c-.69 0-1.25.56-1.25 1.25v6.5c0 .69.56 1.25 1.25 1.25h10.5c.69 0 1.25-.56 1.25-1.25v-6.5c0-.69-.56-1.25-1.25-1.25H4.75z" />
            </svg>
            月度排班
          </button>
          <button
            onClick={() => {
              userPickedTabRef.current = true;
              setActiveTab('leave');
            }}
            data-testid="tab-leave"
            className={`px-6 py-3 font-bold transition border-b-2 flex items-center gap-1.5 ${
              activeTab === 'leave'
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-slate-600 hover:text-slate-800'
            }`}
          >
            <svg className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor">
              <path
                fillRule="evenodd"
                d="M10 9a3 3 0 100-6 3 3 0 000 6zm-7 9a7 7 0 1114 0H3z"
                clipRule="evenodd"
              />
            </svg>
            請假管理{pendingLeaveCount > 0 ? ` (${pendingLeaveCount})` : ''}
          </button>
        </div>

        {/* Schedule View Mode and Department Selector */}
        {activeTab === 'schedule' && (
          <div className="flex items-center justify-between mt-4">
            <div className="flex gap-2">
              <button
                onClick={() => setScheduleViewMode('calendar')}
                className={`px-4 py-2 rounded-lg font-bold transition flex items-center gap-1.5 ${
                  scheduleViewMode === 'calendar'
                    ? 'bg-blue-100 text-blue-800'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <svg className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor">
                  <path d="M5.75 2a.75.75 0 01.75.75V4h7V2.75a.75.75 0 011.5 0V4h.25A2.75 2.75 0 0118 6.75v8.5A2.75 2.75 0 0115.25 18H4.75A2.75 2.75 0 012 15.25v-8.5A2.75 2.75 0 014.75 4H5V2.75A.75.75 0 015.75 2zm-1 5.5c-.69 0-1.25.56-1.25 1.25v6.5c0 .69.56 1.25 1.25 1.25h10.5c.69 0 1.25-.56 1.25-1.25v-6.5c0-.69-.56-1.25-1.25-1.25H4.75z" />
                </svg>
                月曆查看
              </button>
              <button
                onClick={() => setScheduleViewMode('list')}
                data-testid="schedule-review-open"
                className={`px-4 py-2 rounded-lg font-bold transition flex items-center gap-1.5 ${
                  scheduleViewMode === 'list'
                    ? 'bg-blue-100 text-blue-800'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <svg className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor">
                  <path
                    fillRule="evenodd"
                    d="M5 4a3 3 0 013-3h4a3 3 0 013 3h2a2 2 0 012 2v11a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2h2zm3-1.5a1.5 1.5 0 00-1.5 1.5h7A1.5 1.5 0 0012 2.5H8z"
                    clipRule="evenodd"
                  />
                </svg>
                排假審核{pendingScheduleCount > 0 ? ` (${pendingScheduleCount})` : ''}
              </button>
            </div>

            {reviewScope === 'ALL' && (
              <div className="flex items-center gap-2">
                <label className="text-sm font-bold text-slate-700">部門:</label>
                <select
                  data-testid="dept-select"
                  value={selectedDepartment}
                  onChange={(e) => setSelectedDepartment(e.target.value)}
                  className="px-3 py-2 border border-slate-300 rounded-lg text-sm"
                >
                  {departments.map((dept) => (
                    <option key={dept.id} value={dept.id}>
                      {dept.name}
                      {pendingScheduleByDept(dept.id) > 0
                        ? ` (${pendingScheduleByDept(dept.id)})`
                        : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        )}

        {/* View mode tabs - only for leave tab */}
        {activeTab === 'leave' && (
          <div className="flex gap-2 mt-4">
            <button
              onClick={() => setViewMode('list')}
              className={`px-4 py-2 rounded-lg font-bold transition flex items-center gap-1.5 ${
                viewMode === 'list'
                  ? 'bg-blue-100 text-blue-800'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <svg className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor">
                <path
                  fillRule="evenodd"
                  d="M5 4a3 3 0 013-3h4a3 3 0 013 3h2a2 2 0 012 2v11a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2h2zm3-1.5a1.5 1.5 0 00-1.5 1.5h7A1.5 1.5 0 0012 2.5H8z"
                  clipRule="evenodd"
                />
              </svg>
              列表
            </button>
            <button
              onClick={() => setViewMode('calendar')}
              className={`px-4 py-2 rounded-lg font-bold transition flex items-center gap-1.5 ${
                viewMode === 'calendar'
                  ? 'bg-blue-100 text-blue-800'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <svg className="w-4 h-4" viewBox="0 0 20 20" fill="currentColor">
                <path d="M5.75 2a.75.75 0 01.75.75V4h7V2.75a.75.75 0 011.5 0V4h.25A2.75 2.75 0 0118 6.75v8.5A2.75 2.75 0 0115.25 18H4.75A2.75 2.75 0 012 15.25v-8.5A2.75 2.75 0 014.75 4H5V2.75A.75.75 0 015.75 2zm-1 5.5c-.69 0-1.25.56-1.25 1.25v6.5c0 .69.56 1.25 1.25 1.25h10.5c.69 0 1.25-.56 1.25-1.25v-6.5c0-.69-.56-1.25-1.25-1.25H4.75z" />
              </svg>
              行事曆
            </button>
          </div>
        )}
      </div>

      {/* Filters - only for leave tab */}
      {activeTab === 'leave' && (
        <div className="bg-white border-b border-slate-200 px-6 py-3">
          <div className="flex gap-4">
            <div>
              <label className="text-sm text-slate-600 mr-2">狀態:</label>
              <select
                value={filterStatus}
                onChange={(e) => setFilterStatus(e.target.value)}
                className="px-3 py-1 border border-slate-300 rounded-lg text-sm"
              >
                <option value="all">全部</option>
                <option value="PENDING">待審核</option>
                <option value="CONFLICT">有衝突</option>
                <option value="APPROVED">已批准</option>
                <option value="REJECTED">已駁回</option>
              </select>
            </div>
            <div>
              <label className="text-sm text-slate-600 mr-2">假別:</label>
              <select
                value={filterType}
                onChange={(e) => setFilterType(e.target.value)}
                className="px-3 py-1 border border-slate-300 rounded-lg text-sm"
              >
                <option value="all">全部</option>
                {LEAVE_TYPES.map((type) => (
                  <option key={type.value} value={type.value}>
                    {type.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      )}

      {/* Content */}
      <div className="flex-1 p-3 sm:p-6">
        {/* Schedule Tab Content */}
        {activeTab === 'schedule' && scheduleViewMode === 'calendar' && (
          <div className="bg-white rounded-lg border border-slate-200 p-3 sm:p-6">
            {/* Rules Info Banner */}
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 sm:p-4 mb-4 sm:mb-6">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                  <div className="flex items-center gap-2">
                    <span className="text-blue-700 font-bold text-sm sm:text-base">
                      📋 部門規則：
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 sm:gap-4 text-xs sm:text-sm">
                    <span className="text-blue-800">
                      每月最多{' '}
                      <span className="font-bold text-base sm:text-lg">
                        {rulesForm.max_days_per_month}
                      </span>{' '}
                      天休息
                    </span>
                    <span className="text-slate-400 hidden sm:inline">|</span>
                    <span className="text-blue-800">
                      每月 <span className="font-bold">{rulesForm.submission_deadline}</span>{' '}
                      號前提交
                    </span>
                    <span className="text-slate-400 hidden sm:inline">|</span>
                    <span className="text-blue-800">
                      最少 <span className="font-bold">{rulesForm.min_on_duty_staff}</span> 人在職
                    </span>
                  </div>
                </div>
                {canManageRules && (
                  <button
                    onClick={() => {
                      setShowRulesModal(true);
                      loadScheduleRules();
                    }}
                    className="text-xs sm:text-sm px-3 py-1.5 sm:py-1 bg-blue-600 text-white rounded hover:bg-blue-700 transition w-full sm:w-auto"
                  >
                    修改規則
                  </button>
                )}
              </div>
            </div>

            {/* Today Card View - All screen sizes */}
            <div className="mb-4">
              {(() => {
                const today = new Date();
                // 今日卡固定用真正的今天（年、月、日與資料來源都不跟著月曆選的月份）
                const todayYear = today.getFullYear();
                const todayMonth = today.getMonth() + 1;
                const todayDay = today.getDate();
                const onDuty = getUsersOnDuty(todayYear, todayMonth, todayDay);
                const offDuty = getUsersOffDuty(todayYear, todayMonth, todayDay);
                const deptUsers = users.filter((u) => u.department === selectedDepartment);
                const minOnDuty = rulesForm.min_on_duty_staff;
                // 員工拿不到部門人員名單（/api/users 403）時名單是空的：不能把「不知道」當成「0 人上班」
                const rosterUnknown = deptUsers.length === 0;
                const hasConflict = !rosterUnknown && onDuty.length < minOnDuty;

                return (
                  <div className="bg-gradient-to-br from-blue-50 to-indigo-50 rounded-xl border-2 border-blue-200 p-4 shadow-lg min-h-[400px]">
                    {/* Header */}
                    <div className="text-center mb-4">
                      <div className="text-3xl font-bold text-blue-600 mb-1">{today.getDate()}</div>
                      <div className="text-sm text-slate-600">
                        {today.getFullYear()} 年 {today.getMonth() + 1} 月{' '}
                        {['日', '一', '二', '三', '四', '五', '六'][today.getDay()]}
                      </div>
                      <div className="text-xs text-slate-500 mt-1">今日排班狀態</div>
                    </div>

                    {/* Status Cards */}
                    <div className="space-y-3 mb-4">
                      {rosterUnknown && (
                        <div
                          data-testid="roster-unknown"
                          className="bg-white border border-slate-200 rounded-lg p-3 text-sm text-slate-500 text-center"
                        >
                          部門人員名單僅主管可查看
                        </div>
                      )}
                      {/* Conflict Warning */}
                      {hasConflict && (
                        <div className="bg-orange-100 border-2 border-orange-400 rounded-lg p-3">
                          <div className="flex items-center gap-2 mb-2">
                            <span className="text-2xl">⚠️</span>
                            <span className="font-bold text-orange-800 text-lg">人力不足警告</span>
                          </div>
                          <div className="text-orange-700 text-sm">
                            需要 <span className="font-bold text-lg">{minOnDuty}</span> 人，目前僅{' '}
                            <span className="font-bold text-lg">{onDuty.length}</span> 人上班
                          </div>
                        </div>
                      )}

                      {/* Off Duty */}
                      {offDuty.length > 0 && (
                        <div className="bg-red-50 border-2 border-red-300 rounded-lg p-3">
                          <div className="flex items-center gap-2 mb-2">
                            <span className="text-2xl">🏖️</span>
                            <span className="font-bold text-red-800 text-lg">
                              休息人員 ({offDuty.length})
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {offDuty.map((user) => (
                              <span
                                key={user.id}
                                className="bg-red-200 text-red-800 px-3 py-1 rounded-full text-sm font-medium"
                              >
                                {user.name}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* On Duty */}
                      {onDuty.length > 0 && (
                        <div
                          className={`border-2 rounded-lg p-3 ${
                            hasConflict
                              ? 'bg-orange-50 border-orange-300'
                              : 'bg-green-50 border-green-300'
                          }`}
                        >
                          <div className="flex items-center gap-2 mb-2">
                            <span className="text-2xl">✓</span>
                            <span
                              className={`font-bold text-lg ${hasConflict ? 'text-orange-800' : 'text-green-800'}`}
                            >
                              上班人員 ({onDuty.length})
                            </span>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {onDuty.map((user) => (
                              <span
                                key={user.id}
                                className={`px-3 py-1 rounded-full text-sm font-medium ${
                                  hasConflict
                                    ? 'bg-orange-200 text-orange-800'
                                    : 'bg-green-200 text-green-800'
                                }`}
                              >
                                {user.name}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* View Full Calendar Button */}
                    <div className="sticky bottom-0 bg-gradient-to-t from-indigo-50 pt-3 -mx-4 px-4 -mb-4 pb-4">
                      <button
                        onClick={() => setShowFullCalendar(!showFullCalendar)}
                        className="w-full py-3 bg-blue-600 text-white rounded-lg font-bold hover:bg-blue-700 transition flex items-center justify-center gap-2 shadow-lg"
                      >
                        <span>{showFullCalendar ? '收起' : '查看'}完整月曆</span>
                        <span>{showFullCalendar ? '▲' : '▼'}</span>
                      </button>
                    </div>
                  </div>
                );
              })()}
            </div>

            {/* Month Selector - Only visible when calendar is expanded */}
            <div
              className={`flex items-center justify-between mb-4 sm:mb-6 gap-2 ${showFullCalendar ? '' : 'hidden'}`}
            >
              <button
                onClick={() => {
                  const newMonth = selectedMonth.month === 1 ? 12 : selectedMonth.month - 1;
                  const newYear =
                    selectedMonth.month === 1 ? selectedMonth.year - 1 : selectedMonth.year;
                  setSelectedMonth({ year: newYear, month: newMonth });
                }}
                className="px-2 sm:px-4 py-2 bg-slate-100 rounded-lg hover:bg-slate-200 transition text-sm sm:text-base flex-shrink-0"
              >
                <span className="hidden sm:inline">← 上個月</span>
                <span className="sm:hidden">←</span>
              </button>
              <h2 className="text-base sm:text-xl font-bold text-slate-800 text-center">
                {selectedMonth.year} 年 {selectedMonth.month} 月
                <span className="hidden sm:inline">排班表</span>
                {!canApprove && (
                  <span className="text-xs sm:text-sm text-slate-500 block sm:inline sm:ml-2">
                    （我的排班）
                  </span>
                )}
              </h2>
              <button
                onClick={() => {
                  const newMonth = selectedMonth.month === 12 ? 1 : selectedMonth.month + 1;
                  const newYear =
                    selectedMonth.month === 12 ? selectedMonth.year + 1 : selectedMonth.year;
                  setSelectedMonth({ year: newYear, month: newMonth });
                }}
                className="px-2 sm:px-4 py-2 bg-slate-100 rounded-lg hover:bg-slate-200 transition text-sm sm:text-base flex-shrink-0"
              >
                <span className="hidden sm:inline">下個月 →</span>
                <span className="sm:hidden">→</span>
              </button>
            </div>

            {/* Calendar Grid - Only visible when expanded */}
            <div className={`space-y-2 ${showFullCalendar ? '' : 'hidden'}`}>
              {/* Weekday Headers */}
              <div className="grid grid-cols-7 gap-1 sm:gap-2 mb-2">
                {['日', '一', '二', '三', '四', '五', '六'].map((day) => (
                  <div
                    key={day}
                    className="text-center font-bold text-slate-600 py-1 sm:py-2 text-sm sm:text-base"
                  >
                    {day}
                  </div>
                ))}
              </div>

              {/* Calendar Days */}
              <div className="grid grid-cols-7 gap-1 sm:gap-2">
                {(() => {
                  const daysInMonth = getDaysInMonth(selectedMonth.year, selectedMonth.month);
                  const firstDay = getFirstDayOfMonth(selectedMonth.year, selectedMonth.month);
                  const days = [];
                  const today = new Date();
                  const isCurrentMonth =
                    today.getFullYear() === selectedMonth.year &&
                    today.getMonth() + 1 === selectedMonth.month;

                  // Empty cells
                  for (let i = 0; i < firstDay; i++) {
                    days.push(<div key={`empty-${i}`} className="aspect-square" />);
                  }

                  // Days
                  for (let day = 1; day <= daysInMonth; day++) {
                    const isToday = isCurrentMonth && today.getDate() === day;
                    const onDuty = dailyStats[day]?.onDuty || [];
                    const offDuty = dailyStats[day]?.offDuty || [];
                    const isWeekend =
                      (firstDay + day - 1) % 7 === 0 || (firstDay + day - 1) % 7 === 6;

                    days.push(
                      <div
                        key={day}
                        className={`border rounded-lg p-1 sm:p-2 min-h-[80px] sm:min-h-[120px] ${
                          isToday
                            ? 'border-blue-500 border-2 bg-blue-50'
                            : isWeekend
                              ? 'bg-slate-50'
                              : 'bg-white'
                        }`}
                      >
                        <div className="flex items-center justify-between mb-1">
                          <span
                            className={`font-bold text-sm sm:text-base ${isToday ? 'text-blue-600' : 'text-slate-700'}`}
                          >
                            {day}
                          </span>
                          {isToday && (
                            <span className="text-xs sm:text-[10px] text-blue-600">今天</span>
                          )}
                        </div>

                        <div className="space-y-0.5 sm:space-y-1 text-xs sm:text-[10px]">
                          {(() => {
                            const deptUsers = users.filter(
                              (u) => u.department === selectedDepartment
                            );
                            const totalStaff = deptUsers.length;
                            const minOnDuty = rulesForm.min_on_duty_staff; // 使用規則中的值
                            const hasConflict = totalStaff > 0 && onDuty.length < minOnDuty;

                            return (
                              <>
                                {hasConflict && (
                                  <div className="bg-orange-50 border border-orange-300 rounded px-1 py-0.5">
                                    <p className="text-orange-700 font-bold text-xs sm:text-[10px]">
                                      <span className="hidden sm:inline">⚠️ 人力不足</span>
                                      <span className="sm:hidden">
                                        ⚠️ {onDuty.length}/{minOnDuty}
                                      </span>
                                    </p>
                                    <p className="text-orange-600 text-[10px] sm:text-[9px] hidden sm:block">
                                      需{minOnDuty}人，僅{onDuty.length}人
                                    </p>
                                  </div>
                                )}
                                {offDuty.length > 0 && (
                                  <div className="bg-red-50 border border-red-200 rounded px-1 py-0.5">
                                    <p className="text-red-700 font-bold text-xs sm:text-[10px] mb-1">
                                      <span className="hidden sm:inline">
                                        休息 {offDuty.length}人
                                      </span>
                                      <span className="sm:hidden">🏖️ {offDuty.length}</span>
                                    </p>
                                    <div className="flex flex-wrap gap-1 hidden sm:flex">
                                      {offDuty.map((u) => (
                                        <span
                                          key={u.id}
                                          className="px-1.5 py-0.5 bg-red-100 text-red-700 rounded text-xs sm:text-[9px] font-medium"
                                        >
                                          {u.name}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                )}
                                {onDuty.length > 0 && !hasConflict && (
                                  <div className="bg-green-50 border border-green-200 rounded px-1 py-0.5">
                                    <p className="text-green-700 font-bold text-xs sm:text-[10px] mb-1">
                                      <span className="hidden sm:inline">
                                        上班 {onDuty.length}人
                                      </span>
                                      <span className="sm:hidden">✓ {onDuty.length}</span>
                                    </p>
                                    <div className="flex flex-wrap gap-1 hidden sm:flex">
                                      {onDuty.map((u) => (
                                        <span
                                          key={u.id}
                                          className="px-1.5 py-0.5 bg-green-100 text-green-700 rounded text-xs sm:text-[9px] font-medium"
                                        >
                                          {u.name}
                                        </span>
                                      ))}
                                    </div>
                                  </div>
                                )}
                              </>
                            );
                          })()}
                        </div>
                      </div>
                    );
                  }

                  return days;
                })()}
              </div>
            </div>

            {/* Legend */}
            <div className="flex flex-wrap gap-3 sm:gap-4 mt-4 sm:mt-6 text-xs sm:text-sm">
              <div className="flex items-center gap-1.5 sm:gap-2">
                <div className="w-3 h-3 sm:w-4 sm:h-4 bg-red-50 border border-red-200 rounded"></div>
                <span>休息</span>
              </div>
              <div className="flex items-center gap-1.5 sm:gap-2">
                <div className="w-3 h-3 sm:w-4 sm:h-4 bg-green-50 border border-green-200 rounded"></div>
                <span>上班</span>
              </div>
              <div className="flex items-center gap-1.5 sm:gap-2">
                <div className="w-3 h-3 sm:w-4 sm:h-4 bg-orange-50 border border-orange-300 rounded"></div>
                <span className="hidden sm:inline">人力不足</span>
                <span className="sm:hidden">不足</span>
              </div>
              <div className="flex items-center gap-1.5 sm:gap-2">
                <div className="w-3 h-3 sm:w-4 sm:h-4 border-2 border-blue-500 rounded"></div>
                <span>今天</span>
              </div>
            </div>
          </div>
        )}

        {/* Schedule List View */}
        {activeTab === 'schedule' && scheduleViewMode === 'list' && (
          <div className="space-y-4">
            {/* Rules Info Banner */}
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-4">
                  <div className="flex items-center gap-2">
                    <span className="text-blue-700 font-bold">📋 部門規則：</span>
                  </div>
                  <div className="flex items-center gap-4 text-sm">
                    <span className="text-blue-800">
                      每月最多{' '}
                      <span className="font-bold text-lg">{rulesForm.max_days_per_month}</span>{' '}
                      天休息
                    </span>
                    <span className="text-slate-400">|</span>
                    <span className="text-blue-800">
                      每月 <span className="font-bold">{rulesForm.submission_deadline}</span>{' '}
                      號前提交
                    </span>
                    <span className="text-slate-400">|</span>
                    <span className="text-blue-800">
                      最少 <span className="font-bold">{rulesForm.min_on_duty_staff}</span> 人在職
                    </span>
                  </div>
                </div>
                {canManageRules && (
                  <button
                    onClick={() => {
                      setShowRulesModal(true);
                      loadScheduleRules();
                    }}
                    className="text-sm px-3 py-1 bg-blue-600 text-white rounded hover:bg-blue-700 transition"
                  >
                    修改規則
                  </button>
                )}
              </div>
            </div>

            {loading ? (
              <div className="text-center py-12">
                <p className="text-slate-500">載入中...</p>
              </div>
            ) : schedules.length === 0 ? (
              <div className="bg-white rounded-lg border border-slate-200 p-6">
                <div className="text-center py-12">
                  <p className="text-2xl mb-4">📅</p>
                  <p className="text-lg font-bold text-slate-800 mb-2">月度排班系統</p>
                  <p className="text-slate-600 mb-4">點擊「提交排班」開始規劃下個月的休息日</p>
                  <button
                    onClick={() => setShowScheduleModal(true)}
                    className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-bold"
                  >
                    📅 提交排班
                  </button>
                </div>
              </div>
            ) : (
              [...schedules]
                .filter((schedule) => !canApprove || schedule.department_id === selectedDepartment)
                // 待審在前（sort 穩定，其餘維持原順序）
                .sort((a, b) => Number(b.status === 'PENDING') - Number(a.status === 'PENDING'))
                .map((schedule) => {
                  const user = users.find((u) => u.id === schedule.user_id);
                  const dept = departments.find((d) => d.id === schedule.department_id);
                  const selectedDays = JSON.parse(schedule.selected_days || '[]');
                  const reviewable = canReviewItem(schedule.user_id);
                  const canReview = reviewable && schedule.status === 'PENDING';
                  const canManageApproved = reviewable && schedule.status === 'APPROVED';
                  // 後端對過去月份的已批准排假一律拒絕刪除，所以過去月份不顯示刪除鈕
                  const nowLocal = new Date();
                  const isPastMonthSchedule =
                    schedule.year < nowLocal.getFullYear() ||
                    (schedule.year === nowLocal.getFullYear() &&
                      schedule.month < nowLocal.getMonth() + 1);
                  const canDeleteApproved = canManageApproved && !isPastMonthSchedule;
                  const isOwnSchedule = schedule.user_id === currentUser.id;
                  const canWithdraw = isOwnSchedule && schedule.status === 'PENDING';
                  const needsUpperReview =
                    canApprove && !reviewable && isOwnSchedule && schedule.status === 'PENDING';

                  return (
                    <div
                      key={schedule.id}
                      data-testid="schedule-card"
                      className="bg-white rounded-lg border border-slate-200 p-4"
                    >
                      <div className="flex items-start justify-between">
                        <div className="flex-1">
                          <div className="flex items-center gap-3 mb-2">
                            <h3 className="font-bold text-slate-800">
                              {user?.name || (isOwnSchedule ? currentUser.name : '未知用戶')}
                            </h3>
                            <span className="text-sm text-slate-500">
                              {dept?.name || '未知部門'}
                            </span>
                            <span
                              className={`px-2 py-1 rounded text-xs font-bold ${
                                schedule.status === 'PENDING'
                                  ? 'bg-yellow-100 text-yellow-800'
                                  : schedule.status === 'APPROVED'
                                    ? 'bg-green-100 text-green-800'
                                    : schedule.status === 'CANCELLED'
                                      ? 'bg-stone-100 text-slate-800'
                                      : 'bg-red-100 text-red-800'
                              }`}
                            >
                              {schedule.status === 'PENDING'
                                ? '待審核'
                                : schedule.status === 'APPROVED'
                                  ? '已批准'
                                  : schedule.status === 'CANCELLED'
                                    ? '已取消'
                                    : '已駁回'}
                            </span>
                            {schedule.has_conflict === 1 && (
                              <span className="px-2 py-1 rounded text-xs font-bold bg-orange-100 text-orange-800">
                                ⚠️ 有衝突
                              </span>
                            )}
                          </div>

                          <div className="space-y-1 text-sm text-slate-600">
                            <p>
                              📅 排班月份: {schedule.year} 年 {schedule.month} 月
                            </p>
                            <p>🗓️ 休息天數: {schedule.total_days} 天</p>
                            <p>
                              📆 休息日期:{' '}
                              {selectedDays.sort((a: number, b: number) => a - b).join(', ')}
                            </p>
                            <p>
                              ⏰ 提交時間: {new Date(schedule.submitted_at).toLocaleString('zh-TW')}
                            </p>
                            {schedule.has_conflict === 1 && schedule.conflict_details && (
                              <div className="mt-2 p-2 bg-orange-50 border border-orange-200 rounded">
                                <p className="font-bold text-orange-800 mb-1">⚠️ 衝突詳情：</p>
                                {(() => {
                                  try {
                                    const conflicts = JSON.parse(schedule.conflict_details);
                                    return (
                                      <ul className="text-xs text-orange-700 space-y-1">
                                        {conflicts.map((c: any, idx: number) => (
                                          <li key={idx}>
                                            • {schedule.month}/{c.day}: 僅 {c.onDuty} 人上班（需要{' '}
                                            {c.required} 人）
                                          </li>
                                        ))}
                                      </ul>
                                    );
                                  } catch (e) {
                                    return (
                                      <p className="text-xs text-orange-700">衝突信息解析失敗</p>
                                    );
                                  }
                                })()}
                              </div>
                            )}
                            {schedule.reviewed_by && (
                              <>
                                <p>
                                  👤 審核人:{' '}
                                  {users.find((u) => u.id === schedule.reviewed_by)?.name || '主管'}
                                </p>
                                <p>
                                  ⏰ 審核時間:{' '}
                                  {new Date(schedule.reviewed_at).toLocaleString('zh-TW')}
                                </p>
                                {schedule.review_notes && (
                                  <p>💬 審核備註: {schedule.review_notes}</p>
                                )}
                              </>
                            )}
                          </div>
                        </div>

                        {(canReview || canManageApproved || canWithdraw || needsUpperReview) && (
                          <div className="flex flex-col gap-2 ml-4">
                            {needsUpperReview && (
                              <span className="text-xs text-slate-500">需由上一層主管審核</span>
                            )}
                            {canWithdraw && (
                              <button
                                data-testid="schedule-withdraw"
                                onClick={() =>
                                  handleWithdrawSchedule(
                                    schedule.id,
                                    `${schedule.year}年${schedule.month}月`
                                  )
                                }
                                className="px-3 py-1 bg-slate-600 text-white rounded text-sm hover:bg-slate-700 transition"
                              >
                                撤回
                              </button>
                            )}
                            {(canReview || canManageApproved) && (
                              <>
                                {schedule.status === 'APPROVED' ? (
                                  <>
                                    <button
                                      onClick={() => handleEditSchedule(schedule)}
                                      className="px-3 py-1 bg-blue-600 text-white rounded text-sm hover:bg-blue-700 transition"
                                    >
                                      ✏️ 調整
                                    </button>
                                    {canDeleteApproved && (
                                      <button
                                        onClick={() =>
                                          handleDeleteSchedule(
                                            schedule.id,
                                            users.find((u) => u.id === schedule.user_id)?.name ||
                                              '未知',
                                            `${schedule.year}年${schedule.month}月`
                                          )
                                        }
                                        className="px-3 py-1 bg-red-600 text-white rounded text-sm hover:bg-red-700 transition"
                                      >
                                        🗑️ 刪除
                                      </button>
                                    )}
                                  </>
                                ) : (
                                  <>
                                    <button
                                      onClick={() => handleEditSchedule(schedule)}
                                      className="px-3 py-1 bg-blue-600 text-white rounded text-sm hover:bg-blue-700 transition"
                                    >
                                      ✏️ 調整
                                    </button>
                                    <button
                                      data-testid="schedule-approve"
                                      onClick={() => handleApproveSchedule(schedule.id)}
                                      className="px-3 py-1 bg-green-600 text-white rounded text-sm hover:bg-green-700 transition"
                                    >
                                      ✓ 批准
                                    </button>
                                    <button
                                      data-testid="schedule-reject"
                                      onClick={() => openRejectModal('schedule', schedule.id)}
                                      className="px-3 py-1 bg-red-600 text-white rounded text-sm hover:bg-red-700 transition"
                                    >
                                      ✗ 駁回
                                    </button>
                                  </>
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })
            )}
          </div>
        )}

        {/* Leave Tab Content */}
        {activeTab === 'leave' && viewMode === 'list' && (
          <div className="space-y-4">
            {filteredLeaves.length === 0 ? (
              <EmptyState
                icon="📭"
                title="目前沒有假期記錄"
                description="點擊「申請假期」開始使用"
              />
            ) : (
              filteredLeaves.map((leave) => {
                const leaveType = LEAVE_TYPES.find(
                  (t) => t.value === normalizeLeaveType(leave.leave_type)
                );
                const status = STATUS_CONFIG[leave.status as keyof typeof STATUS_CONFIG];
                const isOwn = leave.user_id === currentUser.id;
                const reviewable = canReviewItem(leave.user_id);
                // 只有可審核者（非自己的單，BOSS 例外）才有批准／駁回
                const canApproveThis = reviewable && isPendingLeave(leave.status);
                // 自己的待審單：主管不能自批，改顯示提示
                const needsUpperReview =
                  canApprove && !reviewable && isOwn && isPendingLeave(leave.status);
                // 取消：待審／有衝突／已批准，且（本人或可審核者）
                // 本人的已批准單且結束日已過（休完了）不能自己取消（後端 400）；可審核者仍可
                const endedApproved =
                  leave.status === 'APPROVED' && leave.end_date < toDateString(new Date());
                const canCancelThis =
                  (leave.status === 'PENDING' ||
                    leave.status === 'CONFLICT' ||
                    leave.status === 'APPROVED') &&
                  (reviewable || (isOwn && !endedApproved));

                return (
                  <div
                    key={leave.id}
                    data-testid="leave-card"
                    data-leave-id={leave.id}
                    data-status={leave.status}
                    className="bg-white rounded-lg border border-slate-200 p-4 hover:shadow-md transition"
                  >
                    <div className="flex items-start justify-between">
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-2">
                          <span
                            className={`px-2 py-1 rounded text-xs font-bold ${leaveType?.color || 'bg-stone-100 text-slate-800'}`}
                          >
                            {leaveType?.label || leave.leave_type || '未知假別'}
                          </span>
                          <span className={`px-2 py-1 rounded text-xs font-bold ${status?.color}`}>
                            {status?.label}
                          </span>
                          {(leave.has_conflict === 1 || leave.status === 'CONFLICT') && (
                            <span className="px-2 py-1 rounded text-xs font-bold bg-orange-100 text-orange-800">
                              ⚠️ 與本人另一張假單重疊
                            </span>
                          )}
                        </div>

                        <div className="grid grid-cols-2 gap-4 text-sm">
                          <div>
                            <span className="text-slate-500">申請人:</span>
                            <span className="ml-2 font-bold">{getUserName(leave.user_id)}</span>
                          </div>
                          <div>
                            <span className="text-slate-500">部門:</span>
                            <span className="ml-2 font-bold">
                              {getDeptName(leave.department_id)}
                            </span>
                          </div>
                          <div>
                            <span className="text-slate-500">開始:</span>
                            <span className="ml-2 font-bold">{leave.start_date}</span>
                          </div>
                          <div>
                            <span className="text-slate-500">結束:</span>
                            <span className="ml-2 font-bold">{leave.end_date}</span>
                          </div>
                          <div>
                            <span className="text-slate-500">天數:</span>
                            <span className="ml-2 font-bold">{leave.days} 天</span>
                          </div>
                          {leave.reason && (
                            <div className="col-span-2">
                              <span className="text-slate-500">原因:</span>
                              <span className="ml-2">{leave.reason}</span>
                            </div>
                          )}
                        </div>

                        {leave.conflict_details && (
                          <div className="mt-3 p-3 bg-orange-50 border border-orange-200 rounded text-sm">
                            <p className="font-bold text-orange-800 mb-1">⚠️ 衝突詳情:</p>
                            <p className="text-orange-700">
                              {(() => {
                                try {
                                  const conflicts = JSON.parse(leave.conflict_details);
                                  return conflicts
                                    .map(
                                      (c: any) =>
                                        c.message || `與假期 ${c.start_date} - ${c.end_date} 衝突`
                                    )
                                    .join(', ');
                                } catch (e) {
                                  return leave.conflict_details;
                                }
                              })()}
                            </p>
                          </div>
                        )}

                        {leave.approval_notes && (
                          <div className="mt-3 p-3 bg-slate-50 border border-slate-200 rounded text-sm">
                            <p className="font-bold text-slate-700 mb-1">審核備註:</p>
                            <p className="text-slate-600">{leave.approval_notes}</p>
                          </div>
                        )}
                      </div>

                      <div className="flex flex-col gap-2 ml-4">
                        {canApproveThis && (
                          <>
                            <button
                              data-testid="leave-approve"
                              onClick={() => handleApprove(leave.id, leave.status === 'CONFLICT')}
                              className="px-3 py-1 bg-green-600 text-white rounded text-sm hover:bg-green-700 transition"
                            >
                              ✓ 批准
                            </button>
                            <button
                              data-testid="leave-reject"
                              onClick={() => openRejectModal('leave', leave.id)}
                              className="px-3 py-1 bg-red-600 text-white rounded text-sm hover:bg-red-700 transition"
                            >
                              ✗ 駁回
                            </button>
                          </>
                        )}
                        {needsUpperReview && (
                          <span className="text-xs text-slate-500">需由上一層主管審核</span>
                        )}
                        {canCancelThis && (
                          <button
                            data-testid="leave-cancel"
                            onClick={() => handleCancel(leave.id)}
                            className="px-3 py-1 bg-slate-600 text-white rounded text-sm hover:bg-slate-700 transition"
                          >
                            取消
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        )}

        {activeTab === 'leave' && viewMode === 'calendar' && (
          <div className="bg-white rounded-lg border border-slate-200 p-6">
            <p className="text-center text-slate-500">📅 行事曆視圖開發中...</p>
          </div>
        )}
      </div>

      {/* Apply Modal */}
      {showApplyModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-sm animate-fade-in"
          onClick={() => setShowApplyModal(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white rounded-2xl p-6 max-w-2xl w-full max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-2xl font-bold mb-6 text-slate-800">申請假期</h2>

            <div className="space-y-4">
              {/* Leave Type */}
              <div>
                <label className="block text-sm font-bold text-slate-700 mb-2">假別</label>
                <select
                  value={applyForm.leave_type}
                  onChange={(e) => setApplyForm({ ...applyForm, leave_type: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                >
                  {LEAVE_TYPES.map((type) => (
                    <option key={type.value} value={type.value}>
                      {type.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Start Date */}
              <div>
                <label className="block text-sm font-bold text-slate-700 mb-2">開始日期</label>
                <input
                  type="date"
                  value={applyForm.start_date}
                  onChange={(e) => {
                    const newStart = e.target.value;
                    // 起始日改到比結束日晚時，清空結束日
                    const newEnd =
                      applyForm.end_date && newStart > applyForm.end_date ? '' : applyForm.end_date;
                    setApplyForm({
                      ...applyForm,
                      start_date: newStart,
                      end_date: newEnd,
                      days: calculateDays(newStart, newEnd),
                    });
                  }}
                  min={toDateString(new Date())}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                />
              </div>

              {/* End Date */}
              <div>
                <label className="block text-sm font-bold text-slate-700 mb-2">結束日期</label>
                <input
                  type="date"
                  value={applyForm.end_date}
                  onChange={(e) => {
                    const newEnd = e.target.value;
                    setApplyForm({
                      ...applyForm,
                      end_date: newEnd,
                      days: calculateDays(applyForm.start_date, newEnd),
                    });
                  }}
                  min={applyForm.start_date || toDateString(new Date())}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                />
              </div>

              {/* Days */}
              <div>
                <label className="block text-sm font-bold text-slate-700 mb-2">天數</label>
                <input
                  type="number"
                  value={applyForm.days}
                  readOnly
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-slate-100 text-slate-600 cursor-not-allowed"
                />
                <p className="text-xs text-slate-500 mt-1">依開始、結束日期自動計算</p>
              </div>

              {/* Reason */}
              <div>
                <label className="block text-sm font-bold text-slate-700 mb-2">請假原因</label>
                <textarea
                  value={applyForm.reason}
                  onChange={(e) => setApplyForm({ ...applyForm, reason: e.target.value })}
                  rows={3}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                  placeholder="請簡述請假原因..."
                />
              </div>
            </div>

            {/* Actions */}
            <div className="flex gap-3 mt-6">
              <button
                onClick={handleApplyLeave}
                disabled={submitting}
                data-testid="leave-apply-submit"
                className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-bold disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed"
              >
                {submitting ? '送出中...' : '提交申請'}
              </button>
              <button
                onClick={() => setShowApplyModal(false)}
                className="px-4 py-2 bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300 transition font-bold"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Rules Modal */}
      {showRulesModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-sm animate-fade-in"
          onClick={() => setShowRulesModal(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white rounded-2xl p-6 max-w-2xl w-full max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-2xl font-bold mb-6 text-slate-800">部門排班規則設定</h2>

            <div className="space-y-6">
              {/* Max Days Per Month */}
              <div>
                <label className="block text-sm font-bold text-slate-700 mb-2">
                  每月最多休息天數
                </label>
                <input
                  type="number"
                  value={rulesForm.max_days_per_month}
                  onChange={(e) =>
                    setRulesForm({
                      ...rulesForm,
                      max_days_per_month: parseInt(e.target.value) || 1,
                    })
                  }
                  min="1"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                />
                <p className="text-xs text-slate-500 mt-1">員工每月最多可以選擇多少天休息</p>
              </div>

              {/* Submission Deadline */}
              <div>
                <label className="block text-sm font-bold text-slate-700 mb-2">提交截止日期</label>
                <input
                  type="number"
                  value={rulesForm.submission_deadline}
                  onChange={(e) =>
                    setRulesForm({
                      ...rulesForm,
                      submission_deadline: parseInt(e.target.value) || 1,
                    })
                  }
                  min="1"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                />
                <p className="text-xs text-slate-500 mt-1">
                  每月幾號前必須提交排班（例如：3 表示每月3號前）
                </p>
              </div>

              {/* Min On Duty Staff */}
              <div>
                <label className="block text-sm font-bold text-slate-700 mb-2">最少在職人數</label>
                <input
                  type="number"
                  value={rulesForm.min_on_duty_staff}
                  onChange={(e) =>
                    setRulesForm({
                      ...rulesForm,
                      min_on_duty_staff: parseInt(e.target.value) || 1,
                    })
                  }
                  min="1"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                />
                <p className="text-xs text-slate-500 mt-1">部門每天必須保持的最少在職人數</p>
              </div>

              {/* Info Box */}
              <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
                <p className="text-sm text-blue-800">
                  <span className="font-bold">💡 提示：</span>
                  這些規則將應用於整個部門的排班管理。修改後將立即生效。
                </p>
              </div>
            </div>

            {/* Actions */}
            <div className="flex gap-3 mt-6">
              <button
                onClick={handleSaveScheduleRules}
                className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-bold"
              >
                保存規則
              </button>
              <button
                onClick={() => setShowRulesModal(false)}
                className="px-4 py-2 bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300 transition font-bold"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Schedule Modal */}
      {showScheduleModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-sm animate-fade-in"
          onClick={() => setShowScheduleModal(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white rounded-2xl p-6 max-w-4xl w-full max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-2xl font-bold mb-6 text-slate-800">提交月度排班</h2>

            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 mb-6">
              <p className="text-sm text-blue-800">
                <span className="font-bold">📅 說明：</span>
                請選擇 {scheduleForm.year} 年 {scheduleForm.month} 月要休息的日期。已選擇{' '}
                {scheduleForm.selectedDays.length} 天，最多可選 {scheduleForm.maxDays} 天。
              </p>
            </div>

            {/* Month Selector */}
            <div className="flex items-center justify-between mb-4 bg-slate-50 border border-slate-200 rounded-lg p-3">
              <button
                onClick={() => changeScheduleMonth('prev')}
                className="px-3 py-2 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition text-sm font-bold text-slate-700"
              >
                ← 上個月
              </button>
              <div className="text-center">
                <p className="text-lg font-bold text-slate-800">
                  {scheduleForm.year} 年 {scheduleForm.month} 月
                </p>
                <p className="text-xs text-slate-500 mt-1">可選擇：當月至未來 3 個月</p>
              </div>
              <button
                onClick={() => changeScheduleMonth('next')}
                className="px-3 py-2 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 transition text-sm font-bold text-slate-700"
              >
                下個月 →
              </button>
            </div>

            {/* Calendar */}
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-center mb-4">
                <h3 className="text-lg font-bold text-slate-800">
                  {scheduleForm.year} 年 {scheduleForm.month} 月
                </h3>
              </div>

              {/* Weekday headers */}
              <div className="grid grid-cols-7 gap-2 mb-2">
                {['日', '一', '二', '三', '四', '五', '六'].map((day) => (
                  <div key={day} className="text-center font-bold text-slate-600 py-2">
                    {day}
                  </div>
                ))}
              </div>

              {/* Calendar days */}
              <div className="grid grid-cols-7 gap-2">
                {(() => {
                  const daysInMonth = getDaysInMonth(scheduleForm.year, scheduleForm.month);
                  const firstDay = getFirstDayOfMonth(scheduleForm.year, scheduleForm.month);
                  const days = [];

                  // Empty cells for days before month starts
                  for (let i = 0; i < firstDay; i++) {
                    days.push(<div key={`empty-${i}`} className="aspect-square" />);
                  }

                  // Days of the month
                  for (let day = 1; day <= daysInMonth; day++) {
                    const isSelected = scheduleForm.selectedDays.includes(day);
                    const isWeekend =
                      (firstDay + day - 1) % 7 === 0 || (firstDay + day - 1) % 7 === 6;

                    days.push(
                      <button
                        key={day}
                        onClick={() => toggleScheduleDay(day)}
                        className={`aspect-square rounded-lg font-bold transition ${
                          isSelected
                            ? 'bg-blue-600 text-white hover:bg-blue-700'
                            : isWeekend
                              ? 'bg-slate-100 text-slate-400 hover:bg-blue-100 hover:text-blue-600'
                              : 'bg-white border border-slate-300 text-slate-700 hover:bg-blue-50 hover:border-blue-300'
                        }`}
                      >
                        {day}
                      </button>
                    );
                  }

                  return days;
                })()}
              </div>

              {/* Selected days summary */}
              {scheduleForm.selectedDays.length > 0 && (
                <div className="mt-4 p-3 bg-slate-50 border border-slate-200 rounded-lg">
                  <p className="text-sm font-bold text-slate-700 mb-2">已選擇的休息日：</p>
                  <div className="flex flex-wrap gap-2">
                    {scheduleForm.selectedDays
                      .sort((a, b) => a - b)
                      .map((day) => (
                        <span
                          key={day}
                          className="px-3 py-1 bg-blue-100 text-blue-800 rounded-full text-sm font-bold"
                        >
                          {scheduleForm.month}/{day}
                        </span>
                      ))}
                  </div>
                </div>
              )}
            </div>

            {/* Actions */}
            <div className="flex gap-3 mt-6">
              <button
                onClick={handleSubmitSchedule}
                disabled={scheduleForm.selectedDays.length === 0 || submitting}
                className={`flex-1 px-4 py-2 rounded-lg transition font-bold ${
                  scheduleForm.selectedDays.length === 0 || submitting
                    ? 'bg-slate-300 text-slate-500 cursor-not-allowed'
                    : 'bg-blue-600 text-white hover:bg-blue-700'
                }`}
              >
                提交排班 ({scheduleForm.selectedDays.length}/{scheduleForm.maxDays} 天)
              </button>
              <button
                onClick={() => setShowScheduleModal(false)}
                className="px-4 py-2 bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300 transition font-bold"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reject Modal（請假與排假共用） */}
      {rejectTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-sm animate-fade-in"
          onClick={closeRejectModal}
          role="dialog"
          aria-modal="true"
          data-testid="reject-modal"
        >
          <div
            className="bg-white rounded-2xl p-6 max-w-md w-full max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-2xl font-bold mb-4 text-slate-800">
              {rejectTarget.kind === 'leave' ? '駁回假期申請' : '駁回排假申請'}
            </h2>
            <label className="block text-sm font-bold text-slate-700 mb-2">駁回原因（必填）</label>
            <textarea
              value={rejectNotes}
              onChange={(e) => setRejectNotes(e.target.value)}
              rows={3}
              autoFocus
              data-testid="reject-notes"
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              placeholder="請輸入駁回原因..."
            />
            <div className="flex gap-3 mt-6">
              <button
                onClick={handleConfirmReject}
                disabled={!rejectNotes.trim() || submitting}
                data-testid="reject-confirm"
                className="flex-1 px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition font-bold disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed"
              >
                確定駁回
              </button>
              <button
                onClick={closeRejectModal}
                className="px-4 py-2 bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300 transition font-bold"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Schedule Modal */}
      {showEditScheduleModal && editingSchedule && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-sm animate-fade-in"
          onClick={() => setShowEditScheduleModal(false)}
          role="dialog"
          aria-modal="true"
        >
          <div
            className="bg-white rounded-2xl p-6 max-w-4xl w-full max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-2xl font-bold mb-6 text-slate-800">調整排班</h2>

            <div className="bg-orange-50 border border-orange-200 rounded-lg p-4 mb-6">
              <p className="text-sm text-orange-800">
                <span className="font-bold">⚠️ 主管調整：</span>
                調整 {users.find((u) => u.id === editingSchedule.user_id)?.name} 的{' '}
                {editingSchedule.year} 年 {editingSchedule.month} 月排班。 調整後將重新檢查衝突。
              </p>
            </div>

            {/* Calendar */}
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <div className="text-center mb-4">
                <h3 className="text-lg font-bold text-slate-800">
                  {editingSchedule.year} 年 {editingSchedule.month} 月
                </h3>
              </div>

              {/* Weekday headers */}
              <div className="grid grid-cols-7 gap-2 mb-2">
                {['日', '一', '二', '三', '四', '五', '六'].map((day) => (
                  <div key={day} className="text-center font-bold text-slate-600 py-2">
                    {day}
                  </div>
                ))}
              </div>

              {/* Calendar days */}
              <div className="grid grid-cols-7 gap-2">
                {(() => {
                  const daysInMonth = getDaysInMonth(editingSchedule.year, editingSchedule.month);
                  const firstDay = getFirstDayOfMonth(editingSchedule.year, editingSchedule.month);
                  const days = [];

                  // Empty cells
                  for (let i = 0; i < firstDay; i++) {
                    days.push(<div key={`empty-${i}`} className="aspect-square" />);
                  }

                  // Days
                  for (let day = 1; day <= daysInMonth; day++) {
                    const isSelected = editSelectedDays.includes(day);
                    const isWeekend =
                      (firstDay + day - 1) % 7 === 0 || (firstDay + day - 1) % 7 === 6;

                    days.push(
                      <button
                        key={day}
                        onClick={() => toggleEditDay(day)}
                        className={`aspect-square rounded-lg font-bold transition ${
                          isSelected
                            ? 'bg-blue-600 text-white hover:bg-blue-700'
                            : isWeekend
                              ? 'bg-slate-100 text-slate-400 hover:bg-blue-100 hover:text-blue-600'
                              : 'bg-white border border-slate-300 text-slate-700 hover:bg-blue-50 hover:border-blue-300'
                        }`}
                      >
                        {day}
                      </button>
                    );
                  }

                  return days;
                })()}
              </div>

              {/* Selected days summary */}
              {editSelectedDays.length > 0 && (
                <div className="mt-4 p-3 bg-slate-50 border border-slate-200 rounded-lg">
                  <p className="text-sm font-bold text-slate-700 mb-2">已選擇的休息日：</p>
                  <div className="flex flex-wrap gap-2">
                    {editSelectedDays
                      .sort((a, b) => a - b)
                      .map((day) => (
                        <span
                          key={day}
                          className="px-3 py-1 bg-blue-100 text-blue-800 rounded-full text-sm font-bold"
                        >
                          {editingSchedule.month}/{day}
                        </span>
                      ))}
                  </div>
                </div>
              )}
            </div>

            {/* Actions */}
            <div className="flex gap-3 mt-6">
              <button
                onClick={handleSaveEditedSchedule}
                disabled={editSelectedDays.length === 0}
                className={`flex-1 px-4 py-2 rounded-lg transition font-bold ${
                  editSelectedDays.length === 0
                    ? 'bg-slate-300 text-slate-500 cursor-not-allowed'
                    : 'bg-blue-600 text-white hover:bg-blue-700'
                }`}
              >
                保存調整 ({editSelectedDays.length} 天)
              </button>
              <button
                onClick={() => {
                  setShowEditScheduleModal(false);
                  setEditingSchedule(null);
                  setEditSelectedDays([]);
                }}
                className="px-4 py-2 bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300 transition font-bold"
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
