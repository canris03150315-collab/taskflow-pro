/** 清單載入中的骨架（不放任何文字，只給螢幕閱讀器一個名稱） */
export function ListSkeleton() {
  return (
    <div data-testid="list-skeleton" role="status" aria-label="載入清單" className="space-y-3">
      {[0, 1, 2].map((i) => (
        <div
          key={i}
          className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 animate-pulse"
        >
          <div className="h-4 w-1/3 bg-slate-200 rounded" />
          <div className="h-4 w-2/3 bg-slate-100 rounded" />
          <div className="h-11 w-24 bg-slate-100 rounded-lg" />
        </div>
      ))}
    </div>
  );
}
