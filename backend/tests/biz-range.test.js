/**
 * 營業日與區間工具（計畫 3.2、第 5 節 biz-range）。純函式；另用記憶體 SQLite 對照 julianday() 的行為。
 */
const path = require('path');
const { execFileSync } = require('child_process');
const Database = require('better-sqlite3');
const {
  parseBizRange,
  bizDateOfStamp,
  bizDateOfDeadline,
  isRealDate,
  BizRangeError,
} = require('../dist/utils/biz-range');

describe('parseBizRange', () => {
  test('回傳 UTC+8 當日 00:00 與迄日隔天 00:00 的 Z 字串', () => {
    expect(parseBizRange('2026-12-08', '2026-12-08')).toEqual({
      from: '2026-12-08',
      to: '2026-12-08',
      fromUtc: '2026-12-07T16:00:00.000Z',
      toUtcExclusive: '2026-12-08T16:00:00.000Z',
    });
    expect(parseBizRange('2026-12-30', '2026-12-31').toUtcExclusive).toBe(
      '2026-12-31T16:00:00.000Z'
    );
  });
  test('月底、年底、閏年', () => {
    expect(parseBizRange('2026-12-31', '2026-12-31').toUtcExclusive).toBe(
      '2026-12-31T16:00:00.000Z'
    );
    expect(parseBizRange('2026-01-31', '2026-02-01').fromUtc).toBe('2026-01-30T16:00:00.000Z');
    expect(parseBizRange('2028-02-29', '2028-03-01').from).toBe('2028-02-29');
    expect(() => parseBizRange('2026-02-29', '2026-03-01')).toThrow(BizRangeError);
    expect(isRealDate('2100-02-29')).toBe(false);
    expect(isRealDate('2000-02-29')).toBe(true);
  });
  test('不存在的日期、格式錯、from>to 都丟中文訊息的例外', () => {
    for (const [a, b] of [
      ['2026-02-30', '2026-03-01'],
      ['2026-13-01', '2026-13-02'],
      ['2026-1-1', '2026-1-2'],
      ['2026-12-08T00:00', '2026-12-09'],
      ['', ''],
      [undefined, undefined],
      [20261208, 20261209],
    ]) {
      expect(() => parseBizRange(a, b)).toThrow(BizRangeError);
    }
    expect(() => parseBizRange('2026-12-09', '2026-12-08')).toThrow(/不能晚於/);
    try {
      parseBizRange('x', 'y');
    } catch (e) {
      expect(e.message).toMatch(/[一-鿿]/);
    }
  });
  test('最長 366 天（含頭尾）', () => {
    expect(() => parseBizRange('2026-01-01', '2027-01-01')).not.toThrow(); // 366 天
    expect(() => parseBizRange('2026-01-01', '2027-01-02')).toThrow(/366/);
  });
});

describe('bizDateOfStamp：台灣 00:30 與 23:30 在三種格式下都落在正確營業日', () => {
  test('00:30（台灣 12-08）', () => {
    expect(bizDateOfStamp('2026-12-08T00:30:00+08:00')).toBe('2026-12-08');
    expect(bizDateOfStamp('2026-12-07T16:30:00.000Z')).toBe('2026-12-08'); // Z
    expect(bizDateOfStamp('2026-12-07 16:30:00')).toBe('2026-12-08'); // 空格、沒有時區＝UTC
    expect(bizDateOfStamp('2026-12-07T16:30:00')).toBe('2026-12-08'); // 沒有時區的 T 格式也是 UTC
  });
  test('23:30（台灣 12-08）', () => {
    expect(bizDateOfStamp('2026-12-08T23:30:00+08:00')).toBe('2026-12-08');
    expect(bizDateOfStamp('2026-12-08T15:30:00.000Z')).toBe('2026-12-08');
    expect(bizDateOfStamp('2026-12-08 15:30:00')).toBe('2026-12-08');
  });
  test('邊界：UTC 16:00 剛好是台灣隔天 00:00', () => {
    expect(bizDateOfStamp('2026-12-08T15:59:59Z')).toBe('2026-12-08');
    expect(bizDateOfStamp('2026-12-08T16:00:00Z')).toBe('2026-12-09');
    expect(bizDateOfStamp('2026-12-31 16:00:00')).toBe('2027-01-01');
  });
  test('其他時區偏移、只有日期、毫秒', () => {
    expect(bizDateOfStamp('2026-12-08T10:00:00-05:00')).toBe('2026-12-08'); // 15:00Z → 23:00 +8
    expect(bizDateOfStamp('2026-12-08T12:00:00-05:00')).toBe('2026-12-09'); // 17:00Z → 隔天 01:00
    expect(bizDateOfStamp('2026-12-08')).toBe('2026-12-08');
    expect(bizDateOfStamp('2026-12-08T10:00:00.123456Z')).toBe('2026-12-08');
  });
  test('認不得的格式回 null（與 julianday() 回 NULL 的一致）', () => {
    for (const s of [
      '2026-12-08T10:00:00+0800',
      '2026/12/08 00:30',
      '1765000000000',
      '',
      '   ',
      'abc',
      '2026-12-08T10:00:00+08',
      '2026-12-08Z',
      null,
      undefined,
      1765000000000,
    ]) {
      expect(bizDateOfStamp(s)).toBeNull();
    }
  });
  test('與 SQLite julianday() 對照：認不認得、換算出的營業日都一致', () => {
    const db = new Database(':memory:');
    const q = db.prepare('SELECT julianday(?) AS j, date(julianday(?) + 8.0/24) AS d');
    const samples = [
      '2026-12-07T16:30:00.000Z',
      '2026-12-07T16:30:00Z',
      '2026-12-07T16:30:00z',
      '2026-12-07 16:30:00',
      '2026-12-07 16:30',
      '2026-12-07T16:30',
      '2026-12-08T00:30:00+08:00',
      '2026-12-08T00:30:00 +08:00',
      '2026-12-08T10:00:00-05:30',
      '2026-12-08T15:59:59Z',
      '2026-12-08T16:00:00Z',
      '2026-12-08T16:00:00.999Z',
      '2026-12-08',
      '2026-02-30',
      '2026-12-08 24:00:00',
      '2026-12-08T23:59:60',
      '2026-12-08T10:00:00+0800',
      '2026-12-08T10:00:00+08',
      '2026-12-08Z',
      '2026-12-08T10Z',
      '2026-12-08T10:00:00.Z',
      '2026-12-08t10:00',
      '2026-13-01',
      '2026-00-10',
      '2026-12-00',
      '2026-12-32',
      '2026-12-08 25:00:00',
      '2026-12-08 10:60:00',
      '2026/12/08 00:30',
      '20261208',
      ' 2026-12-08',
      '',
      'abc',
    ];
    for (const s of samples) {
      const row = q.get(s, s);
      const mine = bizDateOfStamp(s);
      expect([s, mine === null]).toEqual([s, row.j === null]);
      if (row.j !== null) expect([s, mine]).toEqual([s, row.d]);
    }
  });
});

describe('bizDateOfDeadline', () => {
  test('有時區就換算、只有日期原樣、沒有時區取日期部分', () => {
    expect(bizDateOfDeadline('2026-12-08T16:30:00Z')).toBe('2026-12-09');
    expect(bizDateOfDeadline('2026-12-08T23:30:00+08:00')).toBe('2026-12-08');
    expect(bizDateOfDeadline('2026-12-08')).toBe('2026-12-08');
    expect(bizDateOfDeadline('2026-12-08T23:30')).toBe('2026-12-08');
    expect(bizDateOfDeadline('2026-12-08 23:30:00')).toBe('2026-12-08');
  });
  test('其餘 null', () => {
    for (const s of [
      '',
      'x',
      '2026/12/08',
      '2026-02-30',
      null,
      undefined,
      5,
      '2026-12-08T23:30+0800',
    ]) {
      expect(bizDateOfDeadline(s)).toBeNull();
    }
  });
});

describe('時區無關（子行程帶不同 TZ）', () => {
  const probe = path.join(__dirname, 'helpers', 'biz-range-tz-probe.js');
  const run = (tz) =>
    JSON.parse(
      execFileSync(process.execPath, [probe], { env: { ...process.env, TZ: tz }, encoding: 'utf8' })
    );
  const zones = ['UTC', 'Asia/Taipei', 'America/Los_Angeles', 'Pacific/Kiritimati', 'Asia/Kolkata'];
  const expected = {
    stamps: [
      '2026-12-08',
      '2026-12-08',
      '2026-12-08',
      '2026-12-08',
      '2026-12-08',
      '2026-12-09',
      '2026-12-08',
      '2026-03-08',
      '2026-11-01',
      null,
      null,
    ],
    deadlines: ['2026-12-08', '2026-12-08', '2026-12-09', null],
    range: {
      from: '2026-12-08',
      to: '2026-12-09',
      fromUtc: '2026-12-07T16:00:00.000Z',
      toUtcExclusive: '2026-12-09T16:00:00.000Z',
    },
  };
  test.each(zones)('TZ=%s：結果與預期一致', (tz) => {
    expect(run(tz).results).toEqual(expected);
  });
  test('子行程真的換了時區（各區偏移不同）', () => {
    const offsets = zones.map((z) => run(z).tzOffsetMinutes);
    expect(new Set(offsets).size).toBe(zones.length);
  });
});
