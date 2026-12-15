import { useState } from 'react';
import { Check, Loader2, X as XIcon } from 'lucide-react';
import { BottomSheet } from '../leave/parts/BottomSheet';
import { fmtDurationZh, fmtHm } from './attendanceModel';
import {
  PunchFixReviewItem,
  REJECT_REASON_CHIPS,
  fmtFixDateTime,
  resolveReason,
} from './punchFixModel';
import { PunchStatusChip } from './PunchStatusChip';

const btn =
  'min-h-[44px] px-4 rounded-lg font-bold text-sm transition inline-flex items-center justify-center gap-1 whitespace-nowrap';

/** 黃標文字（只有兩種：工時太長；與當天已核准的請假或排休衝突） */
export function punchFlagTexts(fix: PunchFixReviewItem): string[] {
  const out: string[] = [];
  if (fix.flags.includes('LONG')) out.push('工時超過 14 小時');
  if (fix.flags.includes('DAY_CONFLICT')) {
    out.push(fix.dayInfo === 'OFF_DUTY' ? '當天排休' : '當天已請假');
  }
  return out;
}

interface CardProps {
  fix: PunchFixReviewItem;
  userName: string;
  deptName: string;
  /** 確認中，或批次批准進行中：按鈕鎖住 */
  busy: boolean;
  /** 卡片內的提示（例如部分重疊的說明、上班時間被改）；沒有就不顯示 */
  note?: string;
  onApprove: () => void;
  onReject: () => void;
}

/** 「待我審核」裡的補登卡片：誰、哪一天、時間與工時、原因最顯眼；黃標與其他資訊是輔助 */
export function PunchFixReviewCard({
  fix,
  userName,
  deptName,
  busy,
  note,
  onApprove,
  onReject,
}: CardProps) {
  const pending = fix.status === 'PENDING';
  const flags = punchFlagTexts(fix);
  const waiting = fix.waitingDays >= 1 ? `已等 ${fix.waitingDays} 天` : '今天送出';
  return (
    <div
      data-testid="punch-card"
      data-punch-id={fix.id}
      data-status={fix.status}
      className="bg-white rounded-xl border border-slate-200 p-4 space-y-2"
    >
      <div className="min-w-0 flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="font-bold text-slate-800 break-words">{userName}</h3>
        <span className="text-sm text-slate-500">{deptName}</span>
        <span className="px-2 py-0.5 rounded text-xs font-bold bg-slate-100 text-slate-700">
          補登
        </span>
        <PunchStatusChip status={fix.status} audience="reviewer" />
      </div>

      <p className="text-sm text-slate-700 break-words flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span>
          <span className="whitespace-nowrap font-bold">{fmtFixDateTime(fix.clockIn)}</span>
          {' → '}
          <span className="whitespace-nowrap font-bold">{fmtFixDateTime(fix.clockOut)}</span>
        </span>
        <span data-testid="punch-duration" className="whitespace-nowrap font-bold text-slate-800">
          共 {fmtDurationZh(fix.minutes)}
        </span>
      </p>
      <p data-testid="punch-reason" className="text-sm text-slate-800 break-words">
        <span className="text-slate-500">原因：</span>
        {fix.reason}
      </p>

      {flags.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {flags.map((t) => (
            <span
              key={t}
              data-testid="punch-flag"
              className="px-2 py-0.5 rounded text-xs font-bold bg-amber-100 text-amber-900"
            >
              {t}
            </span>
          ))}
        </div>
      )}

      <div className="text-xs text-slate-500 space-y-0.5">
        <p className="flex flex-wrap gap-x-3 gap-y-0.5">
          <span>
            {fix.kind === 'FULL_DAY' ? '整班補登（原本沒有這一班）' : '漏打下班卡'}
            {fix.selfHandled && '，自行處理'}
          </span>
          {pending && (
            <span
              data-testid="punch-waiting"
              className={fix.overdue ? 'font-bold text-red-700' : undefined}
            >
              {waiting}
            </span>
          )}
          <span data-testid="punch-recent">近 30 天已補登 {fix.recentCount} 次</span>
        </p>
        {fix.dayInfo === 'LEAVE_HALF' && <p data-testid="punch-day-info">當天有請半天假</p>}
        {fix.sameDayShifts.map((iso) => (
          <p key={iso} data-testid="punch-same-day">
            當天另有一班 {fmtHm(iso)} 上班
          </p>
        ))}
      </div>

      {fix.status === 'APPROVED' && fix.decidedByName && (
        <p className="text-xs text-slate-500">確認人：{fix.decidedByName}</p>
      )}
      {fix.status === 'REJECTED' && (
        <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-sm">
          <span className="font-bold text-slate-700">退回理由：</span>
          <span className="text-slate-600 break-words">{fix.decisionNote || '（沒有寫理由）'}</span>
        </div>
      )}

      {note && (
        <div
          role="alert"
          data-testid="punch-note"
          className="p-3 bg-orange-50 border border-orange-200 rounded-lg text-sm text-orange-800 break-words"
        >
          {note}
        </div>
      )}

      {pending && (
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            data-testid="punch-approve"
            disabled={busy}
            onClick={onApprove}
            className={`${btn} flex-1 sm:flex-none bg-blue-600 text-white hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500`}
          >
            {busy ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Check className="w-4 h-4" aria-hidden="true" />
            )}
            確認
          </button>
          <button
            type="button"
            data-testid="punch-reject"
            disabled={busy}
            onClick={onReject}
            className={`${btn} flex-1 sm:flex-none bg-slate-100 text-slate-700 hover:bg-slate-200 disabled:opacity-50`}
          >
            <XIcon className="w-4 h-4" aria-hidden="true" />
            退回
          </button>
        </div>
      )}
    </div>
  );
}

interface RejectProps {
  fix: PunchFixReviewItem;
  userName: string;
  submitting: boolean;
  error: string | null;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}

/** 退回面板：要選理由；選「其他」才要打字 */
export function PunchRejectSheet({
  fix,
  userName,
  submitting,
  error,
  onConfirm,
  onClose,
}: RejectProps) {
  const [chip, setChip] = useState('');
  const [other, setOther] = useState('');
  const reason = resolveReason(chip, other);
  return (
    <BottomSheet
      title="退回補登申請"
      testId="punch-reject-sheet"
      size="md"
      onClose={onClose}
      dismissible={!submitting}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="min-h-[44px] px-4 rounded-lg font-bold bg-slate-200 text-slate-700 hover:bg-slate-300 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="punch-reject-confirm"
            onClick={() => onConfirm(reason)}
            disabled={!reason || submitting}
            className="flex-1 min-h-[44px] rounded-lg font-bold bg-red-600 text-white hover:bg-red-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {submitting ? '送出中' : '確定退回'}
          </button>
        </div>
      }
    >
      <p className="text-sm text-slate-700 mb-3 break-words">
        <span className="font-bold mr-2">{userName}</span>
        {fmtFixDateTime(fix.clockIn)} → {fmtFixDateTime(fix.clockOut)}
      </p>
      <div className="text-sm font-bold text-slate-700 mb-2">退回理由（必填）</div>
      <div className="flex flex-wrap gap-2 mb-2" role="group" aria-label="退回理由">
        {REJECT_REASON_CHIPS.map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={chip === c}
            disabled={submitting}
            onClick={() => setChip(c)}
            className={`min-h-[44px] px-3 rounded-full border text-sm font-bold ${
              chip === c
                ? 'bg-blue-600 border-blue-600 text-white'
                : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
            }`}
          >
            {c}
          </button>
        ))}
      </div>
      {chip === '其他' && (
        <textarea
          data-testid="punch-reject-text"
          aria-label="其他退回理由"
          rows={2}
          maxLength={200}
          value={other}
          onChange={(e) => setOther(e.target.value)}
          placeholder="請寫下退回理由"
          className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500"
        />
      )}
      {error && (
        <p
          role="alert"
          data-testid="punch-reject-error"
          className="mt-2 text-sm text-red-600 break-words"
        >
          {error}
        </p>
      )}
    </BottomSheet>
  );
}
