/**
 * 補登前端純函式（components/attendance/punchFixModel.ts）。
 * 載入方式見 helpers/load-punch-fix-model.js；純函式，不碰資料庫與網路。
 * 時間一律用 UTC 寫死：台灣 20:00 = 12:00Z。
 */
const { execFileSync } = require('child_process');
const path = require('path');
const { loadPunchFixModel, sampleOutputs } = require('./helpers/load-punch-fix-model');

const { P } = loadPunchFixModel();

const IN_20 = '2026-12-14T12:00:00.000Z'; // 12/14 20:00
const IN_0832 = '2026-12-14T00:32:00.000Z'; // 12/14 08:32

function req(over = {}) {
  return {
    id: 'rq-1',
    userId: 'u1',
    userName: '員工A',
    department: 'A',
    kind: 'CLOCK_OUT',
    recordId: 'r1',
    date: '2026-12-14',
    clockIn: IN_20,
    clockOut: '2026-12-14T13:00:00.000Z',
    minutes: 60,
    reason: '忘了打',
    status: 'PENDING',
    version: 1,
    createdAt: '2026-12-15T06:00:00.000Z',
    updatedAt: '2026-12-15T06:00:00.000Z',
    decidedByName: null,
    decidedAt: null,
    decisionNote: null,
    selfHandled: false,
    ...over,
  };
}

function item(recordId, date, clockIn, over = {}) {
  return { recordId, date, clockIn, promptCount: 0, request: null, ...over };
}

const mineOf = (missing, requests = []) => ({
  nowIso: '2026-12-15T06:00:00.000Z',
  missing,
  requests,
});

describe('補登前端模型', () => {
  test('autoNextDay：20:00 上班選 08:10 → true；08:32 上班選 21:00 → false；同一分鐘 → true', () => {
    expect(P.autoNextDay(IN_20, '2026-12-14', '08:10')).toBe(true);
    expect(P.autoNextDay(IN_0832, '2026-12-14', '21:00')).toBe(false);
    expect(P.autoNextDay(IN_20, '2026-12-14', '20:00')).toBe(true);
    expect(P.autoNextDay(IN_20, '2026-12-14', '20:01')).toBe(false);
    // 沒填或壞掉的時間、上班時間損毀：不切隔天
    expect(P.autoNextDay(IN_20, '2026-12-14', '')).toBe(false);
    expect(P.autoNextDay(null, '2026-12-14', '08:10')).toBe(false);
  });

  test('previewFix：跨月 12/31 20:00 → 1/1 08:10；沒填時間 → null', () => {
    expect(
      P.previewFix({ clockInIso: IN_20, date: '2026-12-14', hhmm: '08:10', nextDay: true })
    ).toEqual({ text: '12/14 20:00 → 12/15 08:10，共 12 小時 10 分', minutes: 730 });
    expect(
      P.previewFix({
        clockInIso: '2026-12-31T12:00:00.000Z',
        date: '2026-12-31',
        hhmm: '08:10',
        nextDay: true,
      })
    ).toEqual({ text: '12/31 20:00 → 01/01 08:10，共 12 小時 10 分', minutes: 730 });
    expect(
      P.previewFix({ clockInIso: IN_20, date: '2026-12-14', hhmm: '', nextDay: true })
    ).toBeNull();
    expect(
      P.previewFix({ clockInIso: IN_20, date: '2026-12-14', hhmm: '8:1', nextDay: true })
    ).toBeNull();
    // 下班不晚於上班：沒有可顯示的工時
    expect(
      P.previewFix({ clockInIso: IN_20, date: '2026-12-14', hhmm: '08:10', nextDay: false })
    ).toBeNull();
    // 上班時間損毀
    expect(
      P.previewFix({ clockInIso: null, date: '2026-12-14', hhmm: '08:10', nextDay: true })
    ).toBeNull();
  });

  test('pickPromptTarget：跳過已申請與已跳 2 次的，取最新', () => {
    const newestButRequested = item('r5', '2026-12-14', IN_20, {
      request: req({ recordId: 'r5' }),
    });
    const newestButPrompted = item('r4', '2026-12-13', '2026-12-13T12:00:00.000Z', {
      promptCount: 2,
    });
    const older = item('r2', '2026-12-10', '2026-12-10T12:00:00.000Z');
    const newer = item('r3', '2026-12-12', '2026-12-12T12:00:00.000Z', { promptCount: 1 });
    // 故意不照時間排，確認取的是最新而不是第一筆
    const mine = mineOf([older, newestButRequested, newer, newestButPrompted]);
    expect(P.pickPromptTarget(mine)).toBe(newer);
    expect(P.pickPromptTarget(mineOf([newestButRequested, newestButPrompted]))).toBeNull();
    expect(P.pickPromptTarget(mineOf([]))).toBeNull();
    // 上班時間損毀的也不拋錯，用紀錄日期的零點排序（這裡比 12/10 的班更早）
    const broken = item('r9', '2026-12-01', null);
    expect(P.pickPromptTarget(mineOf([broken, older]))).toBe(older);
    expect(P.pickPromptTarget(mineOf([broken]))).toBe(broken);
  });

  test('整天沒打卡排在漏下班卡之後、等確認之前，舊的在前', () => {
    const m = {
      ...mineOf(
        [item('r1', '2026-12-14', IN_20)],
        [req({ id: 'q1', status: 'PENDING', recordId: null })]
      ),
      absent: ['2026-12-14', '2026-12-10'],
    };
    const out = P.bannerItems(m);
    expect(out.map((b) => b.key)).toEqual(['r1', 'absent:2026-12-10', 'absent:2026-12-14', 'q1']);
    const a = out.find((b) => b.key === 'absent:2026-12-10');
    expect(a.kind).toBe('absent');
    expect(a.date).toBe('2026-12-10');
  });

  test('舊版後端沒有 absent：不出錯，也不多項目', () => {
    const m = mineOf([]);
    delete m.absent;
    expect(P.bannerItems(m)).toEqual([]);
  });

  test('只有整天沒打卡時不彈窗', () => {
    expect(P.pickPromptTarget({ ...mineOf([]), absent: ['2026-12-14'] })).toBeNull();
  });

  test('預選日期：昨天、更早、沒給', () => {
    const now = Date.parse('2026-12-15T01:00:00+08:00');
    expect(P.initialDayChoice('2026-12-14', now)).toEqual({
      dayChoice: 'yesterday',
      otherDate: '',
    });
    expect(P.initialDayChoice('2026-12-10', now)).toEqual({
      dayChoice: 'other',
      otherDate: '2026-12-10',
    });
    expect(P.initialDayChoice(undefined, now)).toEqual({ dayChoice: null, otherDate: '' });
  });

  test('bannerItems：排序與去重；空資料回 []', () => {
    expect(P.bannerItems(mineOf([], []))).toEqual([]);

    const rej = req({ id: 'rq-rej', recordId: 'r3', status: 'REJECTED', decisionNote: '時間不對' });
    const pend = req({ id: 'rq-pend', recordId: 'r4', status: 'PENDING' });
    const fd = req({ id: 'rq-fd', kind: 'FULL_DAY', recordId: null, status: 'PENDING' });
    const ok = req({ id: 'rq-ok', status: 'APPROVED', recordId: null });
    const sup = req({ id: 'rq-sup', status: 'SUPERSEDED', recordId: null });
    const withdrawn = req({ id: 'rq-w', status: 'WITHDRAWN' });
    const mine = mineOf(
      [
        item('r1', '2026-12-14', IN_20),
        item('r2', '2026-12-10', '2026-12-10T12:00:00.000Z'),
        item('r3', '2026-12-12', '2026-12-12T12:00:00.000Z', { request: rej }),
        item('r4', '2026-12-13', '2026-12-13T12:00:00.000Z', { request: pend }),
      ],
      [pend, rej, fd, ok, sup, withdrawn]
    );
    const out = P.bannerItems(mine);
    // 已退回 -> 未申請（舊的在前）-> 等確認 -> 結果通知；同一筆只出現一次；撤回的不顯示
    expect(out.map((b) => [b.kind, b.key])).toEqual([
      ['rejected', 'rq-rej'],
      ['missing', 'r2'],
      ['missing', 'r1'],
      ['pending', 'rq-pend'],
      ['pending', 'rq-fd'],
      ['result', 'rq-ok'],
      ['result', 'rq-sup'],
    ]);
    const rejected = out[0];
    expect(rejected.request).toBe(rej);
    expect(rejected.item.recordId).toBe('r3'); // 已退回的橫幅帶著對應的漏卡紀錄
    expect(out[1].request).toBeNull();
    expect(out[3].item.recordId).toBe('r4');
    expect(out[4].item).toBeNull(); // 整天補登沒有對應的漏卡紀錄
    expect(new Set(out.map((b) => b.key)).size).toBe(out.length);
  });

  test('shouldWarnClockOut：689 否、690 是', () => {
    expect(P.shouldWarnClockOut(689)).toBe(false);
    expect(P.shouldWarnClockOut(690)).toBe(true);
    expect(P.shouldWarnClockOut(Number.NaN)).toBe(false);
  });

  test('resolveReason：其他＋空白 → 空字串', () => {
    expect(P.resolveReason('其他', '   ')).toBe('');
    expect(P.resolveReason('其他', ' 手機壞了 ')).toBe('手機壞了');
    expect(P.resolveReason('忘了打', '隨便')).toBe('忘了打');
    expect(P.resolveReason('', '隨便')).toBe('');
  });

  test('原因與退回理由的選項照任務單', () => {
    expect(P.FIX_REASON_CHIPS).toEqual(['忘了打', '手機沒電', '系統或網路問題', '其他']);
    expect(P.REJECT_REASON_CHIPS).toEqual(['時間不對', '那天是休假', '請當面說明', '其他']);
  });

  test('PUNCH_STATUS 涵蓋五種狀態且都是中文', () => {
    expect(Object.keys(P.PUNCH_STATUS).sort()).toEqual(
      ['APPROVED', 'PENDING', 'REJECTED', 'SUPERSEDED', 'WITHDRAWN'].sort()
    );
    expect(P.PUNCH_STATUS.PENDING.label).toBe('等主管確認');
    expect(P.PUNCH_STATUS.APPROVED.label).toBe('已確認');
    expect(P.PUNCH_STATUS.REJECTED.label).toBe('已退回');
    expect(P.PUNCH_STATUS.WITHDRAWN.label).toBe('已撤回');
    expect(P.PUNCH_STATUS.SUPERSEDED.label).toBe('主管已直接處理');
    for (const s of Object.values(P.PUNCH_STATUS)) {
      expect(s.label).toMatch(/^[一-鿿]+$/);
      expect(typeof s.color).toBe('string');
      expect(s.color.length).toBeGreaterThan(0);
    }
  });

  test('fmtFixDateTime：12/14（一）20:00，壞掉的回破折號', () => {
    expect(P.fmtFixDateTime(IN_20)).toBe('12/14（一）20:00');
    expect(P.fmtFixDateTime('2026-12-31T16:30:00.000Z')).toBe('01/01（五）00:30');
    expect(P.fmtFixDateTime(null)).toBe('—');
    expect(P.fmtFixDateTime('abc')).toBe('—');
  });

  test('attemptSuggestion：20:00 上班、隔天 09:30 按下班 → 09:30 隔天；超過 16 小時 → null', () => {
    expect(
      P.attemptSuggestion({
        clockInIso: IN_20,
        date: '2026-12-14',
        attemptedAt: '2026-12-15T01:30:00.000Z',
      })
    ).toEqual({ hhmm: '09:30', nextDay: true });
    // 同一天內
    expect(
      P.attemptSuggestion({
        clockInIso: '2026-12-14T00:30:00.000Z', // 08:30
        date: '2026-12-14',
        attemptedAt: '2026-12-14T15:00:00.000Z', // 23:00
      })
    ).toEqual({ hhmm: '23:00', nextDay: false });
    // 剛好 16 小時可以，多 1 分鐘不行
    expect(
      P.attemptSuggestion({
        clockInIso: IN_20,
        date: '2026-12-14',
        attemptedAt: '2026-12-15T04:00:00.000Z', // 12:00，16 小時整
      })
    ).toEqual({ hhmm: '12:00', nextDay: true });
    expect(
      P.attemptSuggestion({
        clockInIso: IN_20,
        date: '2026-12-14',
        attemptedAt: '2026-12-15T04:01:00.000Z',
      })
    ).toBeNull();
    // 跨好幾天
    expect(
      P.attemptSuggestion({
        clockInIso: IN_20,
        date: '2026-12-14',
        attemptedAt: '2026-12-17T01:30:00.000Z',
      })
    ).toBeNull();
    // 下班早於上班、壞資料、上班時間損毀
    expect(
      P.attemptSuggestion({
        clockInIso: IN_20,
        date: '2026-12-14',
        attemptedAt: '2026-12-14T11:00:00.000Z',
      })
    ).toBeNull();
    expect(
      P.attemptSuggestion({ clockInIso: IN_20, date: '2026-12-14', attemptedAt: 'abc' })
    ).toBeNull();
    expect(
      P.attemptSuggestion({
        clockInIso: null,
        date: '2026-12-14',
        attemptedAt: '2026-12-15T01:30:00.000Z',
      })
    ).toBeNull();
  });

  test('submitOutcome：逾時但最新資料已 PENDING → sent；仍未申請 → retry；400 → error', () => {
    const target = item('r1', '2026-12-14', IN_20);
    const timeout = new TypeError('Failed to fetch');
    const sentLatest = mineOf([
      item('r1', '2026-12-14', IN_20, { request: req({ status: 'PENDING' }) }),
    ]);
    const notSent = mineOf([item('r1', '2026-12-14', IN_20)]);

    expect(P.submitOutcome(timeout, sentLatest, target)).toBe('sent');
    expect(P.submitOutcome(timeout, notSent, target)).toBe('retry');
    // 重抓失敗：不知道，讓使用者重試
    expect(P.submitOutcome(timeout, null, target)).toBe('retry');
    // 該筆在最新資料裡不見了：不是我們送出的結果，視為重試
    expect(P.submitOutcome(timeout, mineOf([]), target)).toBe('retry');
    // 伺服器明確回了錯誤：一律 error，不看最新資料
    const bad = Object.assign(new Error('請填寫補登原因'), { status: 400 });
    expect(P.submitOutcome(bad, sentLatest, target)).toBe('error');
    expect(P.submitOutcome(Object.assign(new Error('x'), { status: 500 }), notSent, target)).toBe(
      'error'
    );
    // 沒有錯誤：成功
    expect(P.submitOutcome(null, null, target)).toBe('sent');

    // 修改既有申請：版本比送出前新才算送出了
    const old = req({ status: 'REJECTED', version: 2 });
    const edited = req({ status: 'PENDING', version: 3 });
    expect(P.submitOutcome(timeout, mineOf([], [edited]), old)).toBe('sent');
    expect(P.submitOutcome(timeout, mineOf([], [old]), old)).toBe('retry');
    const pending = req({ status: 'PENDING', version: 1 });
    expect(P.submitOutcome(timeout, mineOf([], [pending]), pending)).toBe('retry');
    expect(P.submitOutcome(timeout, mineOf([], [req({ version: 2 })]), pending)).toBe('sent');

    // 整天補登（還沒有編號）：最新資料裡有同一個上班時間的等確認整天申請就是送出了
    const fdTarget = { kind: 'FULL_DAY', clockIn: IN_20 };
    const fd = req({ id: 'rq-fd', kind: 'FULL_DAY', recordId: null, status: 'PENDING' });
    expect(P.submitOutcome(timeout, mineOf([], [fd]), fdTarget)).toBe('sent');
    expect(P.submitOutcome(timeout, mineOf([], []), fdTarget)).toBe('retry');
  });

  test('resolveTarget：該筆已被處理 → null', () => {
    const target = item('r1', '2026-12-14', IN_20);
    const latestItem = item('r1', '2026-12-14', IN_20, { promptCount: 1 });
    expect(P.resolveTarget(target, mineOf([latestItem]))).toBe(latestItem);
    // 已被主管直接補登，漏卡清單裡沒有了
    expect(P.resolveTarget(target, mineOf([item('r2', '2026-12-13', IN_0832)]))).toBeNull();

    const r = req({ id: 'rq-1', version: 1 });
    const latestReq = req({ id: 'rq-1', version: 2, status: 'REJECTED' });
    expect(P.resolveTarget(r, mineOf([], [latestReq]))).toBe(latestReq);
    // 已處理完並被標為已看過，不再出現
    expect(P.resolveTarget(r, mineOf([], []))).toBeNull();
    // 申請掛在漏卡項目底下也找得到
    const nested = item('r1', '2026-12-14', IN_20, { request: latestReq });
    expect(P.resolveTarget(r, mineOf([nested], []))).toBe(latestReq);
    expect(P.resolveTarget(r, null)).toBeNull();
  });

  test('各函式在 TZ=America/New_York 下結果相同', () => {
    const probe = path.join(__dirname, 'helpers', 'punch-fix-model-probe.js');
    const run = (tz) =>
      JSON.parse(
        execFileSync(process.execPath, [probe], {
          env: { ...process.env, TZ: tz },
          encoding: 'utf8',
        })
      );
    const local = JSON.parse(JSON.stringify(sampleOutputs(P)));
    const ny = run('America/New_York');
    expect(ny).toEqual(local);
    expect(run('Asia/Taipei')).toEqual(local);
    // 確認樣本本身有東西（不是兩邊都空）
    expect(local.fmt[0]).toBe('12/14（一）20:00');
    expect(local.preview[0].minutes).toBe(730);
    expect(local.banner.length).toBe(2);
  });
});

describe('補登面板輔助（Task 6）', () => {
  test('buildFixTimes：當天與隔天；隔天才帶 clockOutDate；格式不對回 null', () => {
    const a = P.buildFixTimes({
      clockInIso: IN_20,
      date: '2026-12-14',
      hhmm: '08:10',
      nextDay: true,
    });
    expect(a).toEqual({
      clockInIso: IN_20,
      clockOutIso: '2026-12-15T00:10:00.000Z',
      clockOutDate: '2026-12-15',
      minutes: 730,
    });
    const b = P.buildFixTimes({
      clockInIso: IN_0832,
      date: '2026-12-14',
      hhmm: '12:00',
      nextDay: false,
    });
    expect(b.clockOutDate).toBeUndefined();
    expect(b.minutes).toBe(208);
    expect(
      P.buildFixTimes({ clockInIso: IN_20, date: '2026-12-14', hhmm: '', nextDay: false })
    ).toBeNull();
    expect(
      P.buildFixTimes({ clockInIso: null, date: null, hhmm: '08:10', nextDay: false })
    ).toBeNull();
  });

  test('fixTimeError：下班不晚於上班、超過 16 小時、晚於現在', () => {
    const now = Date.parse('2026-12-15T06:00:00.000Z');
    expect(P.fixTimeError(0, '2026-12-14T12:00:00.000Z', now)).toBe('下班時間要晚於上班時間');
    expect(P.fixTimeError(-5, '2026-12-14T12:00:00.000Z', now)).toBe('下班時間要晚於上班時間');
    expect(P.fixTimeError(961, '2026-12-15T04:00:00.000Z', now)).toBe(
      '一班最多 16 小時，請確認日期與時間'
    );
    expect(P.fixTimeError(960, '2026-12-15T04:00:00.000Z', now)).toBeNull();
    expect(P.fixTimeError(60, '2026-12-15T06:01:00.000Z', now)).toBe('下班時間不能晚於現在');
    expect(P.fixTimeError(60, '2026-12-15T06:00:00.000Z', now)).toBeNull();
  });

  test('checkApplyDate：未來、31 天前、邊界', () => {
    const now = Date.parse('2026-12-15T06:00:00.000Z'); // 台灣 12/15 14:00
    expect(P.checkApplyDate('2026-12-15', now)).toBeNull();
    expect(P.checkApplyDate('2026-12-16', now)).toBe('不能補登未來的日期');
    expect(P.checkApplyDate('2026-11-14', now)).toBeNull(); // 剛好 31 天前
    expect(P.checkApplyDate('2026-11-13', now)).toBe('超過 31 天，請找主管處理');
    expect(P.checkApplyDate('', now)).toBe('請選擇日期');
  });

  test('outsideBannerWindow / quickDays：以台灣日期算（台灣已跨日、UTC 還沒）', () => {
    const now = Date.parse('2026-12-14T17:00:00.000Z'); // 台灣 12/15 01:00
    expect(P.quickDays(now)).toEqual({ today: '2026-12-15', yesterday: '2026-12-14' });
    expect(P.outsideBannerWindow('2026-11-25', now)).toBe(true);
    expect(P.outsideBannerWindow('2026-12-10', now)).toBe(false);
  });

  test('requestOutFields / requestReasonFields：把申請還原成面板欄位', () => {
    const r = req({ clockOut: '2026-12-15T00:10:00.000Z' });
    expect(P.requestOutFields(r)).toEqual({ hhmm: '08:10', nextDay: true });
    expect(P.requestOutFields(req())).toEqual({ hhmm: '21:00', nextDay: false });
    expect(P.requestReasonFields('手機沒電')).toEqual({ chip: '手機沒電', other: '' });
    expect(P.requestReasonFields('電腦壞了')).toEqual({ chip: '其他', other: '電腦壞了' });
  });
});

describe('補登前端模型（主管端）', () => {
  const item = (over = {}) => ({
    ...req(),
    waitingDays: 0,
    overdue: false,
    recentCount: 0,
    dayInfo: null,
    flags: [],
    sameDayShifts: [],
    ...over,
  });

  test('canSeePunchReview：只有老闆、經理、主管', () => {
    expect(P.canSeePunchReview('BOSS')).toBe(true);
    expect(P.canSeePunchReview('MANAGER')).toBe(true);
    expect(P.canSeePunchReview('SUPERVISOR')).toBe(true);
    expect(P.canSeePunchReview('EMPLOYEE')).toBe(false);
    expect(P.canSeePunchReview(undefined)).toBe(false);
  });

  test('mergePunchFixes：同一張只留一份；版本大的贏，同版本 剛處理過 > 待確認 > 已處理', () => {
    const pendingV1 = item({ id: 'a', version: 1, status: 'PENDING' });
    const handledV2 = item({ id: 'a', version: 2, status: 'APPROVED' });
    // 剛確認（v2）後，待確認清單還是舊的 v1：顯示剛處理過的
    let out = P.mergePunchFixes([pendingV1], [], new Map([['a', handledV2]]));
    expect(out).toHaveLength(1);
    expect(out[0].status).toBe('APPROVED');
    // 員工退回後重送（v4 待確認）：蓋掉主管畫面上舊的「已退回」（v3）
    const rejectedV3 = item({ id: 'b', version: 3, status: 'REJECTED' });
    const resentV4 = item({ id: 'b', version: 4, status: 'PENDING' });
    out = P.mergePunchFixes([resentV4], [], new Map([['b', rejectedV3]]));
    expect(out[0].status).toBe('PENDING');
    // 同版本：待確認贏過已處理清單
    out = P.mergePunchFixes(
      [item({ id: 'c', version: 2, status: 'PENDING' })],
      [item({ id: 'c', version: 2, status: 'APPROVED' })],
      new Map()
    );
    expect(out[0].status).toBe('PENDING');
    // 不同張都保留
    out = P.mergePunchFixes(
      [item({ id: 'x' })],
      [item({ id: 'y', status: 'APPROVED' })],
      new Map()
    );
    expect(out.map((i) => i.id).sort()).toEqual(['x', 'y']);
  });

  test('countPendingPunchByDept：只算該部門、只算待確認', () => {
    const list = [
      item({ id: '1', department: 'A' }),
      item({ id: '2', department: 'A', status: 'APPROVED' }),
      item({ id: '3', department: 'B' }),
    ];
    expect(P.countPendingPunchByDept(list, 'A')).toBe(1);
    expect(P.countPendingPunchByDept(list, 'B')).toBe(1);
    expect(P.countPendingPunchByDept(list, 'C')).toBe(0);
  });
});

describe('補登前端模型（修正輪）', () => {
  const timeout = new TypeError('Failed to fetch');
  const dup = Object.assign(new Error('這筆已經送出過了'), { status: 409 });
  const notPending = Object.assign(new Error('這筆不是待補登的紀錄'), { status: 400 });
  const target = item('r1', '2026-12-14', IN_20);
  const pendingLatest = mineOf([item('r1', '2026-12-14', IN_20, { request: req() })]);

  test('M4 submitOutcome：409「這筆已經送出過了」＋重抓後已是 PENDING → sent；否則維持 error', () => {
    expect(P.submitOutcome(dup, pendingLatest, target)).toBe('sent');
    expect(P.submitOutcome(dup, mineOf([item('r1', '2026-12-14', IN_20)]), target)).toBe('error');
    expect(P.submitOutcome(dup, null, target)).toBe('error');
    // 整天補登
    const fdTarget = { kind: 'FULL_DAY', clockIn: IN_20 };
    const fd = req({ id: 'rq-fd', kind: 'FULL_DAY', recordId: null });
    expect(P.submitOutcome(dup, mineOf([], [fd]), fdTarget)).toBe('sent');
    // 別種 409（版本變了）不套用
    const stale = Object.assign(new Error('這筆已變更，請重新整理'), { status: 409 });
    expect(P.submitOutcome(stale, pendingLatest, target)).toBe('error');
  });

  test('M4 submitOutcome：老闆立即生效（immediate）— 漏卡已不在清單 → applied', () => {
    const gone = mineOf([]);
    // 沒拿到回應、400「這筆不是待補登的紀錄」兩種都算
    expect(P.submitOutcome(timeout, gone, target, { immediate: true })).toBe('applied');
    expect(P.submitOutcome(notPending, gone, target, { immediate: true })).toBe('applied');
    // 不是老闆（沒有 immediate）：維持原本的 retry／error
    expect(P.submitOutcome(timeout, gone, target)).toBe('retry');
    expect(P.submitOutcome(notPending, gone, target, undefined)).toBe('error');
    // 漏卡還在清單裡 → 還沒生效
    const still = mineOf([item('r1', '2026-12-14', IN_20)]);
    expect(P.submitOutcome(timeout, still, target, { immediate: true })).toBe('retry');
    // 重抓失敗：不知道
    expect(P.submitOutcome(timeout, null, target, { immediate: true })).toBe('retry');
    // 超過橫幅回看天數的漏卡本來就不在清單：看不出來，不能當成已生效
    const old = item('r0', '2000-01-01', '2000-01-01T12:00:00.000Z');
    expect(P.submitOutcome(timeout, gone, old, { immediate: true })).toBe('retry');
  });

  test('修改既有申請撞到另一張：409「這筆已經送出過了」一律 error，不看重抓結果；斷線才比版本', () => {
    const pendingA = req({
      id: 'rq-a',
      kind: 'FULL_DAY',
      recordId: null,
      status: 'PENDING',
      version: 1,
    });
    // A 仍是 PENDING v1：不能當成已送出
    expect(P.submitOutcome(dup, mineOf([], [pendingA]), pendingA)).toBe('error');
    // A 原本是 REJECTED、重抓後仍是 REJECTED 或變 PENDING（別處改的）：都是 error
    const rejectedA = req({
      id: 'rq-a',
      kind: 'FULL_DAY',
      recordId: null,
      status: 'REJECTED',
      version: 2,
    });
    expect(P.submitOutcome(dup, mineOf([], [rejectedA]), rejectedA)).toBe('error');
    expect(P.submitOutcome(dup, mineOf([], [{ ...rejectedA, status: 'PENDING' }]), rejectedA)).toBe(
      'error'
    );
    // 斷線：版本變大 → 仍是 sent；版本沒變 → retry
    expect(P.submitOutcome(timeout, mineOf([], [{ ...pendingA, version: 2 }]), pendingA)).toBe(
      'sent'
    );
    expect(P.submitOutcome(timeout, mineOf([], [pendingA]), pendingA)).toBe('retry');
  });

  test('M7 punchStatusLabel：主管看 PENDING 是「待確認」，員工看「等主管確認」，其他狀態兩邊相同', () => {
    expect(P.punchStatusLabel('PENDING', 'reviewer')).toBe('待確認');
    expect(P.punchStatusLabel('PENDING', 'employee')).toBe('等主管確認');
    expect(P.punchStatusLabel('PENDING')).toBe('等主管確認');
    expect(P.punchStatusLabel('APPROVED', 'reviewer')).toBe('已確認');
    expect(P.punchStatusLabel('REJECTED', 'reviewer')).toBe('已退回');
    expect(P.punchStatusLabel('WEIRD', 'reviewer')).toBe('WEIRD');
  });

  test('M6 currentFixedClockIn：用漏卡紀錄「目前」的上班時間，找不到才用申請裡的', () => {
    const IN_21 = '2026-12-14T13:00:00.000Z';
    const r = req({ clockIn: IN_20 });
    const changed = mineOf([item('r1', '2026-12-14', IN_21, { request: r })], [r]);
    // 修改既有申請：申請裡是 20:00，紀錄現在是 21:00
    expect(P.currentFixedClockIn(r, null, changed)).toBe(IN_21);
    // 從漏卡打開（recordItem 是最新的那筆）
    expect(P.currentFixedClockIn(r, changed.missing[0], changed)).toBe(IN_21);
    // 紀錄不在清單（超過回看天數）→ 用申請裡的
    expect(P.currentFixedClockIn(r, null, mineOf([], [r]))).toBe(IN_20);
    expect(P.currentFixedClockIn(r, null, null)).toBe(IN_20);
    // 紀錄上班時間損毀（null）→ 用申請裡的
    const broken = mineOf([item('r1', '2026-12-14', null, { request: r })], [r]);
    expect(P.currentFixedClockIn(r, null, broken)).toBe(IN_20);
    // 整天補登沒有對應紀錄：用申請裡的
    const fd = req({ kind: 'FULL_DAY', recordId: null });
    expect(P.currentFixedClockIn(fd, null, changed)).toBe(IN_20);
    // 沒有申請、只有漏卡
    expect(P.currentFixedClockIn(null, changed.missing[0], changed)).toBe(IN_21);
    expect(P.currentFixedClockIn(null, null, changed)).toBeNull();
  });
});
