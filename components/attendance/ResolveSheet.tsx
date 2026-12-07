import { FormEvent, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { api } from '../../services/api';
import { useToast } from '../Toast';
import { BottomSheet } from '../leave/parts/BottomSheet';
import {
  addDaysStr,
  fmtDayLabel,
  fmtDurationZh,
  fmtHm,
  previewResolve,
  RESOLVE_REASON_CHIPS,
  resolveLongShiftWarning,
} from './attendanceModel';

/** 要補登下班的那一筆（今日名單、待補登橫幅、紀錄明細都用同一種形狀開面板） */
export interface ResolveTarget {
  recordId: string;
  userName: string;
  deptName: string;
  /** 該筆紀錄的 date（上班那天） */
  date: string;
  clockIn: string | null;
}

interface ResolveSheetProps {
  target: ResolveTarget;
  onClose: () => void;
  /** 補登成功 */
  onDone: () => void;
  /** 後端說「這筆已被處理」（409）等狀態已變：通知外層重抓 */
  onStale: () => void;
}

/**
 * 補登下班底部面板（計畫 4.9）：員工、日期、上班時間唯讀；
 * 下班時間（空白、必填）、「隔天」勾選、原因三格；即時顯示「本班 X 小時 Y 分」但不預填；
 * 錯誤顯示在面板內。
 */
export function ResolveSheet({ target, onClose, onDone, onStale }: ResolveSheetProps) {
  const toast = useToast();
  const [outHm, setOutHm] = useState('');
  const [nextDay, setNextDay] = useState(false);
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<{ out?: string; reason?: string; form?: string }>({});
  // 同步鎖：連點送出兩次只會送一次
  const busyRef = useRef(false);
  const outRef = useRef<HTMLInputElement | null>(null);
  const reasonRef = useRef<HTMLTextAreaElement | null>(null);
  const formErrRef = useRef<HTMLDivElement | null>(null);

  const preview = useMemo(
    () => previewResolve(target.clockIn, target.date, outHm, nextDay),
    [target.clockIn, target.date, outHm, nextDay]
  );

  const longWarning = resolveLongShiftWarning(preview);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busyRef.current) return;
    const next: { out?: string; reason?: string } = {};
    if (!outHm) next.out = '請填寫下班時間';
    if (!reason.trim()) next.reason = '請填寫補登原因';
    if (next.out || next.reason) {
      setErrors(next);
      // 捲到並聚焦第一個有問題的欄位
      const el = next.out ? outRef.current : reasonRef.current;
      el?.scrollIntoView({ block: 'center' });
      el?.focus();
      return;
    }
    busyRef.current = true;
    setSubmitting(true);
    setErrors({});
    try {
      await api.attendance.resolve(target.recordId, {
        clockOut: outHm,
        clockOutDate: nextDay ? addDaysStr(target.date, 1) : undefined,
        reason: reason.trim(),
      });
      toast.success(`已補登 ${target.userName} 的下班時間`);
      onDone();
    } catch (err: any) {
      setErrors({ form: err?.message || '補登失敗，請稍後再試' });
      setTimeout(() => formErrRef.current?.scrollIntoView({ block: 'center' }), 0);
      if (err?.status === 409 || err?.status === 404) onStale();
    } finally {
      busyRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <BottomSheet
      title={`補登下班：${target.userName} ${fmtDayLabel(target.date).split('（')[0]}`}
      testId="att-resolve-sheet"
      size="md"
      onClose={onClose}
      dismissible={!submitting}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            data-testid="att-resolve-cancel"
            onClick={onClose}
            disabled={submitting}
            className="min-h-[44px] px-4 rounded-lg font-bold bg-slate-200 text-slate-700 hover:bg-slate-300 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="submit"
            form="att-resolve-form"
            data-testid="att-resolve-submit"
            disabled={submitting}
            className="flex-1 min-h-[44px] rounded-lg font-bold bg-blue-600 text-white hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {submitting ? '送出中' : '確定補登'}
          </button>
        </div>
      }
    >
      <form id="att-resolve-form" onSubmit={submit} noValidate className="space-y-4 pb-2">
        <dl className="grid grid-cols-3 gap-2 text-sm bg-slate-50 rounded-lg p-3">
          <div>
            <dt className="text-xs text-slate-500">員工</dt>
            <dd data-testid="att-resolve-user" className="font-bold text-slate-800">
              {target.userName}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">日期</dt>
            <dd data-testid="att-resolve-date" className="font-bold text-slate-800">
              {fmtDayLabel(target.date)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-slate-500">上班時間</dt>
            <dd data-testid="att-resolve-in" className="font-bold text-slate-800 font-mono">
              {fmtHm(target.clockIn, target.date)}
            </dd>
          </div>
        </dl>

        <div>
          <label
            htmlFor="att-resolve-out-time"
            className="block text-sm font-bold text-slate-700 mb-1"
          >
            下班時間（必填）
          </label>
          <input
            id="att-resolve-out-time"
            ref={outRef}
            type="time"
            value={outHm}
            onChange={(e) => setOutHm(e.target.value)}
            data-testid="att-resolve-out-time"
            aria-invalid={!!errors.out}
            aria-describedby={errors.out ? 'att-resolve-out-error' : 'att-resolve-preview'}
            className={`w-full min-h-[44px] px-3 border rounded-lg focus:ring-2 focus:ring-blue-500 ${
              errors.out ? 'border-red-400' : 'border-slate-300'
            }`}
          />
          {errors.out && (
            <p
              id="att-resolve-out-error"
              role="alert"
              data-testid="att-resolve-out-error"
              className="mt-1 text-sm text-red-600"
            >
              {errors.out}
            </p>
          )}
          <label className="mt-2 inline-flex items-center gap-2 min-h-[44px] text-sm font-bold text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={nextDay}
              onChange={(e) => setNextDay(e.target.checked)}
              data-testid="att-resolve-next-day"
              className="w-5 h-5"
            />
            下班在隔天（跨午夜的班）
          </label>
          <p
            id="att-resolve-preview"
            role="status"
            data-testid="att-resolve-preview"
            data-kind={preview.kind}
            className={`text-sm ${
              preview.kind === 'ok'
                ? 'text-emerald-700 font-bold'
                : preview.kind === 'invalid'
                  ? 'text-amber-700'
                  : 'text-slate-500'
            }`}
          >
            {preview.kind === 'ok' && `本班 ${fmtDurationZh(preview.minutes)}`}
            {preview.kind === 'empty' && '填入下班時間後，這裡會顯示本班時數（不會代你填）'}
            {preview.kind === 'invalid' &&
              (preview.reason === 'not-after'
                ? '下班要晚於上班（跨日請勾「下班在隔天」）'
                : '時間格式有誤，請重新選擇')}
          </p>
          {longWarning && (
            <p
              role="status"
              data-testid="att-resolve-long-warning"
              className="mt-1 text-sm text-amber-700 font-bold"
            >
              {longWarning}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="att-resolve-reason"
            className="block text-sm font-bold text-slate-700 mb-1"
          >
            補登原因（必填）
          </label>
          <div className="flex flex-wrap gap-2 mb-2">
            {RESOLVE_REASON_CHIPS.map((c, i) => (
              <button
                key={c}
                type="button"
                data-testid={`att-resolve-reason-chip-${i}`}
                onClick={() => setReason(c)}
                className="min-h-[44px] px-3 rounded-full border border-slate-300 bg-white text-sm font-bold text-slate-700 hover:bg-slate-50"
              >
                {c}
              </button>
            ))}
          </div>
          <textarea
            id="att-resolve-reason"
            ref={reasonRef}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            data-testid="att-resolve-reason"
            placeholder="例如：忘記簽退，已與本人確認下班時間"
            aria-invalid={!!errors.reason}
            aria-describedby={errors.reason ? 'att-resolve-reason-error' : undefined}
            className={`w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 ${
              errors.reason ? 'border-red-400' : 'border-slate-300'
            }`}
          />
          {errors.reason && (
            <p
              id="att-resolve-reason-error"
              role="alert"
              data-testid="att-resolve-reason-error"
              className="mt-1 text-sm text-red-600"
            >
              {errors.reason}
            </p>
          )}
        </div>

        {errors.form && (
          <div
            ref={formErrRef}
            role="alert"
            data-testid="att-resolve-error"
            className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700"
          >
            {errors.form}
          </div>
        )}
      </form>
    </BottomSheet>
  );
}
