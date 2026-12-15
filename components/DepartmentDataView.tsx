import React, { useState, useEffect, useMemo, useRef } from 'react';
import { User, Task, Report, FinanceRecord, DepartmentDef, Role } from '../types';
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
import { DataCenterPanel } from './datacenter/DataCenterPanel';
import {
  DC_PRESETS,
  DcPresetKey,
  DcTab,
  ExportBundle,
  PERF_PRESETS,
  PerfPresetKey,
  dcExportLabel,
  dcPresetRange,
  defaultRange,
  monthOf,
  perfPresetRange,
  validateMonths,
  validateRange,
} from './datacenter/dataCenterModel';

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
  /** 今日出勤總覽點「N 筆補登等你確認」：到假表頁的待我審核 */
  onOpenPunchReview?: () => void;
}

export const DepartmentDataView: React.FC<DepartmentDataViewProps> = ({
  currentUser,
  users,
  departments,
  tasks,
  reports,
  financeRecords,
  onOpenPunchReview,
}) => {
  const toast = useToast();
  const isBossRole = currentUser.role === Role.BOSS || currentUser.role === Role.MANAGER;
  const [activeTab, setActiveTab] = useState<
    'ATTENDANCE' | 'REPORTS' | 'TASKS' | 'PERFORMANCE' | 'FINANCE'
  >('ATTENDANCE');
  const [filterDept, setFilterDept] = useState<string>(isBossRole ? 'ALL' : currentUser.department);
  // 預設區間：今天（營業日 UTC+8）往前 30 天到今天；與瀏覽器時區無關
  const [startDate, setStartDate] = useState(() => defaultRange().from);
  const [endDate, setEndDate] = useState(() => defaultRange().to);
  // 績效分頁用月份（切分頁不重設）
  const [periodFrom, setPeriodFrom] = useState(() => monthOf());
  const [periodTo, setPeriodTo] = useState(() => monthOf());

  // 變動版本號：掛載後 props 的 tasks／financeRecords／reports 再變動才加一（掛載當下不算）。
  // 它們只當變動訊號，不再當資料來源（資料由數據中心自己按需載入）
  // 每個分頁各一個版本號：任務變動只讓任務分頁失效、公費只讓公費、日誌只讓日誌；績效不受影響
  const [dcVersions, setDcVersions] = useState<Record<string, number>>({
    REPORTS: 0,
    TASKS: 0,
    FINANCE: 0,
    PERFORMANCE: 0,
  });
  const prevSignals = useRef<{ tasks: Task[]; reports: Report[]; fin: FinanceRecord[] } | null>(
    null
  );
  useEffect(() => {
    const p = prevSignals.current;
    if (p) {
      const bump: string[] = [];
      if (p.tasks !== tasks) bump.push('TASKS');
      if (p.reports !== reports) bump.push('REPORTS');
      if (p.fin !== financeRecords) bump.push('FINANCE');
      if (bump.length) {
        setDcVersions((v) => {
          const n = { ...v };
          for (const k of bump) n[k] = (n[k] || 0) + 1;
          return n;
        });
      }
    }
    prevSignals.current = { tasks, reports, fin: financeRecords };
  }, [tasks, reports, financeRecords]);

  // 非出勤分頁的匯出：由目前分頁登記取得函式與筆數
  const dcExportRef = useRef<(() => ExportBundle | null) | null>(null);
  const [dcExportInfo, setDcExportInfo] = useState<{ count: number; filtered: boolean } | null>(
    null
  );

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

  // 整天補登新增成功：通知今日總覽／明細重抓
  const handleManualAttendanceSuccess = () => {
    setAttReloadKey((k) => k + 1);
  };

  // --- Helpers ---
  const getDeptName = (id: string) => getDepartmentFullPath(id, departments);
  const flatDepts = useMemo(() => flattenDepartments(departments), [departments]);
  const isPerf = activeTab === 'PERFORMANCE';
  const deptLabel = filterDept === 'ALL' ? '全公司' : getDeptName(filterDept);
  const rangeError = isAtt
    ? null
    : isPerf
      ? validateMonths(periodFrom, periodTo)
      : validateRange(startDate, endDate);

  // 非出勤分頁的日期快選／績效月份快選
  const applyDcPreset = (key: DcPresetKey) => {
    const r = dcPresetRange(key);
    setStartDate(r.from);
    setEndDate(r.to);
  };
  const applyPerfPreset = (key: PerfPresetKey) => {
    const r = perfPresetRange(key);
    setPeriodFrom(r.periodFrom);
    setPeriodTo(r.periodTo);
  };

  // --- Export Function（非出勤分頁；出勤匯出走既有 attExportRef） ---
  const handleExport = () => {
    if (!window.XLSX) {
      toast.warning('Excel 匯出模組尚未載入，請稍後再試');
      return;
    }

    if (isAtt) {
      // 匯出「紀錄明細」目前畫面上的列（一人一天一列、含篩選）
      const data = attExportRef.current ? attExportRef.current() : [];
      if (data.length === 0) {
        toast.warning('目前沒有資料可匯出');
        return;
      }
      try {
        const filename = `export_attendance_${startDate}_${endDate}.xlsx`;
        const ws = window.XLSX.utils.json_to_sheet(data);
        const wb = window.XLSX.utils.book_new();
        window.XLSX.utils.book_append_sheet(wb, ws, 'Data');
        window.XLSX.writeFile(wb, filename);
        toast.success(`已成功匯出 ${data.length} 筆資料至 ${filename}`);
      } catch (error) {
        console.error('Excel 匯出錯誤:', error);
        toast.error('Excel 匯出失敗，請稍後再試');
      }
      return;
    }

    const b = dcExportRef.current ? dcExportRef.current() : null;
    if (!b || b.count === 0) {
      toast.warning('目前沒有資料可匯出');
      return;
    }
    // 資料被截斷時先提醒，檔內合計列後也加一列說明
    if (b.truncatedNote) toast.warning(b.truncatedNote);
    try {
      const aoa: (string | number)[][] = [
        b.headers,
        ...b.rows,
        ...b.totals,
        ...(b.truncatedNote ? [[b.truncatedNote]] : []),
      ];
      const ws = window.XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = b.colWidths.map((w) => ({ wch: w }));
      ws['!freeze'] = {
        xSplit: 0,
        ySplit: 1,
        topLeftCell: 'A2',
        activePane: 'bottomLeft',
        state: 'frozen',
      };
      const wb = window.XLSX.utils.book_new();
      window.XLSX.utils.book_append_sheet(wb, ws, b.sheetName);
      window.XLSX.writeFile(wb, b.filename);
      toast.success(`已成功匯出 ${b.count} 筆資料至 ${b.filename}`);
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
          {canManualAttendance && isAtt && (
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
              補登整天紀錄
            </button>
          )}
          {/* 出勤的今日總覽沒有東西可匯（匯出的是紀錄明細），所以只在今日總覽隱藏 */}
          {!hideDates && (
            <button
              data-testid={isAtt ? 'att-export' : 'dc-export'}
              onClick={handleExport}
              disabled={!isAtt && (!dcExportInfo || dcExportInfo.count === 0)}
              className={`bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg font-bold transition flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed ${
                isAtt
                  ? 'min-h-[44px] px-3 md:px-6 py-2 md:py-2.5 text-sm md:text-base'
                  : 'min-h-[44px] w-full md:w-auto px-6 py-2.5 shadow-lg shadow-emerald-200 transform hover:-translate-y-0.5'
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
              {isAtt
                ? attExportInfo
                  ? exportButtonLabel(attExportInfo.count, attExportInfo.filtered)
                  : '匯出 Excel 報表'
                : dcExportInfo
                  ? dcExportLabel(dcExportInfo.count, dcExportInfo.filtered)
                  : '匯出 Excel 報表'}
            </button>
          )}
        </div>
      </div>

      {/* Filters - Stack on mobile, Row on Desktop */}
      <div
        className={`bg-white rounded-xl border border-slate-200 shadow-sm flex flex-col md:flex-row items-start md:items-center ${
          isAtt ? 'p-2 md:p-4 gap-2 md:gap-4 md:flex-wrap' : 'p-4 gap-4 md:flex-wrap'
        }`}
      >
        {isPerf ? (
          <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 w-full md:w-auto">
            <span className="text-xs font-bold text-slate-600 whitespace-nowrap">考核月份</span>
            <div className="flex gap-2 w-full sm:w-auto">
              <input
                type="month"
                value={periodFrom}
                aria-label="起始月份"
                data-testid="dc-month-from"
                onChange={(e) => setPeriodFrom(e.target.value)}
                className="flex-1 min-w-0 min-h-[44px] px-2 sm:px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs sm:text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
              />
              <span className="text-slate-500 self-center">~</span>
              <input
                type="month"
                value={periodTo}
                aria-label="結束月份"
                data-testid="dc-month-to"
                onChange={(e) => setPeriodTo(e.target.value)}
                className="flex-1 min-w-0 min-h-[44px] px-2 sm:px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs sm:text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          </div>
        ) : (
          <div
            className={`flex flex-col sm:flex-row items-start sm:items-center gap-2 w-full md:w-auto ${hideDates ? 'hidden' : ''}`}
          >
            <span className="text-xs font-bold text-slate-600 whitespace-nowrap">日期範圍</span>
            <div className="flex gap-2 w-full sm:w-auto">
              <input
                type="date"
                value={startDate}
                aria-label="起始日期"
                data-testid={isAtt ? 'att-date-from' : 'dc-date-from'}
                onChange={(e) => setStartDate(e.target.value)}
                className={`flex-1 px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500 ${isAtt ? '' : 'min-h-[44px] min-w-0'}`}
              />
              <span className="text-slate-500 self-center">~</span>
              <input
                type="date"
                value={endDate}
                aria-label="結束日期"
                data-testid={isAtt ? 'att-date-to' : 'dc-date-to'}
                onChange={(e) => setEndDate(e.target.value)}
                className={`flex-1 px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500 ${isAtt ? '' : 'min-h-[44px] min-w-0'}`}
              />
            </div>
          </div>
        )}

        {/* 非出勤分頁的快選：報表、任務、公費用日期快選；績效用月份快選 */}
        {!isAtt && (
          <div
            role="group"
            aria-label={isPerf ? '月份快選' : '日期快選'}
            className="w-full md:basis-full flex flex-wrap gap-2 md:order-last"
          >
            {isPerf
              ? PERF_PRESETS.map((pr) => {
                  const r = perfPresetRange(pr.key);
                  const on = r.periodFrom === periodFrom && r.periodTo === periodTo;
                  return (
                    <button
                      key={pr.key}
                      type="button"
                      data-testid={`dc-pmonth-${pr.key}`}
                      aria-pressed={on}
                      onClick={() => applyPerfPreset(pr.key)}
                      className={`min-h-[44px] px-3 rounded-lg border text-sm font-bold transition ${
                        on
                          ? 'border-blue-600 bg-blue-50 text-blue-700'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {pr.label}
                    </button>
                  );
                })
              : DC_PRESETS.map((pr) => {
                  const r = dcPresetRange(pr.key);
                  const on = r.from === startDate && r.to === endDate;
                  return (
                    <button
                      key={pr.key}
                      type="button"
                      data-testid={`dc-preset-${pr.key}`}
                      aria-pressed={on}
                      onClick={() => applyDcPreset(pr.key)}
                      className={`min-h-[44px] px-3 rounded-lg border text-sm font-bold transition ${
                        on
                          ? 'border-blue-600 bg-blue-50 text-blue-700'
                          : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      {pr.label}
                    </button>
                  );
                })}
            {isPerf && (
              <span data-testid="dc-perf-note" className="self-center text-sm text-slate-600">
                績效以月份計算
              </span>
            )}
          </div>
        )}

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
          className={`w-full h-px bg-slate-200 md:w-px md:h-6 ${hideDates ? 'hidden' : ''} ${isAtt ? '' : 'md:hidden'}`}
        ></div>

        <div
          className={`flex items-start sm:items-center gap-2 w-full md:w-auto ${
            isAtt ? 'flex-row items-center' : 'flex-col sm:flex-row'
          }`}
        >
          <span className="text-xs font-bold text-slate-600 whitespace-nowrap">部門</span>
          {isBoss ? (
            <select
              value={filterDept}
              aria-label="部門"
              data-testid={isAtt ? 'att-dept-filter' : 'dc-dept-filter'}
              onChange={(e) => setFilterDept(e.target.value)}
              className={`w-full sm:w-auto px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-sm font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500 ${isAtt ? '' : 'min-h-[44px] min-w-0'}`}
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

      {rangeError && (
        <div
          role="alert"
          data-testid="dc-range-error"
          className="p-3 rounded-lg bg-orange-50 border border-orange-200 text-sm text-orange-800"
        >
          {rangeError}
        </div>
      )}

      {/* Tabs - Scrollable on mobile */}
      {/* TODO: migrate emoji icons to an icon component map (e.g. lucide-react) for consistent styling */}
      <div
        role="tablist"
        aria-label="數據分類"
        className="flex border-b border-slate-200 overflow-x-auto no-scrollbar pb-1"
      >
        {[
          { id: 'ATTENDANCE', label: '出勤打卡', icon: '⏰' },
          { id: 'REPORTS', label: '工作報表中心', icon: '📝' },
          { id: 'TASKS', label: '任務概況', icon: '📋' },
          { id: 'FINANCE', label: '公費收支', icon: '💰' },
          { id: 'PERFORMANCE', label: '績效考核', icon: '🏆' },
        ].map((tab, idx, all) => (
          <button
            key={tab.id}
            id={`dc-tab-btn-${tab.id}`}
            role="tab"
            type="button"
            aria-selected={activeTab === tab.id}
            aria-controls="dc-tabpanel"
            tabIndex={activeTab === tab.id ? 0 : -1}
            data-testid={tab.id === 'ATTENDANCE' ? 'att-tab' : `dc-tab-${tab.id.toLowerCase()}`}
            onClick={() => setActiveTab(tab.id as any)}
            onKeyDown={(e) => {
              const k = e.key;
              if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(k)) return;
              e.preventDefault();
              const n =
                k === 'Home'
                  ? 0
                  : k === 'End'
                    ? all.length - 1
                    : (idx + (k === 'ArrowRight' ? 1 : -1) + all.length) % all.length;
              setActiveTab(all[n].id as any);
              document.getElementById(`dc-tab-btn-${all[n].id}`)?.focus();
            }}
            className={`flex-shrink-0 px-4 md:px-6 py-3 text-sm font-bold flex items-center gap-2 transition whitespace-nowrap border-b-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-inset ${activeTab === tab.id ? 'border-blue-600 text-blue-600 bg-blue-50/50' : 'border-transparent text-slate-500 hover:text-slate-700 hover:bg-slate-50'}`}
          >
            <span>{tab.icon}</span> {tab.label}
          </button>
        ))}
      </div>

      {/* Content Area */}
      <div
        id="dc-tabpanel"
        role="tabpanel"
        aria-labelledby={`dc-tab-btn-${activeTab}`}
        className="bg-white border border-slate-200 rounded-xl shadow-sm min-h-[400px]"
      >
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
            onOpenPunchReview={onOpenPunchReview}
          />
        )}
        {!isAtt && !rangeError && (
          <DataCenterPanel
            tab={activeTab as DcTab}
            from={startDate}
            to={endDate}
            periodFrom={periodFrom}
            periodTo={periodTo}
            department={filterDept}
            deptName={deptLabel}
            version={dcVersions[activeTab] || 0}
            onWiden={(r) => {
              if ('from' in r) {
                setStartDate(r.from);
                setEndDate(r.to);
              } else {
                setPeriodFrom(r.periodFrom);
                setPeriodTo(r.periodTo);
              }
            }}
            exportRef={dcExportRef}
            onExportInfo={setDcExportInfo}
          />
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
