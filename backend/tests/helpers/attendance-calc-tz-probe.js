// 由 attendance-calc.test.js 以子行程啟動（環境變數 TZ 在行程啟動時生效）。
// 印出一份 JSON：本行程的時區偏移＋一批與時區無關才算對的計算結果。
const c = require('../../dist/utils/attendance-calc');

const U = (y, mo, d, h = 0, mi = 0, s = 0) => Date.UTC(y, mo - 1, d, h, mi, s);

// 整天沒打卡的探針：只有 u1 一人（規則 8 不會成立），現在＝2026-12-15 10:00 台灣時間，回 u1 的日期
const absentRec = (day, hm) => ({
  id: `${day}-${hm}`,
  user_id: 'u1',
  date: day,
  clock_in: c.toStoredIso(day, hm),
  clock_out: null,
});
const absentDates = (
  userOverride,
  { rule = { startTime: '09:00', graceMinutes: 0 }, records = [] } = {}
) =>
  c
    .findAbsentDays({
      users: [
        {
          id: 'u1',
          department: 'A',
          role: 'EMPLOYEE',
          is_active: 1,
          exclude_from_attendance: 0,
          created_at: '2026-01-01 00:00:00',
          ...userOverride,
        },
      ],
      records,
      leaves: [],
      schedules: [
        { user_id: 'u1', year: 2026, month: 12, selected_days: '[]', status: 'APPROVED' },
      ],
      rules: { A: rule },
      nowMs: Date.parse('2026-12-15T10:00:00+08:00'),
    })
    .map((x) => x.date);

const out = {
  // 只用來證明子行程真的換了時區；結果本身會因 TZ 不同而不同
  tzOffsetMinutes: new Date(U(2026, 12, 7, 12)).getTimezoneOffset(),
  results: {
    bizDate_before: c.bizDate(U(2026, 12, 6, 15, 59, 59)),
    bizDate_after: c.bizDate(U(2026, 12, 6, 16, 0, 0)),
    bizMinutes_0000: c.bizMinutesOfDay(U(2026, 12, 6, 16, 0, 0)),
    bizMinutes_0832: c.bizMinutesOfDay(U(2026, 12, 7, 0, 32, 0)),
    week_mon: c.weekStartSunday('2026-12-07'),
    week_sun: c.weekStartSunday('2026-12-06'),
    week_sat: c.weekStartSunday('2026-12-05'),
    week_newyear: c.weekStartSunday('2026-01-01'),
    parse_noTz: c.parseStored('2026-12-07T09:00', null),
    parse_noTz_ss: c.parseStored('2026-12-07T09:00:30', null),
    parse_z: c.parseStored('2026-12-07T01:00:00.000Z', null),
    parse_hm: c.parseStored('09:00', '2026-12-07'),
    toStored: c.toStoredIso('2026-12-07', '00:30'),
    isPending_noTz_12h: c.isPendingFix(
      { clock_in: '2026-12-07T08:00', clock_out: null, clockout_missing: 0, date: '2026-12-07' },
      Date.parse('2026-12-07T20:00:00+08:00')
    ),
    isPending_noTz_14h: c.isPendingFix(
      { clock_in: '2026-12-07T08:00', clock_out: null, clockout_missing: 0, date: '2026-12-07' },
      Date.parse('2026-12-07T22:00:00+08:00')
    ),
    late_0910: c.isLate(Date.parse('2026-12-07T09:10:00+08:00'), {
      startTime: '09:00',
      graceMinutes: 5,
    }),
    late_0905: c.isLate(Date.parse('2026-12-07T09:05:00+08:00'), {
      startTime: '09:00',
      graceMinutes: 5,
    }),
    // UTC 時間 01:10 在營業時區是 09:10
    late_utcWall: c.isLate(U(2026, 12, 7, 1, 10), { startTime: '09:00', graceMinutes: 5 }),
    roster_date: c.buildRoster({ users: [], records: [], nowMs: U(2026, 12, 6, 16, 30) }).date,
    // 整天沒打卡：建立日無時區標記＝UTC，台灣日期是 12/10，所以第一個要問的是 12/11
    absent_createdAt: absentDates({ created_at: '2026-12-09 17:00:00' })[0],
    // 夜班：12/12 20:00 的班不能算成 12/13 的打卡
    absent_night: absentDates(
      {},
      {
        rule: { startTime: '20:00', graceMinutes: 0 },
        records: [absentRec('2026-12-12', '20:00')],
      }
    ).includes('2026-12-13'),
    // 00:00 上班、12/13 23:55 打卡：12/14 不問
    absent_midnight: absentDates(
      {},
      {
        rule: { startTime: '00:00', graceMinutes: 0 },
        records: [absentRec('2026-12-13', '23:55')],
      }
    ).includes('2026-12-14'),
  },
};
process.stdout.write(JSON.stringify(out));
