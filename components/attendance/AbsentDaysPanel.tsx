import React, { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react';
import {
  AbsentDay,
  absentBannerTitle,
  absentStatusText,
  displayName,
  fmtDayLabel,
} from './attendanceModel';

interface Props {
  days: AbsentDay[];
  getDeptName: (id: string) => string;
}

const PREVIEW = 5;

/** 主管端「整天沒打卡」橫幅：預設收合成單行；列出員工回覆與補登進度（不放操作鈕，代補用既有的直接補登） */
export const AbsentDaysPanel: React.FC<Props> = ({ days, getDeptName }) => {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const title = absentBannerTitle(days);
  if (!title) return null;

  // 日期新的在前；同一天依姓名排
  const sorted = [...days].sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      displayName(a.name).localeCompare(displayName(b.name), 'zh-TW')
  );
  const visible = all ? sorted : sorted.slice(0, PREVIEW);

  return (
    <section
      data-testid="att-absent-banner"
      aria-label="整天沒打卡"
      className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-bold text-amber-900 min-w-0">
          <AlertTriangle className="w-5 h-5 shrink-0" aria-hidden="true" />
          <span data-testid="att-absent-title" className="text-sm md:text-base">
            {title}
          </span>
        </div>
        <button
          type="button"
          data-testid="att-absent-toggle"
          aria-expanded={open}
          aria-controls="att-absent-list"
          aria-label={open ? '收起整天沒打卡清單' : '展開整天沒打卡清單'}
          onClick={() => setOpen((v) => !v)}
          className="min-h-[44px] min-w-[44px] px-2 shrink-0 inline-flex items-center justify-center gap-1 text-sm font-bold text-amber-900 sm:underline sm:underline-offset-2"
        >
          <span className="hidden sm:inline">{open ? '收起' : '展開'}</span>
          {open ? (
            <ChevronDown className="w-4 h-4" aria-hidden="true" />
          ) : (
            <ChevronRight className="w-4 h-4" aria-hidden="true" />
          )}
        </button>
      </div>
      {open && (
        <>
          <ul id="att-absent-list" className="mt-1 mb-1.5 space-y-2">
            {visible.map((d) => (
              <li
                key={`${d.userId}-${d.date}`}
                data-testid={`att-absent-${d.userId}-${d.date}`}
                className="bg-white rounded-lg border border-amber-200 px-3 py-2 text-sm text-slate-800 break-words"
              >
                <span className="font-bold">{displayName(d.name)}</span>
                <span className="text-slate-500 text-xs ml-2">
                  {d.department ? getDeptName(d.department) : ''}
                </span>
                <span className="ml-2 font-mono">{fmtDayLabel(d.date)}</span>
                <span className="block sm:inline sm:ml-2 text-xs font-bold text-slate-600 whitespace-pre-wrap break-words">
                  {absentStatusText(d)}
                </span>
              </li>
            ))}
          </ul>
          {sorted.length > PREVIEW && (
            <button
              type="button"
              data-testid="att-absent-more"
              onClick={() => setAll((v) => !v)}
              className="mb-1 min-h-[44px] px-3 text-sm font-bold text-amber-900 underline underline-offset-2"
            >
              {all ? '收合' : `顯示全部 ${sorted.length} 筆`}
            </button>
          )}
        </>
      )}
    </section>
  );
};
