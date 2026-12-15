/**
 * attendance-calc 純函式測試（尚未接線到路由）。
 * 時區：主要案例在目前行程時區跑；「與時區無關」另用子行程帶 TZ=UTC／Asia/Taipei 等環境變數各跑一次，
 * 不依賴 shell 的 `TZ=xxx cmd` 語法（Windows 的 Git Bash 會吃掉或改寫它）。
 */
const path = require('path');
const { execFileSync } = require('child_process');
const c = require('../dist/utils/attendance-calc');

const U = (y, mo, d, h = 0, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s);
const TW = (s) => Date.parse(`${s}+08:00`); // 'YYYY-MM-DDTHH:mm' 的營業時區牆上時間
const H = 3600 * 1000;

describe('時區無關（子行程帶不同 TZ）', () => {
  const probe = path.join(__dirname, 'helpers', 'attendance-calc-tz-probe.js');
  const run = (tz) =>
    JSON.parse(
      execFileSync(process.execPath, [probe], { env: { ...process.env, TZ: tz }, encoding: 'utf8' })
    );

  const expected = {
    bizDate_before: '2026-12-06',
    bizDate_after: '2026-12-07',
    bizMinutes_0000: 0,
    bizMinutes_0832: 512,
    week_mon: '2026-12-06',
    week_sun: '2026-12-06',
    week_sat: '2026-11-29',
    week_newyear: '2025-12-28',
    parse_noTz: U(2026, 12, 7, 1, 0),
    parse_noTz_ss: U(2026, 12, 7, 1, 0, 30),
    parse_z: U(2026, 12, 7, 1, 0),
    parse_hm: U(2026, 12, 7, 1, 0),
    toStored: '2026-12-06T16:30:00.000Z',
    isPending_noTz_12h: false,
    isPending_noTz_14h: true,
    late_0910: true,
    late_0905: false,
    late_utcWall: true,
    roster_date: '2026-12-07',
    absent_createdAt: '2026-12-11',
    absent_night: true,
    absent_midnight: false,
  };

  const zones = ['UTC', 'Asia/Taipei', 'America/New_York', 'Pacific/Auckland'];
  test.each(zones)('TZ=%s：所有結果與預期一致', (tz) => {
    expect(run(tz).results).toEqual(expected);
  });

  test('子行程確實套用了不同時區（偏移量各不相同），否則上面的比對沒有意義', () => {
    const offsets = zones.map((z) => run(z).tzOffsetMinutes);
    expect(offsets[0]).toBe(0); // UTC
    expect(offsets[1]).toBe(-480); // Asia/Taipei
    expect(new Set(offsets).size).toBe(zones.length);
  });
});

describe('bizDate／bizToday／bizMinutesOfDay', () => {
  test('UTC 16:00 前後換日', () => {
    expect(c.bizDate(U(2026, 12, 6, 15, 59, 59, 0))).toBe('2026-12-06');
    expect(c.bizDate(U(2026, 12, 6, 16))).toBe('2026-12-07');
    expect(c.bizToday(U(2026, 12, 31, 16))).toBe('2027-01-01');
  });
  test('非有限數字回 null', () => {
    expect(c.bizDate(NaN)).toBeNull();
    expect(c.bizDate(undefined)).toBeNull();
    expect(c.bizDate('2026-01-01')).toBeNull();
    expect(c.bizMinutesOfDay(NaN)).toBeNull();
  });
  test('bizMinutesOfDay', () => {
    expect(c.bizMinutesOfDay(TW('2026-12-07T00:00'))).toBe(0);
    expect(c.bizMinutesOfDay(TW('2026-12-07T23:59'))).toBe(1439);
    expect(c.bizMinutesOfDay(TW('2026-12-07T09:30'))).toBe(570);
  });
});

describe('weekStartSunday（週日起算）', () => {
  test.each([
    ['2026-12-06', '2026-12-06'], // 週日
    ['2026-12-07', '2026-12-06'], // 週一
    ['2026-12-12', '2026-12-06'], // 週六
    ['2026-12-13', '2026-12-13'], // 下個週日
    ['2026-01-01', '2025-12-28'], // 跨年
    ['2024-03-01', '2024-02-25'], // 閏年
  ])('%s -> %s', (d, w) => expect(c.weekStartSunday(d)).toBe(w));
  test('壞日期回 null', () => {
    expect(c.weekStartSunday('2026-02-31')).toBeNull();
    expect(c.weekStartSunday('x')).toBeNull();
  });
});

describe('parseStored 五種格式', () => {
  const want = U(2026, 12, 7, 1, 0); // 09:00 +08:00
  test('(1) 含時區的 ISO：Z、±hh:mm、±hhmm、毫秒', () => {
    expect(c.parseStored('2026-12-07T01:00:00.000Z')).toBe(want);
    expect(c.parseStored('2026-12-07T09:00:00+08:00')).toBe(want);
    expect(c.parseStored('2026-12-07T09:00:00+0800')).toBe(want);
    expect(c.parseStored('2026-12-06T20:00:00-05:00')).toBe(want);
  });
  test('(2) 無時區一律當 +8：到分、到秒、空白分隔', () => {
    expect(c.parseStored('2026-12-07T09:00')).toBe(want);
    expect(c.parseStored('2026-12-07T09:00:00')).toBe(want);
    expect(c.parseStored('2026-12-07 09:00:00')).toBe(want);
    expect(c.parseStored('2026-12-07T09:00:30.5')).toBe(want + 30500);
  });
  test('(3) 只有 HH:mm：配有效的 dateFallback', () => {
    expect(c.parseStored('09:00', '2026-12-07')).toBe(want);
    expect(c.parseStored('9:00', '2026-12-07')).toBe(want);
    expect(c.parseStored('09:00', undefined)).toBeNull();
    expect(c.parseStored('09:00', 'garbage')).toBeNull();
    expect(c.parseStored('25:00', '2026-12-07')).toBeNull();
  });
  test('(4) 空值與壞字串回 null；不存在的日期與時間回 null', () => {
    for (const v of [null, undefined, '', '   ', 'garbage', 123, {}, '2026-12-07', 'T09:00'])
      expect(c.parseStored(v, '2026-12-07')).toBeNull();
    expect(c.parseStored('2026-02-31T09:00')).toBeNull();
    expect(c.parseStored('2026-12-07T24:00')).toBeNull();
    expect(c.parseStored('2026-12-07T09:60')).toBeNull();
  });
  test('前後空白容忍', () => {
    expect(c.parseStored('  2026-12-07T09:00  ')).toBe(want);
  });
});

describe('toStoredIso／minutesBetween／parseHm／isValidDateStr', () => {
  test('toStoredIso：+8 牆上時間轉 UTC ISO', () => {
    expect(c.toStoredIso('2026-12-07', '09:00')).toBe('2026-12-07T01:00:00.000Z');
    expect(c.toStoredIso('2026-12-07', '00:30')).toBe('2026-12-06T16:30:00.000Z');
  });
  test('toStoredIso：壞輸入回 null', () => {
    expect(c.toStoredIso('2026-02-30', '09:00')).toBeNull();
    expect(c.toStoredIso('2026-12-07', '24:00')).toBeNull();
    expect(c.toStoredIso('2026-12-07', '9:00')).toBeNull();
    expect(c.toStoredIso('2026-12-07', '')).toBeNull();
    expect(c.toStoredIso(null, '09:00')).toBeNull();
  });
  test('minutesBetween 用 Math.round', () => {
    expect(c.minutesBetween(0, 125 * 60000 + 20000)).toBe(125);
    expect(c.minutesBetween(0, 125 * 60000 + 40000)).toBe(126);
    expect(c.minutesBetween(100000, 0)).toBe(-2);
    expect(c.minutesBetween(NaN, 0)).toBeNull();
    expect(c.minutesBetween(0, null)).toBeNull();
  });
  test('parseHm／isValidDateStr', () => {
    expect(c.parseHm('09:05')).toBe(545);
    expect(c.parseHm('9:05')).toBeNull();
    expect(c.parseHm('24:00')).toBeNull();
    expect(c.parseHm(null)).toBeNull();
    expect(c.isValidDateStr('2024-02-29')).toBe(true);
    expect(c.isValidDateStr('2026-02-29')).toBe(false);
    expect(c.isValidDateStr('2026-1-1')).toBe(false);
  });
});

describe('recordDay', () => {
  test('用 date 欄位；格式不對退回上班時間的營業日；都不行 null', () => {
    expect(c.recordDay({ date: '2026-12-07', clock_in: '2026-12-08T01:00:00.000Z' })).toBe(
      '2026-12-07'
    );
    expect(c.recordDay({ date: 'junk', clock_in: '2026-12-06T16:30:00.000Z' })).toBe('2026-12-07');
    expect(c.recordDay({ date: 'junk', clock_in: 'junk' })).toBeNull();
    expect(c.recordDay({ date: null, clock_in: null })).toBeNull();
  });
});

describe('isPendingFix（待補登唯一定義）', () => {
  const now = TW('2026-12-07T22:00');
  const open = (inStr, extra = {}) => ({
    id: 'r',
    clock_in: inStr,
    clock_out: null,
    clockout_missing: 0,
    date: '2026-12-07',
    ...extra,
  });
  test('clockout_missing=1 一律是（含已有 clock_out 佔位值）', () => {
    expect(c.isPendingFix({ clock_in: 'x', clock_out: 'x', clockout_missing: 1 }, now)).toBe(true);
    expect(c.isPendingFix({ clock_in: 'x', clock_out: 'x', clockout_missing: '1' }, now)).toBe(
      true
    );
  });
  test('已簽退且沒旗標：不是', () => {
    expect(c.isPendingFix({ clock_in: 'a', clock_out: 'b', clockout_missing: 0 }, now)).toBe(false);
    expect(c.isPendingFix({ clock_in: 'a', clock_out: 'b' }, now)).toBe(false);
  });
  test('未簽退：剛好 13 小時不是（嚴格大於，與 flagStaleOpenRecords 一致）；多 1 毫秒才是', () => {
    const inMs = now - 13 * H;
    expect(c.isPendingFix(open(new Date(inMs).toISOString()), now)).toBe(false);
    expect(c.isPendingFix(open(new Date(inMs - 1).toISOString()), now)).toBe(true);
  });
  test('未簽退：12 小時 59 分不是、13 小時 01 分是', () => {
    expect(c.isPendingFix(open(new Date(now - 12 * H - 59 * 60000).toISOString()), now)).toBe(
      false
    );
    expect(c.isPendingFix(open(new Date(now - 13 * H - 60000).toISOString()), now)).toBe(true);
  });
  test('未簽退且上班時間解析不出來：算待補登', () => {
    expect(c.isPendingFix(open('garbage'), now)).toBe(true);
    expect(c.isPendingFix(open(''), now)).toBe(true);
    expect(c.isPendingFix(open(null), now)).toBe(true);
  });
  test('無時區的上班時間用 +8 判斷（不受容器時區影響）', () => {
    // 08:00 +8 開卡，現在 22:00 +8 → 14 小時
    expect(c.isPendingFix(open('2026-12-07T08:00'), now)).toBe(true);
    expect(c.isPendingFix(open('2026-12-07T10:00'), now)).toBe(false);
  });
  test('只有 HH:mm 的上班時間配 date', () => {
    expect(c.isPendingFix(open('08:00'), now)).toBe(true);
    expect(c.isPendingFix(open('10:00'), now)).toBe(false);
  });
  test('空值', () => {
    expect(c.isPendingFix(null, now)).toBe(false);
  });
});

describe('isLate／lateMinutes', () => {
  const rule = { startTime: '09:00', graceMinutes: 10 };
  test('邊界：上班時間加寬限當分鐘不算遲到，多 1 分才算', () => {
    expect(c.isLate(TW('2026-12-07T09:10'), rule)).toBe(false);
    expect(c.isLate(TW('2026-12-07T09:11'), rule)).toBe(true);
    expect(c.isLate(TW('2026-12-07T08:59'), rule)).toBe(false);
  });
  test('遲到分鐘從上班時間起算（不扣寬限）', () => {
    expect(c.lateMinutes(TW('2026-12-07T09:18'), rule)).toBe(18);
    expect(c.lateMinutes(TW('2026-12-07T09:05'), rule)).toBeNull();
  });
  test('寬限為 0；接受資料庫欄位形狀', () => {
    expect(c.isLate(TW('2026-12-07T09:01'), { startTime: '09:00', graceMinutes: 0 })).toBe(true);
    expect(c.isLate(TW('2026-12-07T09:01'), { start_time: '09:00', grace_minutes: 5 })).toBe(false);
    expect(c.isLate(TW('2026-12-07T09:30'), { start_time: '09:00' })).toBe(true);
  });
  test('沒有或壞掉的規則、壞時間：一律不遲到', () => {
    expect(c.isLate(TW('2026-12-07T23:00'), null)).toBe(false);
    expect(c.isLate(TW('2026-12-07T23:00'), undefined)).toBe(false);
    expect(c.isLate(TW('2026-12-07T23:00'), { startTime: 'x' })).toBe(false);
    expect(c.isLate(NaN, rule)).toBe(false);
  });
});

describe('groupUserDays（一人一天一列）', () => {
  const now = TW('2026-12-07T23:00');
  const r = (o) => ({ user_id: 'u1', date: '2026-12-07', clockout_missing: 0, is_manual: 0, ...o });

  test('同日兩班合成一列：firstIn 最早、lastOut 最晚、工時加總、shifts 依上班時間排序', () => {
    const rows = c.groupUserDays(
      [
        r({
          id: 'b',
          clock_in: '2026-12-07T05:00:00.000Z',
          clock_out: '2026-12-07T09:00:00.000Z',
          duration_minutes: 240,
        }),
        r({
          id: 'a',
          clock_in: '2026-12-07T00:00:00.000Z',
          clock_out: '2026-12-07T03:00:00.000Z',
          duration_minutes: 180,
        }),
      ],
      now
    );
    expect(rows).toHaveLength(1);
    const g = rows[0];
    expect(g.firstClockIn).toBe('2026-12-07T00:00:00.000Z');
    expect(g.lastClockOut).toBe('2026-12-07T09:00:00.000Z');
    expect(g.minutes).toBe(420);
    expect(g.shifts.map((s) => s.id)).toEqual(['a', 'b']);
    expect(g.done).toBe(true);
    expect(g.pending).toBe(false);
    expect(g.mismatch).toBe(false);
  });

  test('待補登那筆：工時不加總、仍計入 firstIn、pending=true、done 由其他筆決定', () => {
    const rows = c.groupUserDays(
      [
        r({
          id: 'p',
          clock_in: '2026-12-07T00:00:00.000Z',
          clock_out: '2026-12-07T00:00:00.000Z',
          duration_minutes: 0,
          clockout_missing: 1,
        }),
        r({
          id: 'ok',
          clock_in: '2026-12-07T05:00:00.000Z',
          clock_out: '2026-12-07T07:00:00.000Z',
          duration_minutes: 120,
        }),
      ],
      now
    );
    const g = rows[0];
    expect(g.pending).toBe(true);
    expect(g.pendingCount).toBe(1);
    expect(g.minutes).toBe(120);
    expect(g.firstClockIn).toBe('2026-12-07T00:00:00.000Z');
    expect(g.done).toBe(true);
    expect(g.shifts.find((s) => s.id === 'p').pending).toBe(true);
    expect(g.shifts.find((s) => s.id === 'p').minutes).toBe(0);
  });

  test('只有待補登 → done=false；只有未簽退（未滿 13 小時）→ working=true', () => {
    const only = c.groupUserDays(
      [
        r({
          id: 'p',
          clock_in: '2026-12-07T00:00:00.000Z',
          clock_out: '2026-12-07T00:00:00.000Z',
          duration_minutes: 0,
          clockout_missing: 1,
        }),
      ],
      now
    )[0];
    expect(only.done).toBe(false);
    const w = c.groupUserDays(
      [r({ id: 'w', clock_in: new Date(now - 2 * H).toISOString(), clock_out: null })],
      now
    )[0];
    expect(w.working).toBe(true);
    expect(w.pending).toBe(false);
  });

  test('未簽退超過 13 小時（資料庫還沒標旗標）也算待補登', () => {
    const g = c.groupUserDays(
      [r({ id: 'x', clock_in: new Date(now - 14 * H).toISOString(), clock_out: null })],
      now
    )[0];
    expect(g.pending).toBe(true);
    expect(g.working).toBe(false);
  });

  test('補登筆數與 hasManual', () => {
    const g = c.groupUserDays(
      [
        r({
          id: 'm',
          clock_in: '2026-12-07T00:00:00.000Z',
          clock_out: '2026-12-07T08:00:00.000Z',
          duration_minutes: 480,
          is_manual: 1,
        }),
        r({
          id: 'n',
          clock_in: '2026-12-07T09:00:00.000Z',
          clock_out: '2026-12-07T10:00:00.000Z',
          duration_minutes: 60,
        }),
      ],
      now
    )[0];
    expect(g.manualCount).toBe(1);
    expect(g.hasManual).toBe(true);
  });

  test('工時與時間不符：差超過 1 分鐘標記（不修改）；差 1 分鐘以內不標', () => {
    const bad = c.groupUserDays(
      [
        r({
          id: 'bad',
          clock_in: '2026-12-07T00:00:00.000Z',
          clock_out: '2026-12-07T09:00:00.000Z',
          duration_minutes: 1020,
        }),
      ],
      now
    )[0];
    expect(bad.mismatch).toBe(true);
    expect(bad.shifts[0].minutes).toBe(1020); // 存值照原樣，不重算
    const ok = c.groupUserDays(
      [
        r({
          id: 'ok',
          clock_in: '2026-12-07T00:00:00.000Z',
          clock_out: '2026-12-07T09:00:00.000Z',
          duration_minutes: 541,
        }),
      ],
      now
    )[0];
    expect(ok.mismatch).toBe(false);
  });

  test('混合格式也能比對：補登的無時區字串與 ISO 上班時間', () => {
    // 上班 ISO 01:00Z = 09:00 +8；下班無時區 '2026-12-07T18:00' = 18:00 +8 -> 540
    const g = c.groupUserDays(
      [
        r({
          id: 'm',
          clock_in: '2026-12-07T01:00:00.000Z',
          clock_out: '2026-12-07T18:00',
          duration_minutes: 540,
          is_manual: 1,
        }),
      ],
      now
    )[0];
    expect(g.mismatch).toBe(false);
    // 若舊資料在 UTC 容器算成 1020，就會被標出來
    const old = c.groupUserDays(
      [
        r({
          id: 'o',
          clock_in: '2026-12-07T01:00:00.000Z',
          clock_out: '2026-12-07T18:00',
          duration_minutes: 1020,
          is_manual: 1,
        }),
      ],
      now
    )[0];
    expect(old.mismatch).toBe(true);
  });

  test('壞時間：timeError 標記，不拋錯；date 壞但上班時間好 → 退回上班時間的營業日；兩者都壞 → 略過', () => {
    const rows = c.groupUserDays(
      [
        r({ id: 'e1', clock_in: 'garbage', clock_out: null }),
        r({
          id: 'e2',
          date: 'junk',
          clock_in: '2026-12-06T16:30:00.000Z',
          clock_out: '2026-12-06T17:30:00.000Z',
          duration_minutes: 60,
        }),
        r({ id: 'e3', date: 'junk', clock_in: 'junk', clock_out: null }),
      ],
      now
    );
    expect(rows.map((g) => g.date)).toEqual(['2026-12-07']);
    const g = rows[0];
    expect(g.timeError).toBe(true);
    expect(g.shifts.map((s) => s.id).sort()).toEqual(['e1', 'e2']);
    expect(g.pending).toBe(true); // e1：未簽退且上班時間壞 → 待補登
  });

  test('不同人、不同日分成不同列，依日期再依人排序', () => {
    const rows = c.groupUserDays(
      [
        r({
          id: '1',
          user_id: 'b',
          date: '2026-12-06',
          clock_in: '2026-12-06T01:00:00.000Z',
          clock_out: '2026-12-06T02:00:00.000Z',
          duration_minutes: 60,
        }),
        r({
          id: '2',
          user_id: 'a',
          date: '2026-12-07',
          clock_in: '2026-12-07T01:00:00.000Z',
          clock_out: '2026-12-07T02:00:00.000Z',
          duration_minutes: 60,
        }),
        r({
          id: '3',
          user_id: 'b',
          date: '2026-12-07',
          clock_in: '2026-12-07T01:00:00.000Z',
          clock_out: '2026-12-07T02:00:00.000Z',
          duration_minutes: 60,
        }),
      ],
      now
    );
    expect(rows.map((g) => `${g.date}/${g.userId}`)).toEqual([
      '2026-12-06/b',
      '2026-12-07/a',
      '2026-12-07/b',
    ]);
  });

  test('空輸入', () => {
    expect(c.groupUserDays([], now)).toEqual([]);
    expect(c.groupUserDays(undefined, now)).toEqual([]);
  });
});

describe('buildRoster（今日名單）', () => {
  const NOW = TW('2026-12-07T10:00'); // 週一 10:00
  const TODAY = '2026-12-07';
  const rules = { A: { startTime: '09:00', graceMinutes: 10 } };
  const users = [
    { id: 'a1', name: '甲', department: 'A', role: 'EMPLOYEE' },
    { id: 'a2', name: '乙', department: 'A', role: 'EMPLOYEE' },
    { id: 'b1', name: '丙', department: 'B', role: 'EMPLOYEE' },
  ];
  const rec = (o) => ({
    user_id: 'a1',
    date: TODAY,
    clockout_missing: 0,
    is_manual: 0,
    clock_out: null,
    duration_minutes: null,
    ...o,
  });
  const build = (extra = {}) =>
    c.buildRoster({ users, records: [], leaves: [], schedules: [], rules, nowMs: NOW, ...extra });
  const row = (res, id) => res.rows.find((r) => r.userId === id);

  test('日期用營業日；母集與摘要', () => {
    const res = build();
    expect(res.date).toBe(TODAY);
    expect(res.rows).toHaveLength(3);
    expect(res.summary.expected).toBe(3);
  });

  test('停用（is_active=0）與免打卡（exclude_from_attendance=1）不在母集；欄位缺少視為在職', () => {
    const res = build({
      users: [
        ...users,
        { id: 'x1', name: '停用', department: 'A', is_active: 0 },
        { id: 'x2', name: '免打卡', department: 'A', exclude_from_attendance: 1 },
        { id: 'x3', name: '正常', department: 'A', is_active: 1, exclude_from_attendance: 0 },
      ],
    });
    expect(res.rows.map((r) => r.userId).sort()).toEqual(['a1', 'a2', 'b1', 'x3']);
  });

  test('沒紀錄、沒規則的部門 → NOT_YET，不判沒到也不判遲到', () => {
    const b = row(build(), 'b1');
    expect(b.state).toBe('NOT_YET');
    expect(b.overdue).toBe(false);
    expect(b.notDue).toBe(false);
    expect(b.late).toBeNull();
    expect(b.hasRule).toBe(false);
  });

  test('有規則、現在 10:00 已超過 09:10 → overdue（沒到）', () => {
    const a = row(build(), 'a2');
    expect(a.state).toBe('NOT_YET');
    expect(a.overdue).toBe(true);
    expect(a.notDue).toBe(false);
    expect(build().summary.overdue).toBe(2);
  });

  test('有規則、現在還沒到上班時間 → notDue，不算沒到', () => {
    const res = build({ nowMs: TW('2026-12-07T08:30') });
    const a = row(res, 'a2');
    expect(a.notDue).toBe(true);
    expect(a.overdue).toBe(false);
    expect(res.summary.overdue).toBe(0);
    expect(res.summary.notDue).toBe(2);
  });

  test('有規則、介於上班時間與寬限之間 → 既不是 notDue 也不是 overdue', () => {
    const a = row(build({ nowMs: TW('2026-12-07T09:05') }), 'a2');
    expect(a.notDue).toBe(false);
    expect(a.overdue).toBe(false);
  });

  test('上班中：有未簽退紀錄；遲到判定依第一次打卡', () => {
    const res = build({
      records: [rec({ id: 'r1', clock_in: new Date(TW('2026-12-07T09:30')).toISOString() })],
    });
    const a = row(res, 'a1');
    expect(a.state).toBe('WORKING');
    expect(a.late).toBe(true);
    expect(a.lateMinutes).toBe(30);
    expect(a.openRecordId).toBe('r1');
    expect(a.firstClockInAt).toBe(new Date(TW('2026-12-07T09:30')).toISOString());
    expect(res.summary.working).toBe(1);
    expect(res.summary.late).toBe(1);
  });

  test('準時（含寬限內）不遲到：late=false', () => {
    const a = row(
      build({
        records: [rec({ id: 'r', clock_in: new Date(TW('2026-12-07T09:10')).toISOString() })],
      }),
      'a1'
    );
    expect(a.late).toBe(false);
    expect(a.lateMinutes).toBeNull();
  });

  test('沒規則的部門有打卡：只給第一次打卡時間，late=null', () => {
    const b = row(
      build({
        records: [
          rec({ id: 'r', user_id: 'b1', clock_in: new Date(TW('2026-12-07T11:00')).toISOString() }),
        ],
      }),
      'b1'
    );
    expect(b.state).toBe('WORKING');
    expect(b.late).toBeNull();
    expect(b.firstClockInAt).not.toBeNull();
  });

  test('已下班：DONE；firstIn 取最早、lastOut 取最晚、工時加總（排除待補登）', () => {
    const res = build({
      records: [
        rec({
          id: '1',
          clock_in: new Date(TW('2026-12-07T08:00')).toISOString(),
          clock_out: new Date(TW('2026-12-07T09:00')).toISOString(),
          duration_minutes: 60,
        }),
        rec({
          id: '2',
          clock_in: new Date(TW('2026-12-07T09:30')).toISOString(),
          clock_out: new Date(TW('2026-12-07T09:45')).toISOString(),
          duration_minutes: 15,
        }),
      ],
    });
    const a = row(res, 'a1');
    expect(a.state).toBe('DONE');
    expect(a.minutes).toBe(75);
    expect(a.firstClockInAt).toBe(new Date(TW('2026-12-07T08:00')).toISOString());
    expect(a.lastClockOutAt).toBe(new Date(TW('2026-12-07T09:45')).toISOString());
    expect(a.late).toBe(false);
  });

  test('只有待補登（今天、clockout_missing=1）→ MISSING；仍有 firstIn 與遲到判定；清單與計數都出現', () => {
    const ci = new Date(TW('2026-12-07T09:40')).toISOString();
    const res = build({
      records: [
        rec({ id: 'p', clock_in: ci, clock_out: ci, duration_minutes: 0, clockout_missing: 1 }),
      ],
    });
    const a = row(res, 'a1');
    expect(a.state).toBe('MISSING');
    expect(a.missingRecordId).toBe('p');
    expect(a.late).toBe(true);
    expect(res.pendingFixes.map((p) => p.recordId)).toEqual(['p']);
    expect(res.summary.missing).toBe(1);
    expect(res.summary.missingToday).toBe(1);
  });

  test('有實際打卡優先於待補登：同日一筆待補登、一筆已簽退 → DONE，但待補登仍在清單', () => {
    const res = build({
      records: [
        rec({
          id: 'p',
          clock_in: new Date(TW('2026-12-07T08:00')).toISOString(),
          clock_out: new Date(TW('2026-12-07T08:00')).toISOString(),
          clockout_missing: 1,
          duration_minutes: 0,
        }),
        rec({
          id: 'ok',
          clock_in: new Date(TW('2026-12-07T09:00')).toISOString(),
          clock_out: new Date(TW('2026-12-07T09:30')).toISOString(),
          duration_minutes: 30,
        }),
      ],
    });
    expect(row(res, 'a1').state).toBe('DONE');
    expect(res.pendingFixes).toHaveLength(1);
  });

  test('待補登清單：近 30 天內才列；第 31 天前不列；其他部門人員的也列（只看母集）', () => {
    const mk = (id, date, uid = 'a1') =>
      rec({
        id,
        user_id: uid,
        date,
        clock_in: `${date}T08:00`,
        clock_out: `${date}T08:00`,
        clockout_missing: 1,
        duration_minutes: 0,
      });
    const res = build({
      records: [
        mk('in30', '2026-11-07'),
        mk('out31', '2026-11-06'),
        mk('other', '2026-12-01', 'b1'),
      ],
    });
    expect(res.pendingFixes.map((p) => p.recordId)).toEqual(['in30', 'other']);
  });

  test('母集外的人（停用）的待補登不列', () => {
    const res = build({
      users: [...users, { id: 'x', name: 'x', department: 'A', is_active: 0 }],
      records: [
        rec({
          id: 'p',
          user_id: 'x',
          clock_in: '2026-12-01T08:00',
          clock_out: '2026-12-01T08:00',
          clockout_missing: 1,
          date: '2026-12-01',
        }),
      ],
    });
    expect(res.pendingFixes).toHaveLength(0);
  });

  test('昨天開卡、今天仍未簽退且未滿 13 小時 → 今天 WORKING（fromPrevDay），不判遲到', () => {
    const res = build({
      nowMs: TW('2026-12-07T04:00'),
      records: [
        rec({
          id: 'n',
          date: '2026-12-06',
          clock_in: new Date(TW('2026-12-06T20:00')).toISOString(),
        }),
      ],
    });
    const a = row(res, 'a1');
    expect(a.state).toBe('WORKING');
    expect(a.fromPrevDay).toBe(true);
    expect(a.late).toBeNull();
    expect(a.overdue).toBe(false);
    expect(res.pendingFixes).toHaveLength(0);
  });

  test('昨天開卡、已超過 13 小時未簽退 → 只進待補登清單，今天那一列照沒打卡判定', () => {
    const res = build({
      records: [
        rec({
          id: 'o',
          date: '2026-12-06',
          clock_in: new Date(TW('2026-12-06T08:00')).toISOString(),
        }),
      ],
    });
    const a = row(res, 'a1');
    expect(a.state).toBe('NOT_YET');
    expect(a.overdue).toBe(true);
    expect(res.pendingFixes.map((p) => p.recordId)).toEqual(['o']);
  });

  test('整天請假（已批准）→ ON_LEAVE；未批准的不算；沒落在今天的不算', () => {
    const lv = (o) => ({
      user_id: 'a2',
      leave_type: 'ANNUAL',
      start_date: TODAY,
      end_date: TODAY,
      start_period: 'FULL',
      end_period: 'FULL',
      status: 'APPROVED',
      ...o,
    });
    const a = (res) => row(res, 'a2');
    expect(a(build({ leaves: [lv()] })).state).toBe('ON_LEAVE');
    expect(a(build({ leaves: [lv()] })).overdue).toBe(false);
    expect(
      a(build({ leaves: [lv({ start_date: '2026-12-05', end_date: '2026-12-09' })] })).state
    ).toBe('ON_LEAVE');
    expect(a(build({ leaves: [lv({ status: 'PENDING' })] })).state).toBe('NOT_YET');
    expect(
      a(build({ leaves: [lv({ start_date: '2026-12-08', end_date: '2026-12-08' })] })).state
    ).toBe('NOT_YET');
    expect(build({ leaves: [lv()] }).summary.onLeave).toBe(1);
  });

  test('請假但仍有打卡：以打卡為準，並帶 leave 資訊', () => {
    const res = build({
      leaves: [
        {
          user_id: 'a1',
          leave_type: 'SICK',
          start_date: TODAY,
          end_date: TODAY,
          status: 'APPROVED',
        },
      ],
      records: [rec({ id: 'r', clock_in: new Date(TW('2026-12-07T09:00')).toISOString() })],
    });
    const a = row(res, 'a1');
    expect(a.state).toBe('WORKING');
    expect(a.leave).toEqual({ type: 'SICK', half: false });
  });

  test('半天假（邊界日非 FULL）：不判沒到、不判遲到，標 halfLeave', () => {
    const half = {
      user_id: 'a2',
      leave_type: 'PERSONAL',
      start_date: TODAY,
      end_date: TODAY,
      start_period: 'PM',
      end_period: 'FULL',
      status: 'APPROVED',
    };
    const res = build({ leaves: [half] });
    const a = row(res, 'a2');
    expect(a.state).toBe('NOT_YET');
    expect(a.overdue).toBe(false);
    expect(a.halfLeave).toBe(true);
    // 半天假的人有打卡，遲到也不判
    const res2 = build({
      leaves: [{ ...half, user_id: 'a1' }],
      records: [rec({ id: 'r', clock_in: new Date(TW('2026-12-07T10:00')).toISOString() })],
    });
    expect(row(res2, 'a1').late).toBeNull();
    expect(row(res2, 'a1').halfLeave).toBe(true);
  });

  test('多日假的中間日是整天假，即使邊界日是半天', () => {
    const l = {
      user_id: 'a2',
      leave_type: 'ANNUAL',
      start_date: '2026-12-06',
      end_date: '2026-12-09',
      start_period: 'PM',
      end_period: 'AM',
      status: 'APPROVED',
    };
    expect(row(build({ leaves: [l] }), 'a2').state).toBe('ON_LEAVE');
  });

  test('排休（已批准、本月 selected_days 含今天）→ OFF_DUTY；字串或陣列皆可；其他月份不算', () => {
    const sc = (o) => ({
      user_id: 'a2',
      year: 2026,
      month: 12,
      selected_days: '[7,14]',
      status: 'APPROVED',
      ...o,
    });
    expect(row(build({ schedules: [sc()] }), 'a2').state).toBe('OFF_DUTY');
    expect(row(build({ schedules: [sc({ selected_days: [7] })] }), 'a2').state).toBe('OFF_DUTY');
    expect(row(build({ schedules: [sc({ selected_days: '[8]' })] }), 'a2').state).toBe('NOT_YET');
    expect(row(build({ schedules: [sc({ month: 11 })] }), 'a2').state).toBe('NOT_YET');
    expect(row(build({ schedules: [sc({ status: 'PENDING' })] }), 'a2').state).toBe('NOT_YET');
    expect(row(build({ schedules: [sc({ selected_days: 'not json' })] }), 'a2').state).toBe(
      'NOT_YET'
    );
    expect(build({ schedules: [sc()] }).summary.offDuty).toBe(1);
  });

  test('排休日仍有打卡：以打卡為準', () => {
    const res = build({
      schedules: [
        { user_id: 'a1', year: 2026, month: 12, selected_days: '[7]', status: 'APPROVED' },
      ],
      records: [rec({ id: 'r', clock_in: new Date(TW('2026-12-07T09:00')).toISOString() })],
    });
    expect(row(res, 'a1').state).toBe('WORKING');
    expect(row(res, 'a1').offDuty).toBe(true);
  });

  test('沒有部門的人：無規則、NOT_YET、不判沒到', () => {
    const res = build({ users: [{ id: 'n', name: '無部門', department: null }] });
    expect(res.rows[0].department).toBe('');
    expect(res.rows[0].state).toBe('NOT_YET');
    expect(res.rows[0].overdue).toBe(false);
  });

  test('跨日界線：UTC 16:30 仍是營業日隔天（名單日期以 +8 為準）', () => {
    const res = c.buildRoster({ users, records: [], rules, nowMs: U(2026, 12, 6, 16, 30) });
    expect(res.date).toBe('2026-12-07');
  });

  test('不修改傳入資料', () => {
    const records = [rec({ id: 'r', clock_in: '2026-12-07T09:00', clock_out: null })];
    const snapshot = JSON.stringify({ users, records });
    build({ records });
    expect(JSON.stringify({ users, records })).toBe(snapshot);
  });
});
