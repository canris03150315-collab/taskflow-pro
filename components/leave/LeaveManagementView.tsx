import React, { useState, useMemo, useEffect, useRef } from 'react';
import { User, Role, DepartmentDef, hasPermission } from '../../types';
import { api } from '../../services/api';
import { useToast } from '../Toast';
import { showSuccess, showError, showWarning, showConfirm } from '../../utils/dialogService';
import {
  LeaveRequest,
  LEAVE_TYPES,
  normalizeLeaveType,
  getReviewScope,
  isPendingLeave,
} from './leaveModel';
import { LeaveListView } from './views/LeaveListView';
import { ScheduleCalendarView } from './views/ScheduleCalendarView';
import { ScheduleListView } from './views/ScheduleListView';
import { ApplyLeaveModal } from './modals/ApplyLeaveModal';
import { RulesModal } from './modals/RulesModal';
import { SubmitScheduleModal } from './modals/SubmitScheduleModal';
import { EditScheduleModal } from './modals/EditScheduleModal';
import { RejectModal } from './modals/RejectModal';

interface LeaveManagementViewProps {
  currentUser: User;
  users: User[];
  departments: DepartmentDef[];
  leaves: LeaveRequest[];
  onRefresh: () => void;
}

export function LeaveManagementView({
  currentUser,
  users,
  departments,
  leaves,
  onRefresh,
}: LeaveManagementViewProps) {
  const toast = useToast();

  const reviewScope = getReviewScope(currentUser);
  const canApprove = reviewScope !== 'NONE';
  // 可審核這個人的單：有審核範圍，且不是自己的單（BOSS 上面沒有人，例外）
  // 部門為空的 DEPT 範圍審核者（後端一律 403）不能審任何人
  const canReviewItem = (ownerId: string) =>
    canApprove &&
    (reviewScope !== 'DEPT' || !!currentUser.department) &&
    (ownerId !== currentUser.id || currentUser.role === 'BOSS');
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
          <ScheduleCalendarView
            users={users}
            canApprove={canApprove}
            canManageRules={canManageRules}
            selectedDepartment={selectedDepartment}
            selectedMonth={selectedMonth}
            setSelectedMonth={setSelectedMonth}
            showFullCalendar={showFullCalendar}
            setShowFullCalendar={setShowFullCalendar}
            rulesForm={rulesForm}
            setShowRulesModal={setShowRulesModal}
            loadScheduleRules={loadScheduleRules}
            getUsersOnDuty={getUsersOnDuty}
            getUsersOffDuty={getUsersOffDuty}
            dailyStats={dailyStats}
          />
        )}

        {/* Schedule List View */}
        {activeTab === 'schedule' && scheduleViewMode === 'list' && (
          <ScheduleListView
            currentUser={currentUser}
            users={users}
            departments={departments}
            schedules={schedules}
            loading={loading}
            canApprove={canApprove}
            canManageRules={canManageRules}
            selectedDepartment={selectedDepartment}
            rulesForm={rulesForm}
            canReviewItem={canReviewItem}
            setShowRulesModal={setShowRulesModal}
            setShowScheduleModal={setShowScheduleModal}
            loadScheduleRules={loadScheduleRules}
            handleWithdrawSchedule={handleWithdrawSchedule}
            handleEditSchedule={handleEditSchedule}
            handleDeleteSchedule={handleDeleteSchedule}
            handleApproveSchedule={handleApproveSchedule}
            openRejectModal={openRejectModal}
          />
        )}

        {/* Leave Tab Content */}
        {activeTab === 'leave' && viewMode === 'list' && (
          <LeaveListView
            currentUser={currentUser}
            filteredLeaves={filteredLeaves}
            canApprove={canApprove}
            canReviewItem={canReviewItem}
            getUserName={getUserName}
            getDeptName={getDeptName}
            handleApprove={handleApprove}
            openRejectModal={openRejectModal}
            handleCancel={handleCancel}
          />
        )}

        {activeTab === 'leave' && viewMode === 'calendar' && (
          <div className="bg-white rounded-lg border border-slate-200 p-6">
            <p className="text-center text-slate-500">📅 行事曆視圖開發中...</p>
          </div>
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

      {/* Reject Modal（請假與排假共用） */}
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
