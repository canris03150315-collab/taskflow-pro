interface RejectModalProps {
  rejectTarget: { kind: 'leave' | 'schedule'; id: string };
  rejectNotes: string;
  setRejectNotes: (notes: string) => void;
  closeRejectModal: () => void;
  handleConfirmReject: () => void;
  submitting: boolean;
}

export function RejectModal({
  rejectTarget,
  rejectNotes,
  setRejectNotes,
  closeRejectModal,
  handleConfirmReject,
  submitting,
}: RejectModalProps) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-sm animate-fade-in"
      onClick={closeRejectModal}
      role="dialog"
      aria-modal="true"
      data-testid="reject-modal"
    >
      <div
        className="bg-white rounded-2xl p-6 max-w-md w-full max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-2xl font-bold mb-4 text-slate-800">
          {rejectTarget.kind === 'leave' ? '駁回假期申請' : '駁回排假申請'}
        </h2>
        <label className="block text-sm font-bold text-slate-700 mb-2">駁回原因（必填）</label>
        <textarea
          value={rejectNotes}
          onChange={(e) => setRejectNotes(e.target.value)}
          rows={3}
          autoFocus
          data-testid="reject-notes"
          className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
          placeholder="請輸入駁回原因..."
        />
        <div className="flex gap-3 mt-6">
          <button
            onClick={handleConfirmReject}
            disabled={!rejectNotes.trim() || submitting}
            data-testid="reject-confirm"
            className="flex-1 px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition font-bold disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed"
          >
            確定駁回
          </button>
          <button
            onClick={closeRejectModal}
            className="px-4 py-2 bg-slate-200 text-slate-700 rounded-lg hover:bg-slate-300 transition font-bold"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
