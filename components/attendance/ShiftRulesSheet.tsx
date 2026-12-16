import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { DepartmentDef } from '../../types';
import { api } from '../../services/api';
import { useToast } from '../Toast';
import { flattenDepartments } from '../../utils/departmentUtils';
import { BottomSheet } from '../leave/parts/BottomSheet';
import { ShiftRule, parseHm } from './attendanceModel';

interface ShiftRulesSheetProps {
  departments: DepartmentDef[];
  onClose: () => void;
  /** 有儲存任何變更後通知外層重抓今日名單 */
  onSaved: () => void;
  /** 開啟後第一次載入完成時，把這個部門的時間欄捲進畫面並 focus（該部門已標記就 focus 勾選框） */
  focusDeptId?: string;
}

interface Draft {
  start: string; // 'HH:mm' 或空白（＝不設定）
  grace: string; // 字串，送出時轉整數
  noFixed: boolean; // 勾選「不用設時間」；勾了時 start／grace 的草稿值留著，只是停用並顯示空白
}

/**
 * 上班時間設定面板（計畫 4.8、4.9；只有 BOSS／MANAGER 看得到入口）：
 * 每個部門各自設定上班時間與寬限分鐘；留白＝不設定（不判遲到、不算沒到）。
 */
export function ShiftRulesSheet({
  departments,
  onClose,
  onSaved,
  focusDeptId,
}: ShiftRulesSheetProps) {
  const toast = useToast();
  const flat = useMemo(() => flattenDepartments(departments), [departments]);
  const [original, setOriginal] = useState<Record<string, ShiftRule>>({});
  // 開啟（上次載入）時已標記「不用設時間」的部門；標記部門不會出現在 original
  const [originalNoFixed, setOriginalNoFixed] = useState<Set<string>>(new Set());
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const focusedRef = useRef(false); // focusDeptId 只在第一次載入完成時處理一次

  const load = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const { rules, noFixedDepartments } = await api.attendance.getShiftRules();
      const map: Record<string, ShiftRule> = {};
      const d: Record<string, Draft> = {};
      const nf = new Set(noFixedDepartments);
      for (const r of rules) map[r.departmentId] = r;
      for (const dept of flat) {
        const r = map[dept.id];
        d[dept.id] = {
          start: r ? r.startTime : '',
          grace: r ? String(r.graceMinutes) : '0',
          noFixed: nf.has(dept.id),
        };
      }
      setOriginal(map);
      setOriginalNoFixed(nf);
      setDrafts(d);
    } catch (e: any) {
      setLoadError(e?.message || '無法載入目前的設定');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 第一次載入完成後，把 focusDeptId 那一列的欄位捲進畫面並 focus（只做一次；部分失敗後重載不再搶焦點）
  useEffect(() => {
    if (focusedRef.current || loading || loadError || !focusDeptId) return;
    focusedRef.current = true;
    const id = originalNoFixed.has(focusDeptId)
      ? `att-shift-nofixed-${focusDeptId}`
      : `att-shift-start-${focusDeptId}`;
    const el = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    if (el) {
      el.scrollIntoView({ block: 'center' });
      el.focus();
    }
  }, [loading, loadError, focusDeptId, originalNoFixed]);

  const setDraft = (id: string, patch: Partial<Draft>) =>
    setDrafts((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));

  const changedIds = flat
    .map((d) => d.id)
    .filter((id) => {
      const dr = drafts[id];
      if (!dr) return false;
      // 勾選狀態和開啟時不同＝有變更（勾了又取消就回到相同，不算）
      if (dr.noFixed !== originalNoFixed.has(id)) return true;
      if (dr.noFixed) return false; // 開啟時就已標記、現在仍勾著
      const o = original[id];
      if (!o) return dr.start !== '';
      return dr.start !== o.startTime || (dr.start !== '' && dr.grace !== String(o.graceMinutes));
    });

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busyRef.current) return;
    // 先在前端擋明顯錯誤，錯誤顯示在該部門那一列
    const errs: Record<string, string> = {};
    for (const id of changedIds) {
      const dr = drafts[id];
      if (dr.noFixed) continue; // 已勾「不用設時間」：不驗證時間與寬限
      if (dr.start === '') continue; // 取消設定
      if (parseHm(dr.start) === null) errs[id] = '上班時間格式有誤';
      const g = Number(dr.grace === '' ? '0' : dr.grace);
      if (!Number.isInteger(g) || g < 0 || g > 120) errs[id] = '寬限分鐘需為 0 到 120 的整數';
    }
    setRowErrors(errs);
    setFormError(null);
    if (Object.keys(errs).length > 0) return;
    if (changedIds.length === 0) {
      setFormError('沒有任何變更');
      return;
    }
    busyRef.current = true;
    setSaving(true);
    const failed: Record<string, string> = {};
    let okCount = 0;
    for (const id of changedIds) {
      const dr = drafts[id];
      try {
        if (dr.noFixed) {
          // 開啟時確實有時間才帶 replaceTime，後端據此允許蓋掉；否則遇到別人剛設的時間會回 409
          await api.attendance.setNoFixedHours(
            id,
            original[id] ? { noFixedHours: true, replaceTime: true } : { noFixedHours: true }
          );
        } else if (originalNoFixed.has(id) && dr.start === '') {
          // 標記 → 取消勾選、沒填時間：復原成沒設
          await api.attendance.setNoFixedHours(id, { noFixedHours: false });
        } else if (dr.start === '') {
          await api.attendance.setShiftRule(id, { startTime: null });
        } else {
          await api.attendance.setShiftRule(id, {
            startTime: dr.start,
            graceMinutes: Number(dr.grace === '' ? '0' : dr.grace),
          });
        }
        okCount += 1;
      } catch (err: any) {
        failed[id] = err?.message || '儲存失敗';
      }
    }
    busyRef.current = false;
    setSaving(false);
    if (okCount > 0) onSaved();
    if (Object.keys(failed).length > 0) {
      setRowErrors(failed);
      setFormError(`有 ${Object.keys(failed).length} 個部門儲存失敗，已儲存的部分不受影響`);
      await load();
      return;
    }
    toast.success('上班時間設定已儲存');
    onClose();
  };

  return (
    <BottomSheet
      title="上班時間設定"
      testId="att-shift-sheet"
      size="lg"
      onClose={onClose}
      dismissible={!saving}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            data-testid="att-shift-cancel"
            onClick={onClose}
            disabled={saving}
            className="min-h-[44px] px-4 rounded-lg font-bold bg-slate-200 text-slate-700 hover:bg-slate-300 disabled:opacity-50"
          >
            取消
          </button>
          <button
            type="submit"
            form="att-shift-form"
            data-testid="att-shift-save"
            disabled={saving || loading || !!loadError}
            className="flex-1 min-h-[44px] rounded-lg font-bold bg-blue-600 text-white hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
          >
            {saving && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {saving ? '儲存中' : '儲存'}
          </button>
        </div>
      }
    >
      <p data-testid="att-shift-hint" className="text-sm text-slate-600 mb-3">
        每個部門各自設定。晚於「上班時間＋寬限分鐘」才算遲到；沒設定的部門只顯示第一次打卡時間，不判遲到、不算沒到。忘記打卡的提醒不受影響。
        <span className="font-bold text-slate-800">跨午夜的夜班部門請勾「不用設時間」。</span>
        目前沒有人的部門不會提醒。
      </p>

      {loading && (
        <div
          data-testid="att-shift-loading"
          role="status"
          aria-label="載入設定"
          className="space-y-2"
        >
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-14 rounded-lg bg-slate-100 animate-pulse" />
          ))}
        </div>
      )}

      {!loading && loadError && (
        <div
          role="alert"
          data-testid="att-shift-load-error"
          className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700 flex items-center justify-between gap-2"
        >
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="min-h-[44px] px-3 rounded-lg border border-red-300 bg-white font-bold"
          >
            重新載入
          </button>
        </div>
      )}

      {!loading && !loadError && flat.length === 0 && (
        <p data-testid="att-shift-empty" className="text-sm text-slate-500 py-6 text-center">
          目前沒有任何部門可以設定
        </p>
      )}

      {!loading && !loadError && flat.length > 0 && (
        <form id="att-shift-form" onSubmit={submit} noValidate className="space-y-2">
          {flat.map((dept) => {
            const dr = drafts[dept.id] || { start: '', grace: '0', noFixed: false };
            const hadTime = original[dept.id];
            const err = rowErrors[dept.id];
            return (
              <div
                key={dept.id}
                data-testid={`att-shift-row-${dept.id}`}
                className="rounded-lg border border-slate-200 p-3"
              >
                <div
                  className="font-bold text-slate-800 text-sm mb-2"
                  style={{ paddingLeft: dept.depth * 12 }}
                >
                  {dept.name}
                  {dr.start === '' && !dr.noFixed && (
                    <span className="ml-2 text-xs font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded">
                      未設定
                    </span>
                  )}
                </div>
                <label
                  htmlFor={`att-shift-nofixed-${dept.id}`}
                  className="flex items-center gap-2 min-h-[44px] mb-2 cursor-pointer text-sm font-bold text-slate-700"
                >
                  <input
                    id={`att-shift-nofixed-${dept.id}`}
                    type="checkbox"
                    checked={dr.noFixed}
                    onChange={(e) => setDraft(dept.id, { noFixed: e.target.checked })}
                    data-testid={`att-shift-nofixed-${dept.id}`}
                    className="w-5 h-5 shrink-0 accent-blue-600"
                  />
                  <span>不用設時間（不判遲到、不算沒到）</span>
                </label>
                {dr.noFixed && hadTime && (
                  <p
                    role="status"
                    data-testid={`att-shift-nofixed-warn-${dept.id}`}
                    className="mb-2 text-sm text-amber-800"
                  >
                    儲存後會清除目前的 {hadTime.startTime}
                  </p>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor={`att-shift-start-${dept.id}`}
                      className="block text-xs font-bold text-slate-600 mb-1"
                    >
                      上班時間（留白＝不設定）
                    </label>
                    <input
                      id={`att-shift-start-${dept.id}`}
                      type="time"
                      value={dr.noFixed ? '' : dr.start}
                      disabled={dr.noFixed}
                      onChange={(e) => setDraft(dept.id, { start: e.target.value })}
                      data-testid={`att-shift-start-${dept.id}`}
                      className="w-full min-h-[44px] px-3 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100 disabled:text-slate-400"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor={`att-shift-grace-${dept.id}`}
                      className="block text-xs font-bold text-slate-600 mb-1"
                    >
                      寬限（分鐘，0–120）
                    </label>
                    <input
                      id={`att-shift-grace-${dept.id}`}
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={120}
                      step={1}
                      value={dr.noFixed ? '' : dr.grace}
                      disabled={dr.start === '' || dr.noFixed}
                      onChange={(e) => setDraft(dept.id, { grace: e.target.value })}
                      data-testid={`att-shift-grace-${dept.id}`}
                      className="w-full min-h-[44px] px-3 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 disabled:bg-slate-100 disabled:text-slate-400"
                    />
                  </div>
                </div>
                {err && (
                  <p
                    role="alert"
                    data-testid={`att-shift-error-${dept.id}`}
                    className="mt-2 text-sm text-red-600"
                  >
                    {err}
                  </p>
                )}
              </div>
            );
          })}
        </form>
      )}

      {formError && (
        <div
          role="alert"
          data-testid="att-shift-error"
          className="mt-3 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700"
        >
          {formError}
        </div>
      )}
    </BottomSheet>
  );
}
