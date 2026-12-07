import { FormEvent, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { api } from '../../services/api';
import { useToast } from '../Toast';
import { BottomSheet } from '../leave/parts/BottomSheet';
import {
  DayRow,
  DayShift,
  bizDate,
  displayName,
  fmtDayLabel,
  fmtHm,
  parseStored,
} from './attendanceModel';

interface EditRecordSheetProps {
  row: DayRow;
  shift: DayShift;
  /** 該筆原本的補登／備註原因（有就帶入） */
  initialNote: string;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * 老闆編輯單筆打卡紀錄（原本的編輯視窗改成底部面板）。
 * 待補登的紀錄下班欄一律空白（計畫 4.4：佔位值不算下班）；
 * 只在有改動時才送時間；後端回 clockOutIgnored 時在面板內提示改用「補登下班」。
 */
export function EditRecordSheet({
  row,
  shift,
  initialNote,
  onClose,
  onSaved,
}: EditRecordSheetProps) {
  const toast = useToast();
  const initialIn = fmtHm(shift.clockIn, row.date);
  const initialOut = shift.pending || !shift.clockOut ? '' : fmtHm(shift.clockOut, row.date);
  const initialOutDate = (() => {
    if (shift.pending || !shift.clockOut) return row.date;
    return bizDate(parseStored(shift.clockOut, row.date)) || row.date;
  })();

  const [inHm, setInHm] = useState(initialIn === '—' ? '' : initialIn);
  const [outHm, setOutHm] = useState(initialOut === '—' ? '' : initialOut);
  const [outDate, setOutDate] = useState(initialOutDate);
  const [note, setNote] = useState(initialNote);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ignoredNotice, setIgnoredNotice] = useState(false);
  const busyRef = useRef(false);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busyRef.current) return;
    setError(null);
    setIgnoredNotice(false);
    if (!inHm) {
      setError('請填寫上班時間');
      return;
    }
    const timesChanged =
      inHm !== (initialIn === '—' ? '' : initialIn) ||
      outHm !== (initialOut === '—' ? '' : initialOut) ||
      (outHm !== '' && outDate !== initialOutDate);
    const noteChanged = note.trim() !== initialNote.trim();
    if (!timesChanged && !noteChanged) {
      setError('沒有任何變更');
      return;
    }
    const body: { clock_in?: string; clock_out?: string; notes?: string } = {};
    if (timesChanged) {
      body.clock_in = `${row.date}T${inHm}:00`;
      if (outHm) body.clock_out = `${outDate || row.date}T${outHm}:00`;
    }
    if (note.trim()) body.notes = note.trim();
    busyRef.current = true;
    setSubmitting(true);
    try {
      const res = await api.attendance.update(shift.id, body);
      if (res && res.clockOutIgnored && outHm) {
        // 待補登紀錄送了佔位值：上班時間已存，下班沒有存
        setIgnoredNotice(true);
        onSaved();
        return;
      }
      toast.success('打卡記錄已更新');
      onSaved();
      onClose();
    } catch (err: any) {
      setError(err?.message || '更新失敗');
    } finally {
      busyRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <BottomSheet
      title="編輯打卡記錄"
      testId="att-edit-sheet"
      size="md"
      onClose={onClose}
      dismissible={!submitting}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            data-testid="att-edit-cancel"
            onClick={onClose}
            disabled={submitting}
            className="min-h-[44px] px-4 rounded-lg font-bold bg-slate-200 text-slate-700 hover:bg-slate-300 disabled:opacity-50"
          >
            {ignoredNotice ? '關閉' : '取消'}
          </button>
          <button
            type="submit"
            form="att-edit-form"
            data-testid="att-edit-submit"
            disabled={submitting}
            className="flex-1 min-h-[44px] rounded-lg font-bold bg-blue-600 text-white hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {submitting ? '儲存中' : '儲存'}
          </button>
        </div>
      }
    >
      <form id="att-edit-form" onSubmit={submit} noValidate className="space-y-4 pb-2">
        <dl className="grid grid-cols-2 gap-2 text-sm bg-slate-50 rounded-lg p-3">
          <div>
            <dt className="text-xs text-slate-500">員工</dt>
            <dd className="font-bold text-slate-800">{displayName(row.name)}</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">上班日期</dt>
            <dd data-testid="att-edit-date" className="font-bold text-slate-800">
              {fmtDayLabel(row.date)}
            </dd>
          </div>
        </dl>

        {shift.pending && (
          <p
            data-testid="att-edit-pending-hint"
            className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-sm text-amber-900"
          >
            這筆是「待補登」：系統沒有真正的下班時間，下班欄已留空。要補上下班請填下班時間；也可以回到名單用「補登下班」。
          </p>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="att-edit-in" className="block text-sm font-bold text-slate-700 mb-1">
              上班時間 <span className="text-red-500">*</span>
            </label>
            <input
              id="att-edit-in"
              type="time"
              value={inHm}
              onChange={(e) => setInHm(e.target.value)}
              data-testid="att-edit-in"
              className="w-full min-h-[44px] px-3 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500"
            />
          </div>
          <div>
            <label htmlFor="att-edit-out" className="block text-sm font-bold text-slate-700 mb-1">
              下班時間
            </label>
            <input
              id="att-edit-out"
              type="time"
              value={outHm}
              onChange={(e) => setOutHm(e.target.value)}
              data-testid="att-edit-out"
              className="w-full min-h-[44px] px-3 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500"
            />
          </div>
        </div>

        {outHm && (
          <div>
            <label
              htmlFor="att-edit-out-date"
              className="block text-sm font-bold text-slate-700 mb-1"
            >
              下班日期 <span className="text-xs font-normal text-slate-500">（跨日時修改）</span>
            </label>
            <input
              id="att-edit-out-date"
              type="date"
              value={outDate}
              onChange={(e) => setOutDate(e.target.value)}
              data-testid="att-edit-out-date"
              className="w-full min-h-[44px] px-3 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500"
            />
          </div>
        )}

        <div>
          <label htmlFor="att-edit-note" className="block text-sm font-bold text-slate-700 mb-1">
            備註
          </label>
          <textarea
            id="att-edit-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            data-testid="att-edit-note"
            className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500"
          />
        </div>

        {ignoredNotice && (
          <div
            role="status"
            data-testid="att-edit-ignored"
            className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-sm text-amber-900"
          >
            下班時間沒有被儲存，請用「補登下班」。（上班時間的修改已儲存。）
          </div>
        )}

        {error && (
          <div
            role="alert"
            data-testid="att-edit-error"
            className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700"
          >
            {error}
          </div>
        )}
      </form>
    </BottomSheet>
  );
}
