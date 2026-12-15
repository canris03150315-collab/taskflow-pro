import React, { useEffect, useRef, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { api } from '../../services/api';
import { BottomSheet } from '../leave/parts/BottomSheet';
import { addDaysStr, fmtDayLabel, fmtHm } from './attendanceModel';
import { withSlowGuard } from './slowGuard';
import {
  APPLY_WINDOW_DAYS,
  FIX_REASON_CHIPS,
  FixTarget,
  MissingItem,
  MyFixes,
  PunchFix,
  attemptSuggestion,
  autoNextDay,
  buildFixTimes,
  buildIso,
  checkApplyDate,
  currentFixedClockIn,
  fixTimeError,
  fmtFixDateTime,
  initialDayChoice,
  outsideBannerWindow,
  previewFix,
  quickDays,
  requestOutFields,
  requestReasonFields,
  resolveReason,
  resolveTarget,
  submitOutcome,
} from './punchFixModel';

/**
 * 面板要處理哪一筆（只存編號；每次用最新資料取內容與版本號）：
 *  - record：補某筆漏下班卡。item 只給 HAS_MISSING 回來、不在清單內（超過橫幅回看天數）的紀錄用；
 *    attemptedAt＝剛才按下班的時間（下班時被判定超過 13 小時）；countPrompt＝打卡後自動跳出，關閉才算 1 次
 *  - edit：修改等確認的申請、或退回後重送
 *  - day：補登打卡（早上忘了打上班卡、或整天忘了打）
 */
export type PunchFixTarget =
  | {
      mode: 'record';
      recordId: string;
      item?: MissingItem;
      attemptedAt?: string;
      countPrompt?: boolean;
    }
  | { mode: 'edit'; requestId: string }
  | { mode: 'day'; /** 從「整天沒打卡」橫幅進來時先選好的日期 */ date?: string };

interface Props {
  target: PunchFixTarget;
  /** 最新補登資料與重抓函式（來自 usePunchFixes） */
  mine: MyFixes | null;
  refresh: () => Promise<MyFixes | null>;
  /** 打卡剛成功時，面板最上面顯示「今天 08:30 已上班」 */
  justClockedInAt?: string | null;
  onClose: () => void;
  /** 老闆送出即生效：斷線後重抓發現那筆漏卡已經處理完，要當成已補登，不是錯誤 */
  immediate?: boolean;
  /** 送出成功（request 為 null＝斷線但伺服器已收到；how 為 'applied'＝那一班已經補登完成） */
  onSubmitted: (request: PunchFix | null, how?: 'applied') => void;
}

const REASON_KEYS = ['forgot', 'battery', 'system', 'other'];
const NET_RETRY_MESSAGE = '網路不穩，尚未送出，請再試一次';
const OPEN_STATUS = ['PENDING', 'REJECTED'];

interface Form {
  hhmm: string;
  nextDay: boolean;
  nextDayTouched: boolean;
  chip: string;
  other: string;
  inHm: string;
  dayChoice: 'today' | 'yesterday' | 'other' | null;
  otherDate: string;
}

const emptyForm = (): Form => ({
  hhmm: '',
  nextDay: false,
  nextDayTouched: false,
  chip: '',
  other: '',
  inHm: '',
  dayChoice: null,
  otherDate: '',
});

function formFromRequest(r: PunchFix): Form {
  const out = requestOutFields(r);
  const reason = requestReasonFields(r.reason);
  return {
    ...emptyForm(),
    hhmm: out.hhmm === '—' ? '' : out.hhmm,
    nextDay: out.nextDay,
    nextDayTouched: true,
    chip: reason.chip,
    other: reason.other,
    inHm: fmtHm(r.clockIn, r.date) === '—' ? '' : fmtHm(r.clockIn, r.date),
  };
}

const inputCls =
  'w-full min-h-[44px] px-3 border border-slate-300 rounded-lg bg-white focus:ring-2 focus:ring-blue-500';
const toggleCls = (on: boolean) =>
  `flex-1 min-h-[44px] px-3 rounded-lg border text-sm font-bold ${
    on
      ? 'bg-blue-600 border-blue-600 text-white'
      : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
  }`;

export const PunchFixSheet: React.FC<Props> = ({
  target,
  mine,
  refresh,
  justClockedInAt,
  immediate,
  onClose,
  onSubmitted,
}) => {
  const [cur, setCur] = useState<PunchFixTarget>(target);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const [error, setError] = useState<string | null>(null);

  // ---- 現在這一筆的最新內容（每次 render 都從最新資料取，版本號變了也跟著變）----
  const recordStub =
    cur.mode === 'record'
      ? ({
          recordId: cur.recordId,
          date: '',
          clockIn: null,
          promptCount: 0,
          request: null,
        } as MissingItem)
      : null;
  const resolvedRecord = recordStub
    ? (resolveTarget(recordStub, mine) as MissingItem | null)
    : null;
  const recordItem: MissingItem | null =
    cur.mode === 'record'
      ? (resolvedRecord ??
        (cur.item && (mine === null || outsideBannerWindow(cur.item.date, nowMs))
          ? cur.item
          : null))
      : null;
  // 那筆漏卡已經有申請：照修改處理（用申請的版本號）
  const requestOfRecord = recordItem?.request ?? null;
  const resolvedEdit =
    cur.mode === 'edit'
      ? (resolveTarget({ id: cur.requestId } as PunchFix, mine) as PunchFix | null)
      : null;
  const editReq: PunchFix | null =
    cur.mode === 'edit'
      ? resolvedEdit
      : requestOfRecord && OPEN_STATUS.includes(requestOfRecord.status)
        ? requestOfRecord
        : null;

  const stale =
    cur.mode === 'record'
      ? !recordItem
      : cur.mode === 'edit'
        ? !editReq || !OPEN_STATUS.includes(editReq.status)
        : false;

  const dayLike = cur.mode === 'day' || (!!editReq && editReq.kind === 'FULL_DAY');
  const fixedIn = !dayLike; // 上班時間是唯讀的（漏下班卡）

  // ---- 表單：只在開啟時用目標初始化；之後資料變動不覆蓋使用者已填的內容 ----
  const [form, setForm] = useState<Form>(() =>
    editReq
      ? formFromRequest(editReq)
      : cur.mode === 'day' && cur.date
        ? { ...emptyForm(), ...initialDayChoice(cur.date, Date.now()) }
        : emptyForm()
  );
  const patch = (p: Partial<Form>) => setForm((f) => ({ ...f, ...p }));

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // 「現在台灣時間」每 15 秒更新
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  // ---- 日期與上班時間 ----
  const days = quickDays(nowMs);
  const dayDate =
    cur.mode === 'day'
      ? form.dayChoice === 'today'
        ? days.today
        : form.dayChoice === 'yesterday'
          ? days.yesterday
          : form.dayChoice === 'other'
            ? form.otherDate
            : ''
      : editReq
        ? editReq.date
        : (recordItem?.date ?? '');
  const dateErr = cur.mode === 'day' && dayDate ? checkApplyDate(dayDate, nowMs) : null;
  const corrupt = fixedIn && !stale && !!recordItem && recordItem.clockIn === null;
  // 漏下班卡的上班時間：用那筆紀錄「目前」的（主管確認前可能被改過），找不到才用申請裡的
  const fixedInIso = currentFixedClockIn(editReq, recordItem, mine);
  const clockInIso: string | null = fixedIn
    ? fixedInIso
    : dayDate && !dateErr
      ? buildIso(dayDate, form.inHm)
      : null;
  const dateForTimes = fixedIn ? (editReq?.date ?? recordItem?.date ?? '') : dayDate;

  const times = clockInIso
    ? buildFixTimes({ clockInIso, date: dateForTimes, hhmm: form.hhmm, nextDay: form.nextDay })
    : null;
  const timeErr = times ? fixTimeError(times.minutes, times.clockOutIso, nowMs) : null;
  const preview = clockInIso
    ? previewFix({ clockInIso, date: dateForTimes, hhmm: form.hhmm, nextDay: form.nextDay })
    : null;
  const reason = resolveReason(form.chip, form.other);
  const reasonTooLong = reason.length > 200;

  const valid =
    !stale &&
    !corrupt &&
    !busy &&
    !!times &&
    !timeErr &&
    !dateErr &&
    !!reason &&
    !reasonTooLong &&
    (fixedIn || (!!dayDate && !!clockInIso));

  const suggestion =
    cur.mode === 'record' && cur.attemptedAt && recordItem && recordItem.clockIn
      ? attemptSuggestion({
          clockInIso: recordItem.clockIn,
          date: recordItem.date,
          attemptedAt: cur.attemptedAt,
        })
      : null;

  // ---- 填寫 ----
  const setOutTime = (hhmm: string) => {
    setError(null);
    setForm((f) => {
      const nd = f.nextDayTouched ? f.nextDay : autoNextDay(clockInIso, dateForTimes, hhmm);
      return { ...f, hhmm, nextDay: nd };
    });
  };
  const setInTime = (inHm: string) => {
    setError(null);
    setForm((f) => {
      const iso = dayDate && !dateErr ? buildIso(dayDate, inHm) : null;
      const nd = f.nextDayTouched || !f.hhmm ? f.nextDay : autoNextDay(iso, dayDate, f.hhmm);
      return { ...f, inHm, nextDay: nd };
    });
  };
  const useAttempt = () => {
    if (!suggestion) return;
    setError(null);
    patch({ hhmm: suggestion.hhmm, nextDay: suggestion.nextDay, nextDayTouched: true });
  };

  // ---- 關閉 ----
  const requestClose = () => {
    if (busyRef.current) return;
    // 打卡後自動跳出的面板：按「晚點再補」、關閉鈕、Esc、點背景才算 1 次；橫幅打開的、下班時跳出的都不計
    if (cur.mode === 'record' && cur.countPrompt && !stale) {
      void api.attendance.fixes
        .prompt(cur.recordId)
        .catch((e) => console.error('Failed to count punch fix prompt', e))
        .finally(() => void refresh());
    }
    onClose();
  };

  // ---- 送出 ----
  const submit = async () => {
    if (!valid || !times || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const outcomeTarget: FixTarget = editReq
      ? editReq
      : recordItem && cur.mode === 'record'
        ? recordItem
        : { kind: 'FULL_DAY', clockIn: times.clockInIso };
    try {
      let req: PunchFix;
      if (editReq) {
        req = await withSlowGuard(
          api.attendance.fixes.edit(editReq.id, {
            version: editReq.version,
            ...(dayLike ? { clockIn: form.inHm } : {}),
            clockOut: form.hhmm,
            ...(times.clockOutDate ? { clockOutDate: times.clockOutDate } : {}),
            reason,
          })
        );
      } else if (cur.mode === 'record' && recordItem) {
        req = await withSlowGuard(
          api.attendance.fixes.submit({
            kind: 'CLOCK_OUT',
            recordId: recordItem.recordId,
            clockOut: form.hhmm,
            ...(times.clockOutDate ? { clockOutDate: times.clockOutDate } : {}),
            reason,
          })
        );
      } else {
        req = await withSlowGuard(
          api.attendance.fixes.submit({
            kind: 'FULL_DAY',
            date: dayDate,
            clockIn: form.inHm,
            clockOut: form.hhmm,
            ...(times.clockOutDate ? { clockOutDate: times.clockOutDate } : {}),
            reason,
          })
        );
      }
      onSubmitted(req);
      return;
    } catch (err: any) {
      if (err?.code === 'HAS_MISSING' && err.item?.recordId) {
        // 那天有漏下班卡：直接切到那一筆（原因沿用，時間要重填）
        if (mountedRef.current) {
          setCur({ mode: 'record', recordId: err.item.recordId, item: err.item });
          setForm((f) => ({
            ...emptyForm(),
            chip: f.chip,
            other: f.other,
          }));
        }
        void refresh();
        return;
      }
      // 沒拿到回應（含 25 秒逾時）：重抓資料判斷到底有沒有送成；重抓本身也有逾時，不會卡住
      const latest = await refresh();
      const outcome = submitOutcome(err, latest, outcomeTarget, { immediate });
      if (outcome === 'sent') {
        onSubmitted(null);
        return;
      }
      if (outcome === 'applied') {
        onSubmitted(null, 'applied');
        return;
      }
      if (!mountedRef.current) return;
      setError(outcome === 'retry' ? NET_RETRY_MESSAGE : err?.message || '送出失敗，請稍後再試');
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  };

  // 切換到另一筆（HAS_MISSING）後，Esc 計次等照新的目標走；沒有其他副作用
  const title =
    cur.mode === 'day'
      ? '補登打卡'
      : editReq
        ? editReq.status === 'REJECTED'
          ? '改完重送補登'
          : '修改補登'
        : '補登下班時間';

  const nowHm = fmtHm(new Date(nowMs).toISOString());
  const today = days.today;
  const firstDay = addDaysStr(today, -APPLY_WINDOW_DAYS);

  return (
    <BottomSheet
      title={title}
      testId="fix-sheet"
      size="md"
      onClose={requestClose}
      dismissible={!busy}
      footer={
        <div className="flex gap-2">
          {stale || corrupt ? (
            <button
              type="button"
              data-testid="fix-close"
              onClick={requestClose}
              disabled={busy}
              className="min-h-[44px] px-4 rounded-lg font-bold bg-slate-200 text-slate-700 hover:bg-slate-300 disabled:opacity-50"
            >
              關閉
            </button>
          ) : (
            <button
              type="button"
              data-testid="fix-later"
              onClick={requestClose}
              disabled={busy}
              className="min-h-[44px] px-4 rounded-lg font-bold bg-slate-200 text-slate-700 hover:bg-slate-300 disabled:opacity-50"
            >
              {cur.mode === 'record' ? '晚點再補' : '取消'}
            </button>
          )}
          <button
            type="button"
            data-testid="fix-submit"
            onClick={() => void submit()}
            disabled={!valid}
            className="flex-1 min-h-[44px] rounded-lg font-bold bg-blue-600 text-white hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed inline-flex items-center justify-center gap-2"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {busy ? '送出中' : editReq ? '重新送出' : '送出補登'}
          </button>
        </div>
      }
    >
      <div className="space-y-4 pb-2">
        {justClockedInAt && (
          <div
            data-testid="fix-just-in"
            className="flex items-center gap-2 rounded-lg bg-green-50 border border-green-200 px-3 py-2 text-sm font-bold text-green-800"
          >
            <Check className="w-5 h-5 shrink-0" aria-hidden="true" />
            <span>今天 {fmtHm(justClockedInAt)} 已上班</span>
          </div>
        )}

        {stale && (
          <p
            data-testid="fix-closed"
            className="rounded-lg bg-slate-100 border border-slate-200 px-3 py-2 text-sm font-bold text-slate-700"
          >
            這筆已經處理完成
          </p>
        )}

        {corrupt && (
          <p
            data-testid="fix-corrupt"
            className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-sm font-bold text-amber-900"
          >
            上班時間損毀，請找老闆處理
          </p>
        )}

        {editReq?.status === 'REJECTED' && (
          <p className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-800">
            退回理由：{editReq.decisionNote || '（主管沒有寫理由）'}
          </p>
        )}

        {!corrupt && (
          <>
            {cur.mode === 'day' && (
              <div>
                <div className="block text-sm font-bold text-slate-700 mb-1">
                  補哪一天（台灣時間）
                </div>
                <div className="flex gap-2" role="group" aria-label="補登日期">
                  <button
                    type="button"
                    data-testid="fix-day-today"
                    aria-pressed={form.dayChoice === 'today'}
                    onClick={() => patch({ dayChoice: 'today' })}
                    className={toggleCls(form.dayChoice === 'today')}
                  >
                    今天
                  </button>
                  <button
                    type="button"
                    data-testid="fix-day-yesterday"
                    aria-pressed={form.dayChoice === 'yesterday'}
                    onClick={() => patch({ dayChoice: 'yesterday' })}
                    className={toggleCls(form.dayChoice === 'yesterday')}
                  >
                    昨天
                  </button>
                  <button
                    type="button"
                    data-testid="fix-day-other"
                    aria-pressed={form.dayChoice === 'other'}
                    onClick={() => patch({ dayChoice: 'other' })}
                    className={toggleCls(form.dayChoice === 'other')}
                  >
                    其他日期
                  </button>
                </div>
                {form.dayChoice === 'other' && (
                  <input
                    type="date"
                    data-testid="fix-day-date"
                    aria-label="其他日期"
                    value={form.otherDate}
                    min={firstDay}
                    max={today}
                    onChange={(e) => patch({ otherDate: e.target.value })}
                    className={`${inputCls} mt-2`}
                  />
                )}
                {dateErr && (
                  <p
                    role="alert"
                    data-testid="fix-date-error"
                    className="mt-1 text-sm text-red-600"
                  >
                    {dateErr}
                  </p>
                )}
                {dayDate && !dateErr && (
                  <p data-testid="fix-day-label" className="mt-1 text-sm text-slate-600">
                    {fmtDayLabel(dayDate)}
                  </p>
                )}
              </div>
            )}

            {fixedIn && (recordItem || editReq) && (
              <dl className="bg-slate-50 rounded-lg p-3 text-sm">
                <dt className="text-xs text-slate-500">上班（台灣時間，不能改）</dt>
                <dd data-testid="fix-in" className="font-bold text-slate-800">
                  {fmtFixDateTime(fixedInIso)}
                </dd>
              </dl>
            )}

            {!fixedIn && (cur.mode === 'edit' || dayDate) && !dateErr && (
              <div>
                <label
                  htmlFor="fix-in-time"
                  className="block text-sm font-bold text-slate-700 mb-1"
                >
                  上班時間（台灣時間）
                </label>
                <input
                  id="fix-in-time"
                  type="time"
                  data-testid="fix-in-time"
                  value={form.inHm}
                  onChange={(e) => setInTime(e.target.value)}
                  className={inputCls}
                />
              </div>
            )}

            {(fixedIn || cur.mode === 'edit' || (!!dayDate && !dateErr)) && (
              <div>
                <div className="flex items-end justify-between gap-2 mb-1">
                  <label htmlFor="fix-time" className="block text-sm font-bold text-slate-700">
                    下班時間（台灣時間）
                  </label>
                  <span data-testid="fix-now" className="text-xs text-slate-500">
                    現在台灣時間 {nowHm}
                  </span>
                </div>
                <div className="flex gap-2 mb-2" role="group" aria-label="下班在當天或隔天">
                  <button
                    type="button"
                    data-testid="fix-sameday"
                    aria-pressed={!form.nextDay}
                    onClick={() => patch({ nextDay: false, nextDayTouched: true })}
                    className={toggleCls(!form.nextDay)}
                  >
                    當天
                  </button>
                  <button
                    type="button"
                    data-testid="fix-nextday"
                    aria-pressed={form.nextDay}
                    onClick={() => patch({ nextDay: true, nextDayTouched: true })}
                    className={toggleCls(form.nextDay)}
                  >
                    隔天
                  </button>
                </div>
                <input
                  id="fix-time"
                  type="time"
                  data-testid="fix-time"
                  value={form.hhmm}
                  onChange={(e) => setOutTime(e.target.value)}
                  className={inputCls}
                />
                {suggestion && (
                  <button
                    type="button"
                    data-testid="fix-attempt"
                    onClick={useAttempt}
                    className="mt-2 w-full min-h-[44px] px-3 rounded-lg border border-blue-300 bg-blue-50 text-sm font-bold text-blue-800 hover:bg-blue-100"
                  >
                    用剛才按下班的時間 {suggestion.hhmm}
                  </button>
                )}
              </div>
            )}

            <div>
              <div className="block text-sm font-bold text-slate-700 mb-1">原因（必填）</div>
              <div className="flex flex-wrap gap-2 mb-2" role="group" aria-label="補登原因">
                {FIX_REASON_CHIPS.map((c, i) => (
                  <button
                    key={c}
                    type="button"
                    data-testid={`fix-reason-${REASON_KEYS[i]}`}
                    aria-pressed={form.chip === c}
                    onClick={() => {
                      setError(null);
                      patch({ chip: c });
                    }}
                    className={`min-h-[44px] px-3 rounded-full border text-sm font-bold ${
                      form.chip === c
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'bg-white border-slate-300 text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {c}
                  </button>
                ))}
              </div>
              {form.chip === '其他' && (
                <textarea
                  data-testid="fix-reason-text"
                  aria-label="其他原因"
                  rows={2}
                  value={form.other}
                  onChange={(e) => patch({ other: e.target.value })}
                  placeholder="請寫下原因"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                />
              )}
              {reasonTooLong && (
                <p role="alert" className="mt-1 text-sm text-red-600">
                  原因最多 200 字
                </p>
              )}
            </div>

            <p
              data-testid="fix-preview"
              data-kind={timeErr ? 'error' : preview ? 'ok' : 'empty'}
              className={`text-sm ${
                timeErr
                  ? 'text-amber-700 font-bold'
                  : preview
                    ? 'text-emerald-700 font-bold'
                    : 'text-slate-500'
              }`}
            >
              {timeErr ||
                (preview
                  ? preview.text
                  : cur.mode === 'day' && !dayDate
                    ? '先選擇要補哪一天'
                    : '填入下班時間後，這裡會顯示上下班與工時（不會代你填）')}
            </p>

            {cur.mode === 'day' && (
              <p className="text-xs text-slate-500">
                超過 14 天不再提醒，31 天內仍可補登；更早的請找主管
              </p>
            )}
          </>
        )}

        {error && (
          <div
            role="alert"
            data-testid="fix-error"
            className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-700"
          >
            {error}
          </div>
        )}
      </div>
    </BottomSheet>
  );
};
