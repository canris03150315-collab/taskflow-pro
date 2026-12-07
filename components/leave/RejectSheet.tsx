import { Loader2 } from 'lucide-react';
import { BottomSheet } from './parts/BottomSheet';

interface RejectSheetProps {
  kind: 'leave' | 'schedule';
  notes: string;
  setNotes: (notes: string) => void;
  submitting: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

/** 駁回面板（請假與排休共用）：原因必填 */
export function RejectSheet({
  kind,
  notes,
  setNotes,
  submitting,
  onConfirm,
  onClose,
}: RejectSheetProps) {
  return (
    <BottomSheet
      title={kind === 'leave' ? '駁回假期申請' : '駁回排休申請'}
      testId="reject-modal"
      size="md"
      onClose={onClose}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 rounded-lg font-bold bg-slate-200 text-slate-700 hover:bg-slate-300"
          >
            取消
          </button>
          <button
            type="button"
            data-testid="reject-confirm"
            onClick={onConfirm}
            disabled={!notes.trim() || submitting}
            className="flex-1 min-h-[44px] rounded-lg font-bold bg-red-600 text-white hover:bg-red-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
          >
            {submitting && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {submitting ? '送出中' : '確定駁回'}
          </button>
        </div>
      }
    >
      <label htmlFor="reject-notes" className="block text-sm font-bold text-slate-700 mb-2">
        駁回原因（必填）
      </label>
      <textarea
        id="reject-notes"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        rows={3}
        autoFocus
        data-testid="reject-notes"
        className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
        placeholder="請輸入駁回原因"
      />
    </BottomSheet>
  );
}
