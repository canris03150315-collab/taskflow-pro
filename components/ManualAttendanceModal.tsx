import React, { useState, useEffect } from 'react';
import { User } from '../types';
import { api } from '../services/api';
import { useToast } from './Toast';
import { BottomSheet } from './leave/parts/BottomSheet';
import { bizToday, fmtHm, manualCandidates } from './attendance/attendanceModel';

interface ManualAttendanceModalProps {
  isOpen: boolean;
  onClose: () => void;
  users: User[];
  currentUser: User;
  onSuccess: () => void;
  /** 目前選的部門（'ALL' 或部門 id）：員工下拉跟著這個部門走 */
  filterDept?: string;
}

export const ManualAttendanceModal: React.FC<ManualAttendanceModalProps> = ({
  isOpen,
  onClose,
  users,
  currentUser,
  onSuccess,
  filterDept = 'ALL',
}) => {
  const toast = useToast();
  const [selectedUserId, setSelectedUserId] = useState('');
  const [date, setDate] = useState('');
  // 上下班時間預設空白、必填：系統不代填（計畫 4.7）
  const [clockIn, setClockIn] = useState('');
  const [clockOut, setClockOut] = useState('');
  const [reason, setReason] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [existingRecord, setExistingRecord] = useState<any>(null);
  const [isCheckingRecord, setIsCheckingRecord] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // 依登入者角色與目前選的部門決定可補登的員工
  const availableUsers = manualCandidates<User>(users, currentUser, filterDept);

  // 部門換掉、原本選的員工不在名單裡：清掉選擇
  useEffect(() => {
    if (selectedUserId && !availableUsers.some((u) => u.id === selectedUserId)) {
      setSelectedUserId('');
    }
  }, [filterDept, users, currentUser.id, currentUser.role, currentUser.department]);

  // Check for existing attendance record when user and date are selected
  useEffect(() => {
    // 換員工或換日期：上下班欄一律重設為空白（不能留著上一個日期／員工預填的值，等於系統代填）
    setClockIn('');
    setClockOut('');
    setExistingRecord(null);
    // 回應順序顛倒時，丟掉過期的結果
    let stale = false;
    const checkExistingRecord = async () => {
      if (!selectedUserId || !date) {
        setExistingRecord(null);
        return;
      }

      setIsCheckingRecord(true);
      try {
        const records = await api.attendance.getHistory();
        if (stale) return;
        // 同一天可能有好幾筆：優先找「未簽退」或「待補登」的那一筆（補下班用）
        const record = records.find(
          (r) =>
            r.userId === selectedUserId && r.date === date && (!r.clockOut || r.clockoutMissing)
        );

        if (record) {
          // Found existing record without clock-out
          setExistingRecord(record);
          const existingHm = fmtHm(record.clockIn, record.date);
          setClockIn(existingHm === '—' ? '' : existingHm);
          toast.info('檢測到已有上班打卡記錄，將只補登下班時間');
        } else {
          setExistingRecord(null);
        }
      } catch (error) {
        console.error('Failed to check existing record:', error);
      } finally {
        if (!stale) setIsCheckingRecord(false);
      }
    };

    checkExistingRecord();
    return () => {
      stale = true;
    };
  }, [selectedUserId, date]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!selectedUserId || !date || !clockIn || !clockOut || !reason) {
      setFormError('請填寫所有必要欄位（員工、日期、上班時間、下班時間、補登原因）');
      return;
    }

    setFormError(null);
    setIsSubmitting(true);
    try {
      await api.attendance.manualEntry(selectedUserId, date, clockIn, clockOut, reason);
      toast.success('補登打卡成功');
      onSuccess();
      onClose();
      // Reset form
      setSelectedUserId('');
      setDate('');
      setClockIn('');
      setClockOut('');
      setReason('');
    } catch (error: any) {
      console.error('Manual attendance error:', error);
      setFormError(error.message || '補登打卡失敗');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const inputBase = 'w-full min-h-[44px] px-4 py-2 border rounded-lg outline-none';
  const inputOk = 'border-slate-300 focus:ring-2 focus:ring-blue-500 focus:border-blue-500';

  return (
    <BottomSheet
      title="補登打卡記錄"
      testId="att-manual-modal"
      size="md"
      onClose={onClose}
      dismissible={!isSubmitting}
      footer={
        <div className="flex gap-3">
          <button
            type="button"
            onClick={onClose}
            data-testid="att-manual-cancel"
            className="flex-1 min-h-[44px] px-4 py-2 border border-slate-300 text-slate-700 rounded-lg font-bold hover:bg-slate-50 transition disabled:opacity-50"
            disabled={isSubmitting}
          >
            取消
          </button>
          <button
            type="submit"
            form="att-manual-form"
            data-testid="att-manual-submit"
            className="flex-1 min-h-[44px] px-4 py-2 bg-blue-600 text-white rounded-lg font-bold hover:bg-blue-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={isSubmitting}
          >
            {isSubmitting ? '補登中...' : '確認補登'}
          </button>
        </div>
      }
    >
      <form id="att-manual-form" onSubmit={handleSubmit} className="space-y-4 pb-2">
        {/* User Selection */}
        <div>
          <label htmlFor="att-manual-user" className="block text-sm font-bold text-slate-700 mb-1">
            選擇員工 <span className="text-red-500">*</span>
          </label>
          <select
            id="att-manual-user"
            value={selectedUserId}
            data-testid="att-manual-user"
            onChange={(e) => setSelectedUserId(e.target.value)}
            className={`${inputBase} ${inputOk}`}
            required
          >
            <option value="">請選擇員工</option>
            {availableUsers.map((user) => (
              <option key={user.id} value={user.id}>
                {user.name} ({user.username})
              </option>
            ))}
          </select>
        </div>

        {/* Date */}
        <div>
          <label htmlFor="att-manual-date" className="block text-sm font-bold text-slate-700 mb-1">
            日期 <span className="text-red-500">*</span>
          </label>
          <input
            id="att-manual-date"
            type="date"
            value={date}
            data-testid="att-manual-date"
            onChange={(e) => setDate(e.target.value)}
            max={bizToday()}
            className={`${inputBase} ${inputOk}`}
            required
          />
        </div>

        {/* Clock In Time */}
        <div>
          <label htmlFor="att-manual-in" className="block text-sm font-bold text-slate-700 mb-1">
            上班時間 <span className="text-red-500">*</span>
            {existingRecord && <span className="ml-2 text-xs text-blue-600">(已有記錄)</span>}
          </label>
          <input
            id="att-manual-in"
            type="time"
            value={clockIn}
            data-testid="att-manual-in"
            onChange={(e) => setClockIn(e.target.value)}
            disabled={!!existingRecord}
            className={`${inputBase} ${
              existingRecord
                ? 'bg-slate-100 border-slate-200 text-slate-500 cursor-not-allowed'
                : inputOk
            }`}
            required
          />
          {existingRecord && (
            <p className="mt-1 text-xs text-slate-500">
              已檢測到該員工當日的上班打卡記錄，將保留原始上班時間
            </p>
          )}
        </div>

        {/* Clock Out Time */}
        <div>
          <label htmlFor="att-manual-out" className="block text-sm font-bold text-slate-700 mb-1">
            下班時間 <span className="text-red-500">*</span>
          </label>
          <input
            id="att-manual-out"
            type="time"
            value={clockOut}
            data-testid="att-manual-out"
            onChange={(e) => setClockOut(e.target.value)}
            className={`${inputBase} ${inputOk}`}
            required
          />
        </div>

        {/* Reason */}
        <div>
          <label
            htmlFor="att-manual-reason"
            className="block text-sm font-bold text-slate-700 mb-1"
          >
            補登原因 <span className="text-red-500">*</span>
          </label>
          <textarea
            id="att-manual-reason"
            value={reason}
            data-testid="att-manual-reason"
            onChange={(e) => setReason(e.target.value)}
            placeholder="例如：忘記打卡、系統故障等"
            rows={3}
            className={`w-full px-4 py-2 border rounded-lg outline-none resize-none ${inputOk}`}
            required
          />
        </div>

        {/* Info/Warning */}
        {existingRecord ? (
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-sm text-blue-700">
            <p className="font-bold mb-1">補登下班卡模式</p>
            <ul className="list-disc list-inside space-y-1 text-xs">
              <li>已檢測到該員工當日的上班打卡記錄</li>
              <li>將保留原始上班時間，只補登下班時間</li>
              <li>補登記錄會標註「由主管補登」</li>
            </ul>
          </div>
        ) : (
          <div className="bg-orange-50 border border-orange-200 rounded-lg p-3 text-sm text-orange-700">
            <p className="font-bold mb-1">注意事項</p>
            <ul className="list-disc list-inside space-y-1 text-xs">
              <li>補登記錄會標註「由主管補登」</li>
              <li>請確保時間正確無誤</li>
              <li>補登原因將被記錄備查</li>
            </ul>
          </div>
        )}

        {formError && (
          <div
            role="alert"
            data-testid="att-manual-error"
            className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700"
          >
            {formError}
          </div>
        )}
      </form>
    </BottomSheet>
  );
};
