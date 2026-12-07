import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  User,
  Task,
  Report,
  FinanceRecord,
  PerformanceReview,
  DepartmentDef,
  Role,
} from '../types';
import { api } from '../services/api';
import { useToast } from './Toast';
import { flattenDepartments, getDepartmentFullPath } from '../utils/departmentUtils';
import { ManualAttendanceModal } from './ManualAttendanceModal';
import { AttendanceSection, AttendanceSubTab } from './attendance/AttendanceSection';
import {
  DATE_PRESETS,
  DatePresetKey,
  datePresetRange,
  exportButtonLabel,
} from './attendance/attendanceModel';

declare global {
  interface Window {
    XLSX: any;
  }
}

interface DepartmentDataViewProps {
  currentUser: User;
  users: User[];
  departments: DepartmentDef[];
  tasks: Task[];
  reports: Report[];
  financeRecords: FinanceRecord[];
}

export const DepartmentDataView: React.FC<DepartmentDataViewProps> = ({
  currentUser,
  users,
  departments,
  tasks,
  reports,
  financeRecords,
}) => {
  const toast = useToast();
  const isBossRole = currentUser.role === Role.BOSS || currentUser.role === Role.MANAGER;
  const [activeTab, setActiveTab] = useState<
    'ATTENDANCE' | 'REPORTS' | 'TASKS' | 'PERFORMANCE' | 'FINANCE'
  >('ATTENDANCE');
  const [filterDept, setFilterDept] = useState<string>(isBossRole ? 'ALL' : currentUser.department);
  const [startDate, setStartDate] = useState(() => {
    const d = new Date();
    // 考慮時區補償，確保獲取當地日期
    const localDate = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
    localDate.setDate(localDate.getDate() - 30);
    return localDate.toISOString().split('T')[0];
  });
  const [endDate, setEndDate] = useState(() => {
    const d = new Date();
    // 考慮時區補償，確保獲取當地日期
    const localDate = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
    return localDate.toISOString().split('T')[0];
  });

  // Data State
  const [performanceData, setPerformanceData] = useState<PerformanceReview[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isManualAttendanceModalOpen, setIsManualAttendanceModalOpen] = useState(false);
  // 出勤分頁：子分頁（員工只有明細）、補登新增後通知子元件重抓、匯出列的取得函式（由明細元件登記）
  const [attSubTab, setAttSubTab] = useState<AttendanceSubTab>(
    currentUser.role === Role.EMPLOYEE ? 'detail' : 'today'
  );
  const [attReloadKey, setAttReloadKey] = useState(0);
  const [attExportInfo, setAttExportInfo] = useState<{ count: number; filtered: boolean } | null>(
    null
  );
  const attExportRef = useRef<(() => Record<string, string | number>[]) | null>(null);

  const isBoss = currentUser.role === Role.BOSS || currentUser.role === Role.MANAGER;
  const isAtt = activeTab === 'ATTENDANCE';
  const hideDates = isAtt && attSubTab === 'today';
  // 日期快選（營業日 UTC+8）：點了直接套用起訖日，明細自動重查
  const applyPreset = (key: DatePresetKey) => {
    const r = datePresetRange(key);
    setStartDate(r.from);
    setEndDate(r.to);
  };
  const canManualAttendance =
    currentUser.role === Role.BOSS ||
    currentUser.role === Role.MANAGER ||
    currentUser.role === Role.SUPERVISOR;

  // Initialize Data
  useEffect(() => {
    const fetchAsyncData = async () => {
      setIsLoading(true);
      try {
        const reviews = await api.performance.getReviews(startDate.slice(0, 7)); // Initial load for current month
        setPerformanceData(reviews);
      } catch (e) {
        console.error('載入績效資料錯誤:', e);
      } finally {
        setIsLoading(false);
      }
    };
    fetchAsyncData();
  }, [startDate]); // Refetch if month changes for performance reviews (simplified logic)

  // 整天補登新增成功：通知今日總覽／明細重抓
  const handleManualAttendanceSuccess = () => {
    setAttReloadKey((k) => k + 1);
  };

  // --- Helpers ---
  const getDeptName = (id: string) => getDepartmentFullPath(id, departments);
  const flatDepts = useMemo(() => flattenDepartments(departments), [departments]);
  const getUserName = (id?: string) => users.find((u) => u.id === id)?.name || 'Unknown';
  const getUserDept = (userId: string) => {
    const u = users.find((user) => user.id === userId);
    return u ? u.department : '';
  };

  // --- Filter Logic ---
  const filteredUsers = useMemo(() => {
    if (filterDept === 'ALL') return users;
    return users.filter((u) => u.department === filterDept);
  }, [users, filterDept]);

  const targetUserIds = filteredUsers.map((u) => u.id);

  const filterByDate = (dateStr: string) => {
    const d = dateStr.split('T')[0];
    return d >= startDate && d <= endDate;
  };

  // 2. Reports Data
  const displayReports = reports
    .filter((r) => targetUserIds.includes(r.userId) && filterByDate(r.createdAt))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  // 3. Tasks Data
  const displayTasks = tasks
    .filter(
      (t) =>
        (targetUserIds.includes(t.assignedToUserId || '') ||
          targetUserIds.includes(t.acceptedByUserId || '')) &&
        filterByDate(t.createdAt.split('T')[0])
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  // 4. Performance Data (Roughly filter by period matching start date month)
  const displayPerformance = performanceData.filter((r) => targetUserIds.includes(r.targetUserId));

  // 5. Finance Data
  const displayFinance = financeRecords
    .filter((r) => {
      // Dept Scope: match filtered dept
      if (r.scope === 'DEPARTMENT' && r.departmentId === filterDept) return filterByDate(r.date);
      // Personal Scope: match owner in filtered users
      if (r.scope === 'PERSONAL' && r.ownerId && targetUserIds.includes(r.ownerId))
        return filterByDate(r.date);
      return false;
    })
    .sort((a, b) => b.date.localeCompare(a.date));

  // --- Export Function ---
  const handleExport = () => {
    if (!window.XLSX) {
      toast.warning('Excel 匯出模組尚未載入，請稍後再試');
      return;
    }

    let data: any[] = [];
    const filename = `export_${activeTab.toLowerCase()}_${startDate}_${endDate}.xlsx`;

    switch (activeTab) {
      case 'ATTENDANCE':
        // 匯出「紀錄明細」目前畫面上的列（一人一天一列、含篩選）
        data = attExportRef.current ? attExportRef.current() : [];
        break;
      case 'REPORTS':
        data = displayReports.map((r) => ({
          日期: r.createdAt,
          姓名: getUserName(r.userId),
          部門: getDeptName(getUserDept(r.userId)),
          充值金額: r.content.depositAmount,
          提現金額: r.content.withdrawalAmount,
          淨入盈虧: r.content.netIncome,
          LINE導入: r.content.lineLeads,
          註冊人數: r.content.registrations,
          首充人數: r.content.firstDeposits,
          備註: r.content.notes,
        }));
        break;
      case 'TASKS':
        data = displayTasks.map((t) => ({
          建立日期: t.createdAt.split('T')[0],
          任務標題: t.title,
          優先級: t.urgency,
          狀態: t.status,
          進度: `${t.progress}%`,
          負責人: getUserName(t.assignedToUserId || t.acceptedByUserId),
          建立者: getUserName(t.createdBy),
          截止期限: t.deadline?.replace('T', ' ') || '無',
        }));
        break;
      case 'PERFORMANCE':
        data = displayPerformance.map((r) => ({
          考核月份: r.period,
          姓名: getUserName(r.targetUserId),
          部門: getDeptName(getUserDept(r.targetUserId)),
          總分: r.totalScore,
          評級: r.grade,
          任務達成率: `${r.metrics.taskCompletionRate}%`,
          SOP執行率: `${r.metrics.sopCompletionRate}%`,
          出勤率: `${r.metrics.attendanceRate}%`,
          主管評語: r.managerComment,
        }));
        break;
      case 'FINANCE':
        data = displayFinance.map((r) => ({
          日期: r.date,
          類別: r.category,
          收支類型: r.type === 'INCOME' ? '收入/撥款' : '支出',
          金額: r.amount,
          說明: r.description,
          歸屬: r.scope === 'DEPARTMENT' ? '部門公費' : `個人 (${getUserName(r.ownerId)})`,
          經手人: getUserName(r.recordedBy),
          狀態: r.status,
        }));
        break;
    }

    if (data.length === 0) {
      toast.warning('目前沒有資料可匯出');
      return;
    }

    try {
      const ws = window.XLSX.utils.json_to_sheet(data);
      const wb = window.XLSX.utils.book_new();
      window.XLSX.utils.book_append_sheet(wb, ws, 'Data');
      window.XLSX.writeFile(wb, filename);
      toast.success(`已成功匯出 ${data.length} 筆資料至 ${filename}`);
    } catch (error) {
      console.error('Excel 匯出錯誤:', error);
      toast.error('Excel 匯出失敗，請稍後再試');
    }
  };

  return (
    <div
      className={`max-w-7xl mx-auto pb-20 animate-fade-in ${isAtt ? 'space-y-2 md:space-y-4' : 'space-y-6'}`}
    >
      {/* Header（出勤分頁在手機寬度壓縮：拿掉副標、兩顆鈕縮小同一列；其他分頁不變） */}
      <div
        className={`flex justify-between border-b border-slate-200 ${
          isAtt
            ? 'flex-row flex-wrap md:flex-nowrap items-center md:items-end gap-2 md:gap-4 pb-2 md:pb-4'
            : 'flex-col md:flex-row items-end gap-4 pb-4'
        }`}
      >
        <div className={isAtt ? 'md:w-auto' : 'w-full md:w-auto'}>
          <h2
            className={`font-black text-slate-800 tracking-tight flex items-center gap-2 ${
              isAtt ? 'text-lg md:text-2xl' : 'text-2xl'
            }`}
          >
            <span>📥</span> 部門數據中心
          </h2>
          <p className={`text-sm text-slate-500 font-bold mt-1 ${isAtt ? 'hidden md:block' : ''}`}>
            匯出部門各項營運數據與報表
          </p>
        </div>
        <div className={`flex ${isAtt ? 'gap-2 md:gap-3' : 'gap-3'}`}>
          {canManualAttendance && (
            <button
              data-testid="att-manual-open"
              onClick={() => setIsManualAttendanceModalOpen(true)}
              className={
                isAtt
                  ? 'min-h-[44px] bg-white hover:bg-blue-50 text-blue-700 border border-blue-600 px-3 md:px-6 py-2 md:py-2.5 text-sm md:text-base rounded-lg font-bold transition flex items-center justify-center gap-2'
                  : 'w-full md:w-auto bg-blue-600 hover:bg-blue-700 text-white px-6 py-2.5 rounded-lg font-bold shadow-lg shadow-blue-200 transition transform hover:-translate-y-0.5 flex items-center justify-center gap-2'
              }
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M12 6v6m0 0v6m0-6h6m-6 0H6"
                ></path>
              </svg>
              {isAtt ? '補登整天紀錄' : '補登打卡'}
            </button>
          )}
          {/* 出勤的今日總覽沒有東西可匯（匯出的是紀錄明細），所以只在今日總覽隱藏 */}
          {!hideDates && (
            <button
              data-testid={isAtt ? 'att-export' : undefined}
              onClick={handleExport}
              className={`bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold transition flex items-center justify-center gap-2 ${
                isAtt
                  ? 'min-h-[44px] px-3 md:px-6 py-2 md:py-2.5 text-sm md:text-base'
                  : 'w-full md:w-auto px-6 py-2.5 shadow-lg shadow-emerald-200 transform hover:-translate-y-0.5'
              }`}
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
                ></path>
              </svg>
              {isAtt && attExportInfo
                ? exportButtonLabel(attExportInfo.count, attExportInfo.filtered)
                : '匯出 Excel 報表'}
            </button>
          )}
        </div>
      </div>

      {/* Filters - Stack on mobile, Row on Desktop */}
      <div
        className={`bg-white rounded-xl border border-slate-200 shadow-sm flex flex-col md:flex-row items-start md:items-center ${
          isAtt ? 'p-2 md:p-4 gap-2 md:gap-4 md:flex-wrap' : 'p-4 gap-4'
        }`}
      >
        <div
          className={`flex flex-col sm:flex-row items-start sm:items-center gap-2 w-full md:w-auto ${hideDates ? 'hidden' : ''}`}
        >
          <span className="text-xs font-bold text-slate-500 uppercase whitespace-nowrap">
            日期範圍
          </span>
          <div className="flex gap-2 w-full sm:w-auto">
            <input
              type="date"
              value={startDate}
              data-testid={activeTab === 'ATTENDANCE' ? 'att-date-from' : undefined}
              onChange={(e) => setStartDate(e.target.value)}
              className="flex-1 px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-sm font-bold text-slate-700 outline-none"
            />
            <span className="text-slate-400 self-center">~</span>
            <input
              type="date"
              value={endDate}
              data-testid={activeTab === 'ATTENDANCE' ? 'att-date-to' : undefined}
              onChange={(e) => setEndDate(e.target.value)}
              className="flex-1 px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-sm font-bold text-slate-700 outline-none"
            />
          </div>
        </div>

        {/* C3a 日期快選：手機緊接在日期下方；桌面獨立一列放在最後 */}
        {isAtt && !hideDates && (
          <div
            role="group"
            aria-label="日期快選"
            className="w-full flex flex-wrap gap-2 md:order-last"
          >
            {DATE_PRESETS.map((p) => {
              const r = datePresetRange(p.key);
              const on = r.from === startDate && r.to === endDate;
              return (
                <button
                  key={p.key}
                  type="button"
                  data-testid={`att-preset-${p.key}`}
                  aria-pressed={on}
                  onClick={() => applyPreset(p.key)}
                  className={`min-h-[44px] px-3 rounded-lg border text-sm font-bold transition ${
                    on
                      ? 'border-blue-600 bg-blue-50 text-blue-700'
                      : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        )}

        <div
          className={`w-full h-px bg-slate-200 md:w-px md:h-6 ${hideDates ? 'hidden' : ''}`}
        ></div>

        <div
          className={`flex items-start sm:items-center gap-2 w-full md:w-auto ${
            isAtt ? 'flex-row items-center' : 'flex-col sm:flex-row'
          }`}
        >
          <span className="text-xs font-bold text-slate-500 uppercase whitespace-nowrap">部門</span>
          {isBoss ? (
            <select
              value={filterDept}
              data-testid={activeTab === 'ATTENDANCE' ? 'att-dept-filter' : undefined}
              onChange={(e) => setFilterDept(e.target.value)}
              className="w-full sm:w-auto px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="ALL">🏢 全公司</option>
              {flatDepts.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.fullPath}
                </option>
              ))}
            </select>
          ) : (
            <div className="w-full sm:w-auto px-3 py-1.5 bg-slate-100 border border-slate-200 rounded-lg text-sm font-bold text-slate-500 cursor-not-allowed">
              {getDeptName(currentUser.department)}
            </div>
          )}
        </div>
      </div>

      {/* Tabs - Scrollable on mobile */}
      {/* TODO: migrate emoji icons to an icon component map (e.g. lucide-react) for consistent styling */}
      <div className="flex border-b border-slate-200 overflow-x-auto no-scrollbar pb-1">
        {[
          { id: 'ATTENDANCE', label: '出勤打卡', icon: '⏰' },
          { id: 'REPORTS', label: '工作報表', icon: '📝' },
          { id: 'TASKS', label: '任務概況', icon: '📋' },
          { id: 'FINANCE', label: '公費收支', icon: '💰' },
          { id: 'PERFORMANCE', label: '績效考核', icon: '🏆' },
        ].map((tab) => (
          <button
            key={tab.id}
            data-testid={tab.id === 'ATTENDANCE' ? 'att-tab' : undefined}
            onClick={() => setActiveTab(tab.id as any)}
            className={`flex-shrink-0 px-6 py-3 text-sm font-bold flex items-center gap-2 transition whitespace-nowrap border-b-2 ${activeTab === tab.id ? 'border-blue-600 text-blue-600 bg-blue-50/50' : 'border-transparent text-slate-500 hover:text-slate-700 hover:bg-slate-50'}`}
          >
            <span>{tab.icon}</span> {tab.label}
          </button>
        ))}
      </div>

      {/* Content Area */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-sm min-h-[400px]">
        {activeTab === 'ATTENDANCE' && (
          <AttendanceSection
            currentUser={currentUser}
            departments={departments}
            subTab={attSubTab}
            onSubTabChange={setAttSubTab}
            filterDept={filterDept}
            startDate={startDate}
            endDate={endDate}
            reloadKey={attReloadKey}
            getDeptName={getDeptName}
            exportRef={attExportRef}
            onExportInfo={setAttExportInfo}
          />
        )}
        {isLoading && activeTab !== 'ATTENDANCE' && (
          <div className="p-10 text-center text-slate-400">數據載入中...</div>
        )}

        {!isLoading && activeTab !== 'ATTENDANCE' && (
          <>
            {/* Desktop View: Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-500 uppercase whitespace-nowrap">
                  {activeTab === 'REPORTS' && (
                    <tr>
                      <th className="p-4">日期</th>
                      <th className="p-4">姓名</th>
                      <th className="p-4 text-right">充值</th>
                      <th className="p-4 text-right">提現</th>
                      <th className="p-4 text-right">淨入</th>
                      <th className="p-4 text-right">註冊</th>
                      <th className="p-4">備註</th>
                    </tr>
                  )}
                  {activeTab === 'TASKS' && (
                    <tr>
                      <th className="p-4">建立日期</th>
                      <th className="p-4">標題</th>
                      <th className="p-4">負責人</th>
                      <th className="p-4">優先級</th>
                      <th className="p-4">進度</th>
                      <th className="p-4">狀態</th>
                    </tr>
                  )}
                  {activeTab === 'FINANCE' && (
                    <tr>
                      <th className="p-4">日期</th>
                      <th className="p-4">類別</th>
                      <th className="p-4">說明</th>
                      <th className="p-4">歸屬</th>
                      <th className="p-4 text-right">金額</th>
                      <th className="p-4">狀態</th>
                    </tr>
                  )}
                  {activeTab === 'PERFORMANCE' && (
                    <tr>
                      <th className="p-4">月份</th>
                      <th className="p-4">姓名</th>
                      <th className="p-4">部門</th>
                      <th className="p-4">總分</th>
                      <th className="p-4">評級</th>
                      <th className="p-4">狀態</th>
                    </tr>
                  )}
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {activeTab === 'REPORTS' &&
                    displayReports.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50">
                        <td className="p-4 text-slate-500">{r.createdAt}</td>
                        <td className="p-4 font-bold text-slate-700">{getUserName(r.userId)}</td>
                        <td className="p-4 text-right font-mono text-slate-600">
                          {(r.content.depositAmount ?? 0).toLocaleString()}
                        </td>
                        <td className="p-4 text-right font-mono text-red-400">
                          {(r.content.withdrawalAmount ?? 0).toLocaleString()}
                        </td>
                        <td
                          className={`p-4 text-right font-mono font-bold ${(r.content.netIncome ?? 0) >= 0 ? 'text-emerald-600' : 'text-red-600'}`}
                        >
                          {(r.content.netIncome ?? 0).toLocaleString()}
                        </td>
                        <td className="p-4 text-right">{r.content.registrations}</td>
                        <td className="p-4 text-xs text-slate-500 max-w-xs truncate">
                          {r.content.notes}
                        </td>
                      </tr>
                    ))}
                  {activeTab === 'TASKS' &&
                    displayTasks.map((t) => (
                      <tr key={t.id} className="hover:bg-slate-50">
                        <td className="p-4 text-slate-500">{t.createdAt.split('T')[0]}</td>
                        <td className="p-4 font-bold text-slate-700">{t.title}</td>
                        <td className="p-4 text-blue-600">
                          {getUserName(t.assignedToUserId || t.acceptedByUserId)}
                        </td>
                        <td className="p-4 text-xs">
                          <span className="border px-1 rounded">{t.urgency}</span>
                        </td>
                        <td className="p-4 font-mono">{t.progress}%</td>
                        <td className="p-4 text-xs font-bold text-slate-500">{t.status}</td>
                      </tr>
                    ))}
                  {activeTab === 'FINANCE' &&
                    displayFinance.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50">
                        <td className="p-4 text-slate-500">{r.date}</td>
                        <td className="p-4">
                          <span className="bg-slate-100 px-2 py-0.5 rounded text-xs">
                            {r.category}
                          </span>
                        </td>
                        <td className="p-4 font-medium text-slate-700">{r.description}</td>
                        <td className="p-4 text-xs text-slate-400">
                          {r.scope === 'DEPARTMENT' ? '部門公費' : getUserName(r.ownerId)}
                        </td>
                        <td
                          className={`p-4 text-right font-mono font-bold ${r.type === 'INCOME' ? 'text-emerald-600' : 'text-red-500'}`}
                        >
                          {r.type === 'INCOME' ? '+' : '-'}
                          {(r.amount ?? 0).toLocaleString()}
                        </td>
                        <td className="p-4 text-xs">{r.status === 'COMPLETED' ? '✅' : '⏳'}</td>
                      </tr>
                    ))}
                  {activeTab === 'PERFORMANCE' &&
                    displayPerformance.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50">
                        <td className="p-4 text-slate-500">{r.period}</td>
                        <td className="p-4 font-bold text-slate-700">
                          {getUserName(r.targetUserId)}
                        </td>
                        <td className="p-4 text-xs text-slate-400">
                          {getDeptName(getUserDept(r.targetUserId))}
                        </td>
                        <td className="p-4 font-black text-slate-800">{r.totalScore}</td>
                        <td className="p-4">
                          <span className="bg-blue-100 text-blue-700 px-2 py-1 rounded font-bold">
                            {r.grade}
                          </span>
                        </td>
                        <td className="p-4 text-xs">{r.status}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>

            {/* Mobile View: Card List (New Implementation) */}
            <div className="md:hidden p-4 space-y-4">
              {activeTab === 'REPORTS' &&
                displayReports.map((r) => (
                  <div key={r.id} className="bg-slate-50 p-4 rounded-lg border border-slate-200">
                    <div className="flex justify-between items-center mb-2">
                      <span className="text-slate-500 text-sm font-mono">{r.createdAt}</span>
                      <span className="font-bold text-slate-700">{getUserName(r.userId)}</span>
                    </div>
                    <div className="bg-white p-3 rounded-lg border border-slate-100 mb-2">
                      <div className="flex justify-between items-center mb-1">
                        <span className="text-xs text-slate-400">淨入盈虧</span>
                        <span
                          className={`font-mono font-bold text-lg ${(r.content.netIncome ?? 0) >= 0 ? 'text-emerald-600' : 'text-red-600'}`}
                        >
                          ${(r.content.netIncome ?? 0).toLocaleString()}
                        </span>
                      </div>
                      <div className="flex justify-between text-xs text-slate-500">
                        <span>充 ${(r.content.depositAmount ?? 0).toLocaleString()}</span>
                        <span>提 ${(r.content.withdrawalAmount ?? 0).toLocaleString()}</span>
                      </div>
                    </div>
                    <div className="text-xs text-slate-500 line-clamp-2">{r.content.notes}</div>
                  </div>
                ))}

              {activeTab === 'TASKS' &&
                displayTasks.map((t) => (
                  <div key={t.id} className="bg-slate-50 p-4 rounded-lg border border-slate-200">
                    <div className="flex justify-between items-start mb-2">
                      <div className="font-bold text-slate-800 flex-1 mr-2">{t.title}</div>
                      <span className="text-xs font-bold bg-slate-200 px-2 py-0.5 rounded text-slate-600">
                        {t.status}
                      </span>
                    </div>
                    <div className="flex justify-between items-center text-sm text-slate-600 mb-2">
                      <span>{getUserName(t.assignedToUserId || t.acceptedByUserId)}</span>
                      <span className="font-mono text-xs text-slate-400">
                        {t.createdAt.split('T')[0]}
                      </span>
                    </div>
                    <div className="w-full bg-slate-200 h-1.5 rounded-full overflow-hidden">
                      <div className="bg-blue-500 h-full" style={{ width: `${t.progress}%` }}></div>
                    </div>
                  </div>
                ))}

              {activeTab === 'FINANCE' &&
                displayFinance.map((r) => (
                  <div key={r.id} className="bg-slate-50 p-4 rounded-lg border border-slate-200">
                    <div className="flex justify-between items-center mb-1">
                      <span className="text-slate-500 text-sm font-mono">{r.date}</span>
                      <span className="bg-slate-100 px-2 py-0.5 rounded text-xs">{r.category}</span>
                    </div>
                    <div className="flex justify-between items-center mb-2">
                      <div className="font-medium text-slate-700 truncate mr-2">
                        {r.description}
                      </div>
                      <div
                        className={`font-mono font-bold text-lg ${r.type === 'INCOME' ? 'text-emerald-600' : 'text-red-500'}`}
                      >
                        {r.type === 'INCOME' ? '+' : '-'}
                        {(r.amount ?? 0).toLocaleString()}
                      </div>
                    </div>
                    <div className="flex justify-between text-xs text-slate-400">
                      <span>{getUserName(r.recordedBy)}</span>
                      <span>{r.status === 'COMPLETED' ? '✅ 已入帳' : '⏳ 待確認'}</span>
                    </div>
                  </div>
                ))}

              {activeTab === 'PERFORMANCE' &&
                displayPerformance.map((r) => (
                  <div key={r.id} className="bg-slate-50 p-4 rounded-lg border border-slate-200">
                    <div className="flex justify-between items-center mb-2">
                      <span className="font-bold text-slate-800">
                        {getUserName(r.targetUserId)}
                      </span>
                      <span className="text-sm font-mono text-slate-500">{r.period}</span>
                    </div>
                    <div className="flex items-center gap-4 bg-white p-3 rounded border border-slate-100">
                      <div className="flex flex-col items-center">
                        <span className="text-2xl font-black text-blue-600">{r.grade}</span>
                        <span className="text-[10px] text-slate-400">評級</span>
                      </div>
                      <div className="w-px h-8 bg-slate-200"></div>
                      <div className="flex-1 text-sm">
                        <div className="flex justify-between mb-1">
                          <span>總分</span>
                          <span className="font-bold">{r.totalScore}</span>
                        </div>
                        <div className="text-xs text-slate-400 truncate">{r.managerComment}</div>
                      </div>
                    </div>
                  </div>
                ))}
            </div>

            {/* Empty States */}
            {activeTab === 'REPORTS' && displayReports.length === 0 && (
              <div className="p-8 text-center text-slate-400">無報表資料</div>
            )}
            {activeTab === 'TASKS' && displayTasks.length === 0 && (
              <div className="p-8 text-center text-slate-400">無任務資料</div>
            )}
            {activeTab === 'FINANCE' && displayFinance.length === 0 && (
              <div className="p-8 text-center text-slate-400">無財務資料</div>
            )}
            {activeTab === 'PERFORMANCE' && displayPerformance.length === 0 && (
              <div className="p-8 text-center text-slate-400">無績效資料</div>
            )}
          </>
        )}
      </div>

      {/* Manual Attendance Modal */}
      <ManualAttendanceModal
        isOpen={isManualAttendanceModalOpen}
        onClose={() => setIsManualAttendanceModalOpen(false)}
        users={users}
        currentUser={currentUser}
        onSuccess={handleManualAttendanceSuccess}
        filterDept={filterDept}
      />
    </div>
  );
};
