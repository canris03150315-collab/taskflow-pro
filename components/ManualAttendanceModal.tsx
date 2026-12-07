import React, { useState, useEffect } from 'react';
import { User } from '../types';
import { api } from '../services/api';
import { useToast } from './Toast';
import { bizToday, fmtHm } from './attendance/attendanceModel';

interface ManualAttendanceModalProps {
  isOpen: boolean;
  onClose: () => void;
  users: User[];
  currentUser: User;
  onSuccess: () => void;
}

export const ManualAttendanceModal: React.FC<ManualAttendanceModalProps> = ({
  isOpen,
  onClose,
  users,
  currentUser,
  onSuccess,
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

  // Filter users based on current user's role
  const availableUsers = users.filter((user) => {
    if (currentUser.role === 'BOSS' || currentUser.role === 'MANAGER') {
      return user.role !== 'BOSS';
    }
    if (currentUser.role === 'SUPERVISOR') {
      // SUPERVISOR 可以為同部門的所有員工補登（包括其他 SUPERVISOR 和 EMPLOYEE）
      return user.department === currentUser.department && user.id !== currentUser.id;
    }
    return false;
  });

  // Debug logging
  useEffect(() => {
    console.log('[ManualAttendanceModal] Total users:', users.length);
    console.log('[ManualAttendanceModal] Current user role:', currentUser.role);
    console.log('[ManualAttendanceModal] Current user department:', currentUser.department);
    console.log(
      '[ManualAttendanceModal] All users departments:',
      users.map((u) => ({ id: u.id, name: u.name, role: u.role, dept: u.department }))
    );
    console.log('[ManualAttendanceModal] Available users:', availableUsers.length);
    console.log(
      '[ManualAttendanceModal] Available users list:',
      availableUsers.map((u) => ({ id: u.id, name: u.name, role: u.role, dept: u.department }))
    );
  }, [users, currentUser, availableUsers]);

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

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div
        data-testid="att-manual-modal"
        role="dialog"
        aria-modal="true"
        aria-label="補登打卡記錄"
        className="bg-white rounded-2xl shadow-2xl max-w-md w-full max-h-[90vh] overflow-y-auto"
      >
        <div className="sticky top-0 bg-white border-b border-slate-200 px-6 py-4 flex justify-between items-center">
          <h2 className="text-xl font-bold text-slate-800">補登打卡記錄</h2>
          <button
            onClick={onClose}
            aria-label="關閉"
            data-testid="att-manual-close"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center text-slate-400 hover:text-slate-600 transition"
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="2"
                d="M6 18L18 6M6 6l12 12"
              />
            </svg>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {/* User Selection */}
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-2">
              選擇員工 <span className="text-red-500">*</span>
            </label>
            <select
              value={selectedUserId}
              data-testid="att-manual-user"
              onChange={(e) => setSelectedUserId(e.target.value)}
              className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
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
            <label className="block text-sm font-bold text-slate-700 mb-2">
              日期 <span className="text-red-500">*</span>
            </label>
            <input
              type="date"
              value={date}
              data-testid="att-manual-date"
              onChange={(e) => setDate(e.target.value)}
              max={bizToday()}
              className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
              required
            />
          </div>

          {/* Clock In Time */}
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-2">
              上班時間 <span className="text-red-500">*</span>
              {existingRecord && <span className="ml-2 text-xs text-blue-600">(已有記錄)</span>}
            </label>
            <input
              type="time"
              value={clockIn}
              data-testid="att-manual-in"
              onChange={(e) => setClockIn(e.target.value)}
              disabled={!!existingRecord}
              className={`w-full px-4 py-2 border rounded-lg outline-none ${
                existingRecord
                  ? 'bg-slate-100 border-slate-200 text-slate-500 cursor-not-allowed'
                  : 'border-slate-300 focus:ring-2 focus:ring-blue-500 focus:border-blue-500'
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
            <label className="block text-sm font-bold text-slate-700 mb-2">
              下班時間 <span className="text-red-500">*</span>
            </label>
            <input
              type="time"
              value={clockOut}
              data-testid="att-manual-out"
              onChange={(e) => setClockOut(e.target.value)}
              className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none"
              required
            />
          </div>

          {/* Reason */}
          <div>
            <label className="block text-sm font-bold text-slate-700 mb-2">
              補登原因 <span className="text-red-500">*</span>
            </label>
            <textarea
              value={reason}
              data-testid="att-manual-reason"
              onChange={(e) => setReason(e.target.value)}
              placeholder="例如：忘記打卡、系統故障等"
              rows={3}
              className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none resize-none"
              required
            />
          </div>

          {/* Info/Warning */}
          {existingRecord ? (
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-3">
              <div className="flex items-start gap-2">
                <svg
                  className="w-5 h-5 text-blue-500 flex-shrink-0 mt-0.5"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
                <div className="text-sm text-blue-700">
                  <p className="font-bold mb-1">補登下班卡模式</p>
                  <ul className="list-disc list-inside space-y-1 text-xs">
                    <li>已檢測到該員工當日的上班打卡記錄</li>
                    <li>將保留原始上班時間，只補登下班時間</li>
                    <li>補登記錄會標註「由主管補登」</li>
                  </ul>
                </div>
              </div>
            </div>
          ) : (
            <div className="bg-orange-50 border border-orange-200 rounded-lg p-3">
              <div className="flex items-start gap-2">
                <svg
                  className="w-5 h-5 text-orange-500 flex-shrink-0 mt-0.5"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2"
                    d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                  />
                </svg>
                <div className="text-sm text-orange-700">
                  <p className="font-bold mb-1">注意事項</p>
                  <ul className="list-disc list-inside space-y-1 text-xs">
                    <li>補登記錄會標註「由主管補登」</li>
                    <li>請確保時間正確無誤</li>
                    <li>補登原因將被記錄備查</li>
                  </ul>
                </div>
              </div>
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

          {/* Actions */}
          <div className="flex gap-3 pt-4">
            <button
              type="button"
              onClick={onClose}
              data-testid="att-manual-cancel"
              className="flex-1 min-h-[44px] px-4 py-2 border border-slate-300 text-slate-700 rounded-lg font-bold hover:bg-slate-50 transition"
              disabled={isSubmitting}
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="att-manual-submit"
              className="flex-1 min-h-[44px] px-4 py-2 bg-blue-600 text-white rounded-lg font-bold hover:bg-blue-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
              disabled={isSubmitting}
            >
              {isSubmitting ? '補登中...' : '確認補登'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
