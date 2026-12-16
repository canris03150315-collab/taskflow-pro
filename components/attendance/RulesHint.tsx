import { useEffect, useRef, useState } from 'react';
import { Info } from 'lucide-react';
import { api } from '../../services/api';

interface RulesHintProps {
  /** 待處理的部門（hasRule===false 且沒被標記），含人數；由 pendingRuleDepts 算好 */
  pending: Array<{ id: string; count: number }>;
  getDeptName: (deptId: string) => string;
  /** 「設時間」：開設定面板並把焦點放在該部門的時間欄 */
  onSetTime: (deptId: string) => void;
  /** 標記或復原成功、或遇到 409 之後通知外層重抓（就是 TodayBoard 的 load(true)，不看結果） */
  onChanged: () => void;
}

// 本地記錄：剛標記（顯示復原列）或剛復原（顯示兩顆按鈕的列）。每一列的狀態由元件自己記，
// 不依賴重新載入是否成功。
type Local = { count: number; kind: 'marked' | 'restored' };

const MSG_MS = 6000;

/**
 * 今日出勤總覽的黃色提示（只給 BOSS／MANAGER）：列出還沒設上班時間的部門，
 * 每列可「設時間」或直接「不用設時間」；標記後留一列「已標為不用設時間［復原］」。
 * 外層用 key={filterDept} 讓切換部門時整個重來。
 */
export function RulesHint({ pending, getDeptName, onSetTime, onChanged }: RulesHintProps) {
  const [local, setLocal] = useState<Record<string, Local>>({});
  const [busy, setBusy] = useState<Record<string, 'mark' | 'undo'>>({});
  const [rowErr, setRowErr] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [live, setLive] = useState('');
  const msgTimer = useRef<number | null>(null);
  const busyRef = useRef<Record<string, boolean>>({});

  useEffect(
    () => () => {
      if (msgTimer.current !== null) window.clearTimeout(msgTimer.current);
    },
    []
  );

  const showMsg = (text: string) => {
    setMsg(text);
    setLive(text);
    if (msgTimer.current !== null) window.clearTimeout(msgTimer.current);
    msgTimer.current = window.setTimeout(() => setMsg(null), MSG_MS);
  };

  // 重新載入後 pending 已含剛復原的部門：丟掉本地記錄，之後都以 pending 為準
  useEffect(() => {
    const ids = new Set(pending.map((p) => p.id));
    setLocal((prev) => {
      const stale = Object.keys(prev).filter((id) => prev[id].kind === 'restored' && ids.has(id));
      if (stale.length === 0) return prev;
      const next = { ...prev };
      for (const id of stale) delete next[id];
      return next;
    });
  }, [pending]);

  const dropLocal = (id: string) =>
    setLocal((prev) => {
      const { [id]: _gone, ...rest } = prev;
      return rest;
    });

  const nameOf = (id: string) => (id ? getDeptName(id) || id : '未指定部門');

  const run = async (id: string, kind: 'mark' | 'undo', count: number) => {
    if (busyRef.current[id]) return;
    busyRef.current[id] = true;
    setBusy((p) => ({ ...p, [id]: kind }));
    setRowErr((p) => {
      const { [id]: _e, ...rest } = p;
      return rest;
    });
    try {
      await api.attendance.setNoFixedHours(id, { noFixedHours: kind === 'mark' });
      if (kind === 'mark') {
        setLocal((p) => ({ ...p, [id]: { count, kind: 'marked' } }));
        setLive(`已標為不用設時間：${nameOf(id)}`);
      } else {
        // 立刻換回兩顆按鈕的列，不等重新載入
        setLocal((p) => ({ ...p, [id]: { count, kind: 'restored' } }));
        setLive(`已復原：${nameOf(id)} 回到還沒設定上班時間`);
      }
      onChanged();
    } catch (e: any) {
      if (e?.status === 409) {
        // 別人剛替這個部門設了時間：訊息放最上方（這一列此時已不該再出現），移除本地記錄並重新載入
        showMsg(e?.message || '這個部門剛才已被設定，已重新載入');
        dropLocal(id);
        onChanged();
      } else {
        setRowErr((p) => ({ ...p, [id]: e?.message || '儲存失敗，請再試一次' }));
      }
    } finally {
      busyRef.current[id] = false;
      setBusy((p) => {
        const { [id]: _b, ...rest } = p;
        return rest;
      });
    }
  };

  // 「剛復原」的本地記錄：pending 已含該部門就丟掉本地的（改用 pending 的）；還沒含就用本地的顯示
  const pendingIds = new Set(pending.map((p) => p.id));
  const restoredOnly = Object.keys(local)
    .filter((id) => local[id].kind === 'restored' && !pendingIds.has(id))
    .map((id) => ({ id, count: local[id].count }));
  // 「剛標記」的列不論 pending 有沒有它都只顯示復原列
  const markedIds = Object.keys(local).filter((id) => local[id].kind === 'marked');
  const todoRows = [...pending.filter((p) => local[p.id]?.kind !== 'marked'), ...restoredOnly];

  const renderRow = (id: string, count: number, undo: boolean) => {
    const b = busy[id];
    const err = rowErr[id];
    return (
      <li
        key={id}
        data-testid={`att-rules-hint-row-${id}`}
        className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
      >
        <div className="min-w-0 break-words">
          <span className="font-bold">{nameOf(id)}</span>
          <span className="ml-1">（{count} 人）</span>
          {undo && (
            <span className="block sm:inline sm:ml-2 font-bold text-green-800 whitespace-nowrap">
              已標為不用設時間
            </span>
          )}
          {err && (
            <p role="alert" className="mt-1 text-sm text-red-700">
              {err}
            </p>
          )}
        </div>
        {undo ? (
          <button
            type="button"
            data-testid={`att-rules-hint-undo-${id}`}
            disabled={!!b}
            onClick={() => void run(id, 'undo', count)}
            className="min-h-[44px] px-4 rounded-lg border border-slate-400 bg-white font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-60 sm:shrink-0"
          >
            {b === 'undo' ? '復原中…' : '復原'}
          </button>
        ) : id ? (
          <div className="flex gap-2 sm:shrink-0">
            <button
              type="button"
              data-testid={`att-rules-hint-set-${id}`}
              disabled={!!b}
              onClick={() => onSetTime(id)}
              className="flex-1 sm:flex-none min-h-[44px] px-4 rounded-lg border border-amber-400 bg-white font-bold text-amber-900 whitespace-nowrap hover:bg-amber-100 disabled:opacity-60"
            >
              設時間
            </button>
            <button
              type="button"
              data-testid={`att-rules-hint-nofixed-${id}`}
              disabled={!!b}
              onClick={() => void run(id, 'mark', count)}
              className="flex-1 sm:flex-none min-h-[44px] px-4 rounded-lg border border-amber-400 bg-white font-bold text-amber-900 whitespace-nowrap hover:bg-amber-100 disabled:opacity-60"
            >
              {b === 'mark' ? '處理中…' : '不用設時間'}
            </button>
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <div
      data-testid="att-rules-hint-wrap"
      className={msg || todoRows.length > 0 || markedIds.length > 0 ? 'space-y-2' : '!mt-0'}
    >
      {msg && (
        <p
          data-testid="att-rules-hint-msg"
          className="rounded-lg border border-orange-200 bg-orange-50 px-3 py-2 text-sm font-bold text-orange-800"
        >
          {msg}
        </p>
      )}
      {todoRows.length > 0 && (
        <div
          role="note"
          data-testid="att-rules-hint"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm text-amber-900"
        >
          <p className="flex items-start gap-2 font-bold">
            <Info className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
            <span>還有 {todoRows.length} 個部門沒設定上班時間，這些部門不會判遲到、沒到</span>
          </p>
          <ul className="mt-1 space-y-1">{todoRows.map((r) => renderRow(r.id, r.count, false))}</ul>
        </div>
      )}
      {markedIds.length > 0 && (
        <ul className="space-y-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900">
          {markedIds.map((id) => renderRow(id, local[id].count, true))}
        </ul>
      )}
      {/* 常駐、看不見的狀態區：標記、復原、409 的文字寫進這裡，讓讀屏念出 */}
      <div role="status" data-testid="att-rules-hint-live" className="sr-only">
        {live}
      </div>
    </div>
  );
}
