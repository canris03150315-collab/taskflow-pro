import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { api } from '../../services/api';
import { dashCardInfo } from './attendanceModel';

interface TodayDashCardProps {
  /** 點卡片：到部門資料的今日出勤總覽 */
  onOpen: () => void;
  /** 主管看到「尚未設定」時要加「請經理設定」（主管自己不能設定） */
  isSupervisor?: boolean;
}

type Info = ReturnType<typeof dashCardInfo>;

/**
 * 主管首頁「今日出勤」小卡（D1）：沒到／遲到／待補登三個數字，只在載入時抓一次、不輪詢。
 * 抓不到就不顯示（首頁不該因為這張卡出錯）。
 */
export function TodayDashCard({ onOpen, isSupervisor = false }: TodayDashCardProps) {
  const [info, setInfo] = useState<Info | null>(null);

  useEffect(() => {
    let alive = true;
    api.attendance
      .getToday('ALL')
      .then((res) => {
        if (alive) setInfo(dashCardInfo(res.rows, res.summary, res.noFixedDepartments));
      })
      .catch(() => {
        /* 首頁小卡：失敗就不顯示 */
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!info) return null;

  const items: { id: string; label: string; value: number; tone: string }[] = [
    { id: 'overdue', label: '沒到', value: info.overdue, tone: 'text-red-700' },
    { id: 'late', label: '遲到', value: info.late, tone: 'text-orange-700' },
    { id: 'missing', label: '待補登（30 天）', value: info.missing, tone: 'text-amber-700' },
  ];

  return (
    <button
      type="button"
      data-testid="att-dash-card"
      onClick={onOpen}
      className="w-full sm:max-w-md text-left bg-white rounded-xl border border-slate-200 shadow-sm px-4 py-3 min-h-[44px] hover:bg-slate-50 flex items-center gap-3"
    >
      <div className="flex-1 min-w-0">
        <div className="text-sm font-bold text-slate-800 mb-1">今日出勤</div>
        <div className="flex items-baseline gap-4">
          {items.map((it) => {
            // 沒設定上班時間：沒到、遲到不是 0，是還不能判斷
            const unsetItem = info.unset && (it.id === 'overdue' || it.id === 'late');
            return (
              <div key={it.id} className="text-sm text-slate-600">
                <span>{it.label} </span>
                <span
                  data-testid={`att-dash-${it.id}`}
                  className={`font-bold ${unsetItem ? 'text-slate-500' : it.tone}`}
                >
                  {unsetItem ? '—' : it.value}
                </span>
              </div>
            );
          })}
        </div>
        {info.unset && (
          <div data-testid="att-dash-unset" className="text-xs text-slate-500 mt-1">
            {info.allNoFixed
              ? '不判遲到與沒到'
              : isSupervisor
                ? '尚未設定上班時間，請經理設定'
                : '尚未設定上班時間'}
          </div>
        )}
      </div>
      <ChevronRight className="w-5 h-5 text-slate-400 shrink-0" aria-hidden="true" />
    </button>
  );
}
