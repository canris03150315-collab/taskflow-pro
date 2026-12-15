import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { api } from '../../services/api';
import { BottomSheet } from '../leave/parts/BottomSheet';
import { useToast } from '../Toast';
import {
  ABSENCE_REPLY_LABEL,
  AbsenceReply,
  fmtDayLabel,
  isUncertainFailure,
} from './attendanceModel';
import { userErrorMessage, withSlowGuard } from './slowGuard';

interface Props {
  /** 整天沒打卡的那一天（YYYY-MM-DD） */
  date: string;
  onClose: () => void;
  /** 送出成功、或這一天已經不需要回覆（409）之後，重抓補登資料 */
  onChanged: () => void;
}

const NOTE_MAX = 200;
const CHOICES: AbsenceReply[] = ['LEAVE', 'OFF', 'OTHER'];

/**
 * 整天沒打卡：員工回覆「不是漏打」。
 * 只是告訴主管原因，不建立假單、不改出勤；送出後這一天不再提醒。
 */
export const AbsentReplySheet: React.FC<Props> = ({ date, onClose, onChanged }) => {
  const toast = useToast();
  const [reply, setReply] = useState<AbsenceReply | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const noteText = note.trim();
  const valid =
    reply !== null && (reply !== 'OTHER' || (noteText !== '' && noteText.length <= NOTE_MAX));

  const submit = async () => {
    if (busyRef.current || !valid || reply === null) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await withSlowGuard(
        api.attendance.fixes.absentReply(date, reply, reply === 'OTHER' ? noteText : undefined)
      );
      toast.success('已告訴主管');
      onChanged();
      onClose();
    } catch (e: unknown) {
      if (!mountedRef.current) return;
      // 503 且後端有帶自己的訊息（api.ts 把 JSON 的 error 放進 message；沒帶時是「API Error: …」）：顯示那一句。
      // 只在這個面板處理，其他畫面的 userErrorMessage／isUncertainFailure 不變；沒收到回應、逾時仍是「網路不穩」
      const status = (e as { status?: unknown } | null)?.status;
      const serverMsg = (e as { message?: unknown } | null)?.message;
      const ownMessage =
        status === 503 &&
        typeof serverMsg === 'string' &&
        serverMsg.trim() !== '' &&
        !serverMsg.startsWith('API Error:');
      setError(ownMessage ? (serverMsg as string) : userErrorMessage(e, '送出失敗，請稍後再試'));
      // 409（這一天已經處理過）或沒拿到回應（可能其實已寫入）：重抓，橫幅才會跟上最新狀態
      if (status === 409 || isUncertainFailure(e)) onChanged();
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  return (
    <BottomSheet
      title={`${fmtDayLabel(date)}不是漏打`}
      onClose={onClose}
      testId="absent-reply-sheet"
      size="md"
      dismissible={!busy}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            data-testid="absent-reply-cancel"
            onClick={onClose}
            disabled={busy}
            className="min-h-[44px] px-4 rounded-lg font-bold bg-slate-200 text-slate-700 hover:bg-slate-300 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="absent-reply-submit"
            onClick={() => void submit()}
            disabled={!valid || busy}
            className="flex-1 min-h-[44px] rounded-lg font-bold bg-blue-600 text-white hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {busy ? '送出中' : '送出'}
          </button>
        </div>
      }
    >
      <div className="space-y-4 pb-2">
        <p className="text-sm text-slate-600">
          主管會看到你的回覆，送出後不再提醒這一天。這不會建立假單。
        </p>

        <div role="radiogroup" aria-label="不是漏打的原因" className="space-y-2">
          {CHOICES.map((c) => {
            const on = reply === c;
            return (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={on}
                data-testid={`absent-reply-${c}`}
                disabled={busy}
                onClick={() => setReply(c)}
                className={`w-full min-h-[44px] px-3 rounded-lg border text-sm font-bold text-left flex items-center gap-2 disabled:opacity-50 ${
                  on
                    ? 'bg-blue-600 border-blue-600 text-white'
                    : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`inline-flex w-4 h-4 shrink-0 rounded-full border-2 items-center justify-center ${
                    on ? 'border-white' : 'border-slate-400'
                  }`}
                >
                  {on && <span className="w-2 h-2 rounded-full bg-white" />}
                </span>
                {ABSENCE_REPLY_LABEL[c]}
              </button>
            );
          })}
        </div>

        {reply === 'OTHER' && (
          <div>
            <label
              htmlFor="absent-reply-note"
              className="block text-sm font-bold text-slate-700 mb-1"
            >
              請寫下原因
            </label>
            <textarea
              id="absent-reply-note"
              data-testid="absent-reply-note"
              value={note}
              maxLength={NOTE_MAX}
              rows={3}
              disabled={busy}
              onChange={(e) => setNote(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white focus:ring-2 focus:ring-blue-500"
            />
            <p className="mt-1 text-xs text-slate-500 text-right">
              {note.length}/{NOTE_MAX}
            </p>
          </div>
        )}

        {error && (
          <div
            role="alert"
            data-testid="absent-reply-error"
            className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700"
          >
            {error}
          </div>
        )}
      </div>
    </BottomSheet>
  );
};
