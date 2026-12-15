/**
 * 整天沒打卡的判定（純函式）：findAbsentDays / belongsToDay。
 * 現在固定為 2026-12-15 10:00 台灣時間。
 */
const calc = require('../dist/utils/attendance-calc');

const NOW = '2026-12-15T10:00:00+08:00';
const user = (id, o = {}) => ({
  id,
  department: 'A',
  role: 'EMPLOYEE',
  is_active: 1,
  exclude_from_attendance: 0,
  created_at: '2026-01-01 00:00:00',
  ...o,
});
const rec = (userId, day, hm, o = {}) => ({
  id: `${userId}-${day}-${hm}`,
  user_id: userId,
  date: day,
  clock_in: calc.toStoredIso(day, hm),
  clock_out: null,
  ...o,
});
const sched = (userId, year, month, days = '[]', status = 'APPROVED') => ({
  user_id: userId,
  year,
  month,
  selected_days: days,
  status,
});
const leave = (userId, from, to, status, period = 'FULL') => ({
  user_id: userId,
  start_date: from,
  end_date: to,
  status,
  start_period: period,
  end_period: period,
});
const range = (from, to) => {
  const out = [];
  for (let d = from; d <= to; d = calc.addDaysStr(d, 1)) out.push(d);
  return out;
};
// 預設只有 u1 一人，所以規則 8 不會成立；回 u1 的日期
function datesOf({
  u = {},
  records = [],
  leaves = [],
  schedules = [sched('u1', 2026, 12)],
  rules = { A: { startTime: '09:00', graceMinutes: 0 } },
  now = NOW,
  others = [],
  who = 'u1',
} = {}) {
  return calc
    .findAbsentDays({
      users: [user('u1', u), ...others],
      records,
      leaves,
      schedules,
      rules,
      nowMs: Date.parse(now),
    })
    .filter((x) => x.userId === who)
    .map((x) => x.date);
}
const NIGHT = { A: { startTime: '20:00', graceMinutes: 0 } };

test('回看 14 天、不含今天、舊的在前', () =>
  expect(datesOf()).toEqual(range('2026-12-01', '2026-12-14')));
test.each([
  ['沒有上班時間規則', { rules: {} }],
  ['上班時間格式壞掉', { rules: { A: { startTime: '25:00', graceMinutes: 0 } } }],
  ['沒有排休表', { schedules: [] }],
  ['排休表待審', { schedules: [sched('u1', 2026, 12, '[]', 'PENDING')] }],
  ['排休表 JSON 壞掉', { schedules: [sched('u1', 2026, 12, '{bad')] }],
  ['排休表不是陣列', { schedules: [sched('u1', 2026, 12, '{}')] }],
  ['不列入出勤', { u: { exclude_from_attendance: 1 } }],
  ['停用', { u: { is_active: 0 } }],
  ['建立日解析不出來', { u: { created_at: 'abc' } }],
])('%s：不問', (_, o) => expect(datesOf(o)).toEqual([]));
test('建立日空值：視為舊帳號', () => expect(datesOf({ u: { created_at: null } })).toHaveLength(14));
test.each(['2026-12-09 17:00:00', '2026-12-09T17:00:00.000Z'])(
  '建立日 %s 是台灣 12/10，從 12/11 開始問',
  (created_at) => {
    expect(datesOf({ u: { created_at } })[0]).toBe('2026-12-11');
  }
);
test.each(['APPROVED', 'PENDING', 'CONFLICT'])('%s 半天假：不問', (s) => {
  expect(datesOf({ leaves: [leave('u1', '2026-12-14', '2026-12-14', s, 'AM')] })).not.toContain(
    '2026-12-14'
  );
});
test('多天假單：首日、中間日、末日都不問，隔天要問', () => {
  const r = datesOf({ leaves: [leave('u1', '2026-12-08', '2026-12-10', 'APPROVED')] });
  for (const d of ['2026-12-08', '2026-12-09', '2026-12-10']) expect(r).not.toContain(d);
  expect(r).toContain('2026-12-11');
});
test.each(['REJECTED', 'CANCELLED'])('%s 假單不算', (s) => {
  expect(datesOf({ leaves: [leave('u1', '2026-12-14', '2026-12-14', s)] })).toContain('2026-12-14');
});
test('跨月：各月用各月的排休表', () => {
  const r = datesOf({
    now: '2026-12-05T10:00:00+08:00',
    schedules: [sched('u1', 2026, 11, '[25]'), sched('u1', 2026, 12, '[2]')],
  });
  expect(r).toEqual(
    range('2026-11-21', '2026-12-04').filter((d) => d !== '2026-11-25' && d !== '2026-12-02')
  );
});
test('跨月但上月沒有排休表：只問本月', () => {
  expect(datesOf({ now: '2026-12-05T10:00:00+08:00' })).toEqual(range('2026-12-01', '2026-12-04'));
});
test('跨年：1 月回看到去年 12 月', () => {
  const r = datesOf({
    now: '2027-01-05T10:00:00+08:00',
    schedules: [sched('u1', 2026, 12, '[25]'), sched('u1', 2027, 1, '[2]')],
  });
  expect(r).toEqual(
    range('2026-12-22', '2027-01-04').filter((d) => d !== '2026-12-25' && d !== '2027-01-02')
  );
});
test('夜班：前一晚的班不算今天', () => {
  const r = datesOf({
    rules: NIGHT,
    records: [
      rec('u1', '2026-12-12', '20:00', { clock_out: calc.toStoredIso('2026-12-13', '08:00') }),
    ],
  });
  expect(r).not.toContain('2026-12-12');
  expect(r).toContain('2026-12-13');
});
test('夜班：上班時間滿 12 小時才問', () => {
  expect(datesOf({ rules: NIGHT, now: '2026-12-15T07:59:00+08:00' })).not.toContain('2026-12-14');
  expect(datesOf({ rules: NIGHT, now: '2026-12-15T08:00:00+08:00' })).toContain('2026-12-14');
});
test('00:00 上班、前一天 23:55 打卡：當天不問', () => {
  const rules = { A: { startTime: '00:00', graceMinutes: 0 } };
  expect(datesOf({ rules, records: [rec('u1', '2026-12-13', '23:55')] })).not.toContain(
    '2026-12-14'
  );
});
test('相差剛好 12 小時不屬於，11 小時 59 分屬於', () => {
  expect(datesOf({ records: [rec('u1', '2026-12-13', '21:00')] })).toContain('2026-12-14');
  expect(datesOf({ records: [rec('u1', '2026-12-13', '21:01')] })).not.toContain('2026-12-14');
});
test('離線補卡：date 是同步那天，上班時間是前一天，兩天都不問', () => {
  const r = datesOf({ records: [rec('u1', '2026-12-13', '09:00', { date: '2026-12-14' })] });
  expect(r).not.toContain('2026-12-13');
  expect(r).not.toContain('2026-12-14');
});
test('上班時間損毀或漏下班卡的紀錄：那天不問，也不丟錯', () => {
  expect(
    datesOf({ records: [rec('u1', '2026-12-14', '09:00', { clock_in: 'xx' })] })
  ).not.toContain('2026-12-14');
  expect(
    datesOf({ records: [rec('u1', '2026-12-14', '09:00', { clockout_missing: 1 })] })
  ).not.toContain('2026-12-14');
});
test('多人多部門互不影響', () => {
  const o = {
    others: [user('u2', { department: 'B' })],
    rules: { A: { startTime: '09:00' }, B: { startTime: '20:00' } },
    schedules: [sched('u1', 2026, 12), sched('u2', 2026, 12, '[10]')],
    records: [rec('u1', '2026-12-13', '09:00')],
    now: '2026-12-15T07:00:00+08:00',
  };
  // u1 的 12/13 打卡不能擋掉 u2 的 12/13；u2 是夜班，07:00 時還不問 12/14
  expect(datesOf(o)).toEqual(range('2026-12-01', '2026-12-14').filter((d) => d !== '2026-12-13'));
  expect(datesOf({ ...o, who: 'u2' })).toEqual(
    range('2026-12-01', '2026-12-13').filter((d) => d !== '2026-12-10')
  );
});

describe('休息日保險（規則 8）', () => {
  // n 人部門，12/14 當天有 p 人打卡；u1 沒打卡
  const team = (n, p, dept = 'A') => {
    const ids = Array.from({ length: n - 1 }, (_, i) => `m${i + 2}`);
    return {
      others: ids.map((id) => user(id, { department: dept })),
      schedules: ['u1', ...ids].map((id) => sched(id, 2026, 12)),
      records: ids.slice(0, p).map((id) => rec(id, '2026-12-14', '09:00')),
    };
  };
  test.each([
    [2, 0, true],
    [3, 0, false],
    [3, 1, true],
    [5, 1, false],
    [4, 1, true],
    [10, 2, false],
    [10, 3, true],
  ])('應到 %i 人、到 %i 人：要不要問＝%s', (n, p, asked) => {
    expect(datesOf(team(n, p)).includes('2026-12-14')).toBe(asked);
  });
  test('排休或請假的人不算應到', () => {
    const o = team(3, 0);
    o.schedules[2] = sched('m3', 2026, 12, '[14]');
    expect(datesOf(o)).toContain('2026-12-14');
  });
  test('各部門都只有 1 人、全公司 3 人都沒打卡：不問', () => {
    const rules = {
      A: { startTime: '09:00' },
      B: { startTime: '09:00' },
      C: { startTime: '09:00' },
    };
    const others = [user('m2', { department: 'B' }), user('m3', { department: 'C' })];
    const schedules = ['u1', 'm2', 'm3'].map((id) => sched(id, 2026, 12));
    expect(datesOf({ rules, others, schedules })).toEqual([]);
  });
  test('先看部門：A 部門 5 人到 1 人不問，即使全公司到班很高', () => {
    const o = team(5, 1);
    const b = Array.from({ length: 20 }, (_, i) => `b${i}`);
    o.others.push(...b.map((id) => user(id, { department: 'B' })));
    o.schedules.push(...b.map((id) => sched(id, 2026, 12)));
    o.records.push(...b.map((id) => rec(id, '2026-12-14', '09:00')));
    o.rules = { A: { startTime: '09:00' }, B: { startTime: '09:00' } };
    expect(datesOf(o)).not.toContain('2026-12-14');
  });
  test.each(['PENDING', 'CONFLICT', 'APPROVED'])('%s 假單的人不算應到', (s) => {
    expect(
      datesOf({ ...team(3, 0), leaves: [leave('m3', '2026-12-14', '2026-12-14', s)] })
    ).toContain('2026-12-14');
  });
  test.each([{ is_active: 0 }, { exclude_from_attendance: 1 }])('%j 的人不算應到', (flag) => {
    const o = team(3, 0);
    o.others[1] = user('m3', flag);
    expect(datesOf(o)).toContain('2026-12-14');
  });
  test('排休的人來打卡不算實到：應到 3 人、實到 0 人，不問', () => {
    const o = team(4, 0);
    o.schedules[3] = sched('m4', 2026, 12, '[14]');
    o.records = [rec('m4', '2026-12-14', '09:00')];
    expect(datesOf(o)).not.toContain('2026-12-14');
  });
  test('日夜班混合：夜班滿 12 小時後才算進應到與實到', () => {
    const night = ['n1', 'n2', 'n3'];
    const o = {
      rules: { A: { startTime: '09:00' }, C: { startTime: '09:00' }, B: { startTime: '20:00' } },
      others: [
        user('m2'),
        user('m3', { department: 'C' }),
        ...night.map((id) => user(id, { department: 'B' })),
      ],
      schedules: ['u1', 'm2', 'm3', ...night].map((id) => sched(id, 2026, 12)),
      records: night.map((id) => rec(id, '2026-12-14', '20:00')),
    };
    expect(datesOf({ ...o, now: '2026-12-15T07:59:00+08:00' })).not.toContain('2026-12-14');
    expect(datesOf({ ...o, now: '2026-12-15T08:00:00+08:00' })).toContain('2026-12-14');
  });
});
test('100 人只有一人漏一天：只回那一筆', () => {
  const ids = Array.from({ length: 100 }, (_, i) => `p${i}`);
  const records = ids
    .flatMap((id) => range('2026-12-01', '2026-12-14').map((d) => rec(id, d, '09:00')))
    .filter((r) => r.id !== 'p7-2026-12-14-09:00');
  expect(
    calc.findAbsentDays({
      users: ids.map((id) => user(id)),
      schedules: ids.map((id) => sched(id, 2026, 12)),
      leaves: [],
      records,
      rules: { A: { startTime: '09:00' } },
      nowMs: Date.parse(NOW),
    })
  ).toEqual([{ userId: 'p7', date: '2026-12-14' }]);
});
