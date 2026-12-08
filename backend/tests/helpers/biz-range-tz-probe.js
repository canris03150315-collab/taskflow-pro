// 由 biz-range.test.js 以子行程啟動（環境變數 TZ 在行程啟動時生效）。
// 印出一份 JSON：本行程的時區偏移＋一批「與機器時區無關才算對」的結果。
const b = require('../../dist/utils/biz-range');

const samples = [
  '2026-12-07T16:30:00Z',
  '2026-12-07 16:30:00',
  '2026-12-07T16:30',
  '2026-12-08T00:30:00+08:00',
  '2026-12-08T15:59:59Z',
  '2026-12-08T16:00:00.000Z',
  '2026-12-08',
  '2026-03-08 10:30:00', // 美國夏令時間切換日
  '2026-11-01 08:30:00', // 美國夏令時間結束日
  '2026-12-08T10:00:00+0800',
  '',
];

const out = {
  tzOffsetMinutes: new Date(Date.UTC(2026, 11, 7, 12)).getTimezoneOffset(),
  results: {
    stamps: samples.map((s) => b.bizDateOfStamp(s)),
    deadlines: ['2026-12-08T23:30', '2026-12-08', '2026-12-08T16:30:00Z', 'x'].map((s) =>
      b.bizDateOfDeadline(s)
    ),
    range: b.parseBizRange('2026-12-08', '2026-12-09'),
  },
};
process.stdout.write(JSON.stringify(out));
