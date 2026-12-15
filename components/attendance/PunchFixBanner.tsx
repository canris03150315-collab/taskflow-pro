import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { api } from '../../services/api';
import { useToast } from '../Toast';
import { showConfirm } from '../../utils/dialogService';
import { fmtDayLabel, fmtDurationZh, fmtHm, fmtMdHm } from './attendanceModel';
import { BannerItem, MyFixes, PunchFix, bannerItems, fmtFixDateTime } from './punchFixModel';
import { PunchStatusChip } from './PunchStatusChip';
import { userErrorMessage, withSlowGuard } from './slowGuard';
import type { PunchFixTarget } from './PunchFixSheet';
import { AbsentReplySheet } from './AbsentReplySheet';

interface Props {
  mine: MyFixes | null;
  onOpen: (target: PunchFixTarget) => void;
  /** 撤回、關閉結果之後，重抓補登資料 */
  onChanged: () => void;
}

const ROW_TONE: Record<BannerItem['kind'], string> = {
  rejected: 'bg-red-50 border-red-200 text-red-900',
  missing: 'bg-amber-50 border-amber-200 text-amber-900',
  absent: 'bg-amber-50 border-amber-200 text-amber-900',
  pending: 'bg-slate-50 border-slate-200 text-slate-800',
  result: 'bg-green-50 border-green-200 text-green-900',
};

const BTN =
  'min-h-[44px] px-3 rounded-lg border text-sm font-bold whitespace-nowrap disabled:opacity-50';
const BTN_MAIN = `${BTN} bg-slate-800 border-slate-800 text-white hover:bg-slate-700`;
const BTN_PLAIN = `${BTN} bg-white border-slate-300 text-slate-700 hover:bg-slate-50`;

const rangeText = (r: PunchFix) =>
  r.kind === 'FULL_DAY'
    ? `${fmtDayLabel(r.date)}${fmtHm(r.clockIn)} → ${fmtMdHm(r.clockOut)}`
    : `${fmtFixDateTime(r.clockIn)} → ${fmtMdHm(r.clockOut)}`;

/** 打卡卡片上方的補登橫幅：只顯示第一項，其餘折成「還有 N 筆」 */
export const PunchFixBanner: React.FC<Props> = ({ mine, onOpen, onChanged }) => {
  const toast = useToast();
  const [expanded, setExpanded] = useState(false);
  // 每一筆各自記忙碌狀態：同一筆進行中不可重送，不同筆互不阻擋（ref 防同一筆在重新渲染前連按）
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const busyRef = useRef<Set<string>>(new Set());
  const markBusy = (id: string) => {
    busyRef.current.add(id);
    setBusyIds(new Set(busyRef.current));
  };
  const clearBusy = (id: string) => {
    busyRef.current.delete(id);
    setBusyIds(new Set(busyRef.current));
  };
  // 「不是漏打」面板開著的那一天；資料更新讓橫幅沒有項目時，面板仍留到使用者關閉
  const [replyDate, setReplyDate] = useState<string | null>(null);
  // 撤回、關閉成功的那一筆先收起來：重抓回來之前它還在清單裡，不能再被按到
  const [doneKeys, setDoneKeys] = useState<ReadonlySet<string>>(new Set());
  const allItems = bannerItems(mine);
  const items = allItems.filter((b) => !doneKeys.has(b.key));
  // 資料更新後已經不在清單的編號就忘掉（同一張申請撤回後重送可能沿用同一個編號，不能一直藏著）
  useEffect(() => {
    setDoneKeys((prev) => {
      if (prev.size === 0) return prev;
      const live = new Set(allItems.map((b) => b.key));
      const next = new Set([...prev].filter((k) => live.has(k)));
      return next.size === prev.size ? prev : next;
    });
  }, [mine]); // eslint-disable-line react-hooks/exhaustive-deps
  const replySheet = replyDate && (
    <AbsentReplySheet date={replyDate} onClose={() => setReplyDate(null)} onChanged={onChanged} />
  );
  if (items.length === 0) return replySheet || null;
  const shown = expanded ? items : items.slice(0, 1);
  const rest = items.length - 1;

  const withdraw = async (r: PunchFix) => {
    if (busyRef.current.has(r.id)) return;
    markBusy(r.id);
    const ok = await showConfirm(
      r.kind === 'FULL_DAY'
        ? '撤回後這筆申請會取消，需要時可以重新補登。'
        : '撤回後這筆會回到「沒有下班卡」，可以重新補登。',
      {
        title: '撤回這筆補登？',
        confirmText: '撤回',
      }
    );
    if (!ok) {
      clearBusy(r.id);
      return;
    }
    try {
      await withSlowGuard(api.attendance.fixes.withdraw(r.id, r.version));
      setDoneKeys((p) => new Set(p).add(r.id));
      toast.success('已撤回');
    } catch (e: unknown) {
      toast.error(userErrorMessage(e, '撤回失敗，請稍後再試'));
    } finally {
      clearBusy(r.id);
      onChanged();
    }
  };

  const dismiss = async (r: PunchFix) => {
    if (busyRef.current.has(r.id)) return;
    markBusy(r.id);
    try {
      await withSlowGuard(api.attendance.fixes.seen(r.id));
      setDoneKeys((p) => new Set(p).add(r.id));
    } catch (e) {
      console.error('Failed to mark punch fix as seen', e);
    } finally {
      clearBusy(r.id);
      onChanged();
    }
  };

  return (
    <>
      <div role="status" data-testid="fix-banner" className="w-full mb-3 space-y-2 text-left">
        {shown.map((b) => {
          const r = b.request;
          return (
            <div
              key={b.key}
              data-kind={b.kind}
              className={`rounded-xl border px-3 py-2.5 text-sm ${ROW_TONE[b.kind]}`}
            >
              {b.kind === 'missing' && b.item && (
                <>
                  <div className="flex items-start gap-2 font-bold">
                    <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      {b.item.clockIn
                        ? `${fmtFixDateTime(b.item.clockIn)} 上班，沒有下班卡`
                        : `${fmtDayLabel(b.item.date)} 有一班沒有下班卡`}
                    </span>
                  </div>
                  <div className="mt-2">
                    <button
                      type="button"
                      data-testid="fix-open"
                      onClick={() =>
                        onOpen({ mode: 'record', recordId: b.item!.recordId, item: b.item! })
                      }
                      className={`${BTN_MAIN} w-full`}
                    >
                      補登下班時間
                    </button>
                  </div>
                </>
              )}

              {b.kind === 'absent' && b.date && (
                <>
                  <div className="flex items-start gap-2 font-bold">
                    <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{fmtDayLabel(b.date)}沒有打卡紀錄</span>
                  </div>
                  <p className="mt-1 text-xs">
                    忘了打卡請補登；那天請假或沒有班，請按「不是漏打」告訴主管
                  </p>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      data-testid="absent-fix"
                      onClick={() => onOpen({ mode: 'day', date: b.date })}
                      className={BTN_MAIN}
                    >
                      補登
                    </button>
                    <button
                      type="button"
                      data-testid="absent-not-missed"
                      onClick={() => setReplyDate(b.date!)}
                      className={BTN_PLAIN}
                    >
                      不是漏打
                    </button>
                  </div>
                </>
              )}

              {b.kind === 'pending' && r && (
                <>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <PunchStatusChip status={r.status} />
                    <span className="font-bold">{rangeText(r)}</span>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      data-testid="fix-edit"
                      onClick={() => onOpen({ mode: 'edit', requestId: r.id })}
                      className={BTN_PLAIN}
                    >
                      修改
                    </button>
                    <button
                      type="button"
                      data-testid="fix-withdraw"
                      disabled={busyIds.has(r.id)}
                      onClick={() => void withdraw(r)}
                      className={BTN_PLAIN}
                    >
                      撤回
                    </button>
                  </div>
                </>
              )}

              {b.kind === 'rejected' && r && (
                <>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <PunchStatusChip status={r.status} />
                    <span className="font-bold">{rangeText(r)}</span>
                  </div>
                  <div data-testid="fix-reject-note" className="mt-1">
                    退回理由：{r.decisionNote || '（主管沒有寫理由）'}
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      data-testid="fix-resend"
                      onClick={() => onOpen({ mode: 'edit', requestId: r.id })}
                      className={BTN_MAIN}
                    >
                      改完重送
                    </button>
                    <button
                      type="button"
                      data-testid="fix-withdraw"
                      disabled={busyIds.has(r.id)}
                      onClick={() => void withdraw(r)}
                      className={BTN_PLAIN}
                    >
                      撤回
                    </button>
                  </div>
                </>
              )}

              {b.kind === 'result' && r && (
                <>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <PunchStatusChip status={r.status} />
                    <span className="font-bold">
                      {r.status === 'APPROVED'
                        ? `${fmtDayLabel(r.date)}已確認，工時 ${fmtDurationZh(r.minutes)}`
                        : `${fmtDayLabel(r.date)}這一班主管已直接處理`}
                    </span>
                  </div>
                  <div className="mt-2">
                    <button
                      type="button"
                      data-testid="fix-dismiss"
                      disabled={busyIds.has(r.id)}
                      onClick={() => void dismiss(r)}
                      className={`${BTN_PLAIN} w-full`}
                    >
                      關閉
                    </button>
                  </div>
                </>
              )}
            </div>
          );
        })}
        {rest > 0 && (
          <button
            type="button"
            data-testid="fix-banner-more"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="w-full min-h-[44px] rounded-lg text-sm font-bold text-slate-600 underline underline-offset-2 hover:text-slate-800"
          >
            {expanded ? '收起' : `還有 ${rest} 筆`}
          </button>
        )}
      </div>
      {replySheet}
    </>
  );
};
