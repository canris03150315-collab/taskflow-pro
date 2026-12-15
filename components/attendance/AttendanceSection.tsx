import { MutableRefObject } from 'react';
import { DepartmentDef, Role, User } from '../../types';
import { DayDetail } from './DayDetail';
import { TodayBoard } from './TodayBoard';
import { blockedUserIdFor } from './attendanceModel';

export type AttendanceSubTab = 'today' | 'detail';

interface AttendanceSectionProps {
  currentUser: User;
  departments: DepartmentDef[];
  subTab: AttendanceSubTab;
  onSubTabChange: (tab: AttendanceSubTab) => void;
  /** 'ALL' 或部門 id（主管由外層鎖在自己的部門） */
  filterDept: string;
  startDate: string;
  endDate: string;
  /** 外層動作（整天補登新增）完成後遞增 */
  reloadKey: number;
  getDeptName: (deptId: string) => string;
  exportRef: MutableRefObject<(() => Record<string, string | number>[]) | null>;
  onExportInfo?: (info: { count: number; filtered: boolean } | null) => void;
  /** 今日總覽點「N 筆補登等你確認」：到假表頁的待我審核 */
  onOpenPunchReview?: () => void;
}

/**
 * 出勤分頁（計畫 4.9）：今日總覽（預設，一般員工不顯示）｜紀錄明細。
 * 兩個子分頁一次只掛載一個，避免同一個 testid 同時出現兩份。
 */
export function AttendanceSection({
  currentUser,
  departments,
  subTab,
  onSubTabChange,
  filterDept,
  startDate,
  endDate,
  reloadKey,
  getDeptName,
  exportRef,
  onExportInfo,
  onOpenPunchReview,
}: AttendanceSectionProps) {
  const isEmployee = currentUser.role === Role.EMPLOYEE;
  const canSetRules = currentUser.role === Role.BOSS || currentUser.role === Role.MANAGER;
  const canManual = !isEmployee;
  const canEdit = currentUser.role === Role.BOSS;
  const blockedUserId = blockedUserIdFor(currentUser);
  const active: AttendanceSubTab = isEmployee ? 'detail' : subTab;

  const tabs: { key: AttendanceSubTab; label: string }[] = [
    { key: 'today', label: '今日總覽' },
    { key: 'detail', label: '紀錄明細' },
  ];

  return (
    <div>
      {!isEmployee && (
        <div
          role="tablist"
          aria-label="出勤子分頁"
          className="flex gap-1 px-4 pt-3 border-b border-slate-200"
        >
          {tabs.map((t) => (
            <button
              key={t.key}
              type="button"
              role="tab"
              id={`att-subtab-${t.key}`}
              aria-selected={active === t.key}
              aria-controls="att-subtabpanel"
              data-testid={`att-subtab-${t.key}`}
              onClick={() => onSubTabChange(t.key)}
              className={`flex-1 sm:flex-none min-h-[44px] px-4 sm:px-6 py-2 text-sm sm:text-base font-bold border-b-2 transition whitespace-nowrap ${
                active === t.key
                  ? 'border-blue-600 text-blue-600'
                  : 'border-transparent text-slate-600 hover:text-slate-800'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
      <div id="att-subtabpanel" role="tabpanel" aria-labelledby={`att-subtab-${active}`}>
        {active === 'today' ? (
          <TodayBoard
            departments={departments}
            filterDept={filterDept}
            reloadKey={reloadKey}
            getDeptName={getDeptName}
            canResolve={canManual}
            blockedUserId={blockedUserId}
            canSetRules={canSetRules}
            onOpenPunchReview={onOpenPunchReview}
          />
        ) : (
          <DayDetail
            filterDept={filterDept}
            startDate={startDate}
            endDate={endDate}
            reloadKey={reloadKey}
            getDeptName={getDeptName}
            canManual={canManual}
            canEdit={canEdit}
            blockedUserId={blockedUserId}
            exportRef={exportRef}
            onExportInfo={onExportInfo}
          />
        )}
      </div>
    </div>
  );
}
