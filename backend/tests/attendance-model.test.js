/**
 * 出勤前端顯示函式的 parity 測試（作法同 leave-model.test.js）。
 * 轉譯 components/attendance/attendanceModel.ts 這一個檔，
 * 與後端單一事實來源 backend/dist/utils/attendance-calc.js 餵同一批輸入，斷言輸出一致；
 * 另外測標籤、排序、面板預覽。純函式，不碰資料庫。
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');
const calc = require('../dist/utils/attendance-calc');

function loadModel() {
  const file = path.join(__dirname, '..', '..', 'components', 'attendance', 'attendanceModel.ts');
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText;
  const m = { exports: {} };
  new Function('module', 'exports', 'require', code)(m, m.exports, require);
  return m.exports;
}

const M = loadModel();

const STORED = [
  '2026-12-07T01:30:00.000Z',
  '2026-12-07T01:30:00Z',
  '2026-12-07T09:30:00',
  '2026-12-07T09:30',
  '2026-12-07 09:30:15',
  '2026-12-07T09:30:00+08:00',
  '2026-12-07T09:30:00+0800',
  '2026-12-07T01:30:00-05:00',
  '2026-12-07T23:59:59.999Z',
  '2026-12-07T00:00:00.000Z',
  '2026-02-31T09:00:00',
  '2026-12-07T24:00:00',
  '2026-12-07T09:60:00',
  '09:30',
  '9:05',
  '25:00',
  '',
  '   ',
  'abc',
  null,
  undefined,
  12345,
];
const FALLBACKS = ['2026-12-07', null, undefined, '2026-13-01', 'x'];

describe('與後端 attendance-calc 的 parity', () => {
  test('parseStored：同輸入同輸出', () => {
    for (const v of STORED) {
      for (const fb of FALLBACKS) {
        expect([v, fb, M.parseStored(v, fb)]).toEqual([v, fb, calc.parseStored(v, fb)]);
      }
    }
  });

  test('isValidDateStr', () => {
    for (const s of [
      '2026-12-07',
      '2026-02-29',
      '2024-02-29',
      '2026-13-01',
      '2026-1-1',
      '',
      null,
      undefined,
      20261207,
    ]) {
      expect(M.isValidDateStr(s)).toBe(calc.isValidDateStr(s));
    }
  });

  test('bizDate／bizMinutesOfDay：跨午夜與非有限數字', () => {
    const inputs = [
      Date.parse('2026-12-06T15:59:59.999Z'), // +8 仍是 12/06 23:59
      Date.parse('2026-12-06T16:00:00.000Z'), // +8 變 12/07 00:00
      Date.parse('2026-12-07T01:30:00Z'),
      0,
      NaN,
      Infinity,
      '2026-12-07',
      null,
    ];
    for (const ms of inputs) {
      expect(M.bizDate(ms)).toBe(calc.bizDate(ms));
      expect(M.bizMinutesOfDay(ms)).toBe(calc.bizMinutesOfDay(ms));
    }
    expect(M.bizToday(Date.parse('2026-12-06T16:00:00Z'))).toBe(
      calc.bizToday(Date.parse('2026-12-06T16:00:00Z'))
    );
  });

  test('addDaysStr：跨月、跨年、閏日', () => {
    for (const [d, n] of [
      ['2026-12-31', 1],
      ['2026-01-01', -1],
      ['2024-02-28', 1],
      ['2026-03-01', -1],
      ['2026-12-07', 0],
      ['2026-12-07', 93],
    ]) {
      expect(M.addDaysStr(d, n)).toBe(calc.addDaysStr(d, n));
    }
  });

  test('parseHm／minutesBetween', () => {
    for (const s of [
      '00:00',
      '09:30',
      ' 18:05 ',
      '23:59',
      '24:00',
      '9:30',
      '12:60',
      '',
      null,
      930,
    ]) {
      expect(M.parseHm(s)).toBe(calc.parseHm(s));
    }
    for (const [a, b] of [
      [0, 60000],
      [0, 89999],
      [0, 90000],
      [1000, 0],
      [NaN, 1],
      [1, Infinity],
    ]) {
      expect(M.minutesBetween(a, b)).toBe(calc.minutesBetween(a, b));
    }
  });

  test('fmtHm：等於 後端 bizMinutesOfDay(parseStored) 轉 HH:mm，壞值顯示「—」', () => {
    const expected = (v, fb) => {
      const mins = calc.bizMinutesOfDay(calc.parseStored(v, fb));
      if (mins === null) return '—';
      return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
    };
    for (const v of STORED) {
      expect(M.fmtHm(v, '2026-12-07')).toBe(expected(v, '2026-12-07'));
    }
    expect(M.fmtHm('2026-12-07T01:30:00.000Z')).toBe('09:30');
    expect(M.fmtHm('2026-12-06T16:00:00.000Z')).toBe('00:00');
  });
});

describe('在不同容器時區下結果不變', () => {
  const { execFileSync } = require('child_process');
  test.each(['UTC', 'Asia/Taipei', 'America/New_York'])('TZ=%s', (tz) => {
    const file = path.join(__dirname, '..', '..', 'components', 'attendance', 'attendanceModel.ts');
    const script = `
      const fs=require('fs');const ts=require('typescript');
      const code=ts.transpileModule(fs.readFileSync(${JSON.stringify(file)},'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2019}}).outputText;
      const m={exports:{}};new Function('module','exports','require',code)(m,m.exports,require);
      const M=m.exports;
      process.stdout.write(JSON.stringify([
        M.fmtHm('2026-12-06T16:00:00.000Z'), M.bizToday(Date.parse('2026-12-06T16:00:00Z')),
        M.fmtDayLabel('2026-12-07'), M.fmtMdHm('2026-12-06T16:00:00.000Z'),
        M.previewResolve('2026-12-07T00:00:00.000Z','2026-12-07','18:00',false)
      ]));`;
    const out = execFileSync(process.execPath, ['-e', script], {
      env: { ...process.env, TZ: tz },
      cwd: path.join(__dirname, '..'),
    }).toString();
    expect(JSON.parse(out)).toEqual([
      '00:00',
      '2026-12-07',
      '12/07（一）',
      '12/07 00:00',
      { kind: 'ok', minutes: 600 },
    ]);
  });
});

describe('顯示格式', () => {
  test('fmtDayLabel：星期固定用營業日算', () => {
    expect(M.fmtDayLabel('2026-12-07')).toBe('12/07（一）');
    expect(M.fmtDayLabel('2026-12-06')).toBe('12/06（日）');
    expect(M.fmtDayLabel('壞的')).toBe('壞的');
  });

  test('fmtDuration／fmtDurationZh', () => {
    expect(M.fmtDuration(552)).toBe('9h 12m');
    expect(M.fmtDuration(0)).toBe('0h 0m');
    expect(M.fmtDuration(null)).toBe('0h 0m');
    expect(M.fmtDurationZh(552)).toBe('9 小時 12 分');
    expect(M.fmtDurationZh(540)).toBe('9 小時');
    expect(M.fmtDurationZh(45)).toBe('45 分');
  });

  test('打卡成功訊息', () => {
    expect(M.clockedInMessage('2026-12-07T00:32:00.000Z')).toBe('已上班打卡 08:32');
    expect(M.clockedOutMessage(552)).toBe('已下班，本班 9 小時 12 分');
    expect(M.clockedOutMessage(undefined)).toBe('已下班，本班 0 分');
  });

  test('rangeDays', () => {
    expect(M.rangeDays('2026-12-01', '2026-12-07')).toBe(7);
    expect(M.rangeDays('2026-12-07', '2026-12-07')).toBe(1);
    expect(M.rangeDays('2026-12-08', '2026-12-07')).toBe(0);
    expect(M.rangeDays('x', '2026-12-07')).toBeNull();
  });
});

const row = (over) => ({
  userId: 'u',
  name: '王',
  department: 'A',
  state: 'NOT_YET',
  firstClockInAt: null,
  lastClockOutAt: null,
  minutes: 0,
  hasRule: true,
  late: null,
  lateMinutes: 0,
  notDue: false,
  overdue: false,
  halfLeave: false,
  leave: null,
  offDuty: false,
  fromPrevDay: false,
  openRecordId: null,
  missingRecordId: null,
  ...over,
});

describe('今日名單：標籤', () => {
  test('每個狀態都有文字籤，用詞照計畫 4.3', () => {
    expect(M.rowStatus(row({ state: 'WORKING' })).label).toBe('上班中');
    expect(M.rowStatus(row({ state: 'DONE' })).label).toBe('已下班');
    expect(M.rowStatus(row({ state: 'MISSING' })).label).toBe('待補登');
    expect(M.rowStatus(row({ state: 'ON_LEAVE' })).label).toBe('休假');
    expect(M.rowStatus(row({ state: 'OFF_DUTY' })).label).toBe('排休');
    expect(M.rowStatus(row({ state: 'NOT_YET', overdue: true })).label).toBe('沒到');
    expect(M.rowStatus(row({ state: 'NOT_YET', notDue: true })).label).toBe('還沒到上班時間');
    expect(M.rowStatus(row({ state: 'NOT_YET' })).label).toBe('尚未打卡');
  });

  test('遲到籤：只有後端判 late===true 才有；分鐘至少 1', () => {
    expect(M.lateText({ late: true, lateMinutes: 12 })).toBe('遲到 12 分');
    expect(M.lateText({ late: true, lateMinutes: 0 })).toBe('遲到 1 分');
    expect(M.lateText({ late: false, lateMinutes: 12 })).toBeNull();
    expect(M.lateText({ late: null, lateMinutes: 12 })).toBeNull();
  });
});

describe('今日名單：排序與計數卡', () => {
  test('沒到 → 待補登 → 遲到 → 尚未打卡 → 上班中 → 已下班 → 休假', () => {
    const rows = [
      row({ userId: 'leave', name: '休', state: 'ON_LEAVE' }),
      row({ userId: 'done', name: '下', state: 'DONE' }),
      row({ userId: 'work', name: '上', state: 'WORKING' }),
      row({ userId: 'notyet', name: '尚', state: 'NOT_YET' }),
      row({ userId: 'notdue', name: '未', state: 'NOT_YET', notDue: true }),
      row({ userId: 'late', name: '遲', state: 'WORKING', late: true, lateMinutes: 5 }),
      row({ userId: 'miss', name: '補', state: 'MISSING' }),
      row({ userId: 'over', name: '沒', state: 'NOT_YET', overdue: true }),
    ];
    const ids = M.sortRoster(rows).map((r) => r.userId);
    expect(ids.indexOf('over')).toBe(0);
    expect(ids.indexOf('miss')).toBe(1);
    expect(ids.indexOf('late')).toBe(2);
    expect(ids.slice(3, 5).sort()).toEqual(['notdue', 'notyet']);
    expect(ids.slice(5)).toEqual(['work', 'done', 'leave']);
  });

  test('遲到組：遲得久的在前；不改動原陣列', () => {
    const rows = [
      row({ userId: 'a', name: '甲', state: 'WORKING', late: true, lateMinutes: 5 }),
      row({ userId: 'b', name: '乙', state: 'DONE', late: true, lateMinutes: 40 }),
    ];
    const copy = rows.slice();
    expect(M.sortRoster(rows).map((r) => r.userId)).toEqual(['b', 'a']);
    expect(rows).toEqual(copy);
  });

  test('rosterGroup：遲到的上班中歸遲到組；準時歸上班中', () => {
    expect(M.rosterGroup(row({ state: 'WORKING', late: true }))).toBe('late');
    expect(M.rosterGroup(row({ state: 'WORKING', late: false }))).toBe('working');
    expect(M.rosterGroup(row({ state: 'DONE', late: null }))).toBe('done');
    expect(M.rosterGroup(row({ state: 'OFF_DUTY' }))).toBe('leave');
  });

  test('countValue 全取後端 summary；休假＝休假＋排休', () => {
    const s = {
      expected: 9,
      working: 1,
      done: 2,
      onLeave: 1,
      offDuty: 2,
      notYet: 3,
      notDue: 0,
      overdue: 4,
      late: 5,
      missing: 6,
      missingToday: 1,
    };
    expect(M.COUNT_CARDS.map((c) => [c.key, M.countValue(s, c.key)])).toEqual([
      ['overdue', 4],
      ['late', 5],
      ['working', 1],
      ['done', 2],
      ['missing', 6],
      ['leave', 3],
    ]);
  });

  test('matchesCount', () => {
    expect(M.matchesCount(row({ state: 'NOT_YET', overdue: true }), 'overdue')).toBe(true);
    expect(M.matchesCount(row({ state: 'NOT_YET' }), 'overdue')).toBe(false);
    expect(M.matchesCount(row({ state: 'WORKING', late: true }), 'late')).toBe(true);
    expect(M.matchesCount(row({ state: 'WORKING', late: true }), 'working')).toBe(true);
    expect(M.matchesCount(row({ state: 'OFF_DUTY' }), 'leave')).toBe(true);
    expect(M.matchesCount(row({ state: 'MISSING' }), 'missing')).toBe(true);
  });
});

describe('補登下班面板預覽', () => {
  const IN = '2026-12-06T00:00:00.000Z'; // 12/06 08:00
  test('空白不預填：回 empty', () => {
    expect(M.previewResolve(IN, '2026-12-06', '', false)).toEqual({ kind: 'empty' });
  });
  test('同日 18:00 → 600 分', () => {
    expect(M.previewResolve(IN, '2026-12-06', '18:00', false)).toEqual({
      kind: 'ok',
      minutes: 600,
    });
  });
  test('早於上班且沒勾隔天 → not-after；勾隔天 → 跨日計算', () => {
    expect(M.previewResolve(IN, '2026-12-06', '07:00', false)).toEqual({
      kind: 'invalid',
      reason: 'not-after',
    });
    expect(M.previewResolve(IN, '2026-12-06', '07:00', true)).toEqual({
      kind: 'ok',
      minutes: 1380,
    });
  });
  test('等於上班 → not-after；格式壞或上班時間壞 → bad-time', () => {
    expect(M.previewResolve(IN, '2026-12-06', '08:00', false).reason).toBe('not-after');
    expect(M.previewResolve(IN, '2026-12-06', '25:00', false).reason).toBe('bad-time');
    expect(M.previewResolve('壞掉', '2026-12-06', '18:00', false).reason).toBe('bad-time');
  });
  test('上班時間是舊格式（無時區）也當 +8', () => {
    expect(M.previewResolve('2026-12-06T08:00:00', '2026-12-06', '18:00', false)).toEqual({
      kind: 'ok',
      minutes: 600,
    });
  });
});

describe('紀錄明細', () => {
  const day = (over) => ({
    userId: 'u',
    name: '王',
    department: 'A',
    date: '2026-12-07',
    firstClockIn: null,
    lastClockOut: null,
    minutes: 0,
    working: false,
    done: false,
    pending: false,
    pendingCount: 0,
    manualCount: 0,
    hasManual: false,
    mismatch: false,
    timeError: false,
    late: null,
    lateMinutes: 0,
    halfLeave: false,
    shifts: [],
    ...over,
  });

  test('只看有問題的＝待補登、遲到、工時不符、時間異常', () => {
    expect(M.dayHasProblem(day({}))).toBe(false);
    expect(M.dayHasProblem(day({ done: true, late: false }))).toBe(false);
    expect(M.dayHasProblem(day({ pending: true }))).toBe(true);
    expect(M.dayHasProblem(day({ late: true }))).toBe(true);
    expect(M.dayHasProblem(day({ mismatch: true }))).toBe(true);
    expect(M.dayHasProblem(day({ timeError: true }))).toBe(true);
  });

  test('狀態中文；待補登優先', () => {
    expect(M.dayStatus(day({ pending: true, working: true })).label).toBe('待補登');
    expect(M.dayStatus(day({ working: true })).label).toBe('上班中');
    expect(M.dayStatus(day({ done: true })).label).toBe('已下班');
  });
});

describe('匯出列', () => {
  const base = {
    userId: 'u',
    name: '王小明',
    department: 'A',
    date: '2026-12-07',
    firstClockIn: '2026-12-07T00:30:00.000Z',
    lastClockOut: '2026-12-07T10:00:00.000Z',
    minutes: 570,
    working: false,
    done: true,
    pending: false,
    pendingCount: 0,
    manualCount: 0,
    hasManual: false,
    mismatch: false,
    timeError: false,
    late: false,
    lateMinutes: 0,
    halfLeave: false,
    shifts: [],
  };

  test('正常日：時間 HH:mm、狀態中文、待補登與遲到欄為「否」', () => {
    expect(M.dayExportRow(base, '營運部')).toEqual({
      日期: '2026-12-07',
      姓名: '王小明',
      部門: '營運部',
      上班時間: '08:30',
      下班時間: '18:00',
      工時分鐘: 570,
      狀態: '已下班',
      待補登: '否',
      遲到: '否',
      遲到分鐘: 0,
      補登: '否',
      異常: '',
    });
  });

  test('待補登日：下班寫「待補登」、工時 0、待補登欄「是」；遲到與補登與異常照旗標', () => {
    const r = M.dayExportRow(
      {
        ...base,
        pending: true,
        done: false,
        minutes: 0,
        late: true,
        lateMinutes: 12,
        hasManual: true,
        manualCount: 1,
        mismatch: true,
        timeError: true,
      },
      '營運部'
    );
    expect(r['下班時間']).toBe('待補登');
    expect(r['工時分鐘']).toBe(0);
    expect(r['狀態']).toBe('待補登');
    expect(r['待補登']).toBe('是');
    expect(r['遲到']).toBe('是');
    expect(r['遲到分鐘']).toBe(12);
    expect(r['補登']).toBe('是（1 筆）');
    expect(r['異常']).toBe('工時與時間不符、時間異常');
  });

  test('上班中：下班寫「未簽退」', () => {
    const r = M.dayExportRow({ ...base, working: true, done: false, lastClockOut: null }, 'x');
    expect(r['下班時間']).toBe('未簽退');
    expect(r['狀態']).toBe('上班中');
  });
});

describe('終審修正：匯出混合日、已刪除使用者、canManage', () => {
  const mixed = {
    userId: 'u1',
    name: '甲',
    department: 'd1',
    date: '2026-12-05',
    firstClockIn: '2026-12-05T00:00:00.000Z',
    lastClockOut: '2026-12-05T08:00:00.000Z',
    minutes: 480,
    working: false,
    done: true,
    pending: true,
    pendingCount: 1,
    manualCount: 0,
    hasManual: false,
    mismatch: false,
    timeError: false,
    late: null,
    lateMinutes: null,
  };

  test('I1：同一天有已下班的班又有待補登的班 → 工時用後端分鐘數；下班欄與待補登欄同時表達兩件事', () => {
    const r = M.dayExportRow(mixed, 'x');
    expect(r['工時分鐘']).toBe(480);
    expect(r['下班時間']).toBe('16:00（另有 1 筆待補登）');
    expect(r['待補登']).toBe('是（1 筆，另有已下班的班）');
    expect(r['狀態']).not.toBe('已下班'); // 狀態仍以待補登為主，不被蓋掉
  });

  test('I1：純待補登（沒有完成的班）維持原樣', () => {
    const r = M.dayExportRow({ ...mixed, done: false, minutes: 0 }, 'x');
    expect(r['下班時間']).toBe('待補登');
    expect(r['工時分鐘']).toBe(0);
    expect(r['待補登']).toBe('是');
  });

  test('I2：姓名為 null 或空字串 → 顯示「已刪除的使用者」，匯出與排序都不拋錯', () => {
    expect(M.displayName(null)).toBe('已刪除的使用者');
    expect(M.displayName('')).toBe('已刪除的使用者');
    expect(M.displayName('甲')).toBe('甲');
    expect(M.dayExportRow({ ...mixed, name: null, department: null }, '')['姓名']).toBe(
      '已刪除的使用者'
    );
    const opts = M.userOptionsOf([
      { ...mixed, userId: 'a', name: null },
      { ...mixed, userId: 'b', name: '乙' },
      { ...mixed, userId: 'c', name: undefined },
    ]);
    expect(opts.map((o) => o[0]).sort()).toEqual(['a', 'b', 'c']);
    expect(opts.find((o) => o[0] === 'a')[1]).toBe('已刪除的使用者');
  });

  test('I2：dayStatus／dayHasProblem／sortTodayRows 對 null 姓名、null 時間不拋錯', () => {
    const nullRow = {
      ...mixed,
      name: null,
      department: null,
      firstClockIn: null,
      lastClockOut: null,
      minutes: null,
    };
    expect(() => M.dayStatus(nullRow)).not.toThrow();
    expect(() => M.dayHasProblem(nullRow)).not.toThrow();
    expect(() => M.dayExportRow(nullRow, '')).not.toThrow();
    const tr = (id, name) => ({
      userId: id,
      name,
      department: null,
      state: 'NOT_YET',
      overdue: false,
      late: null,
      firstClockInAt: null,
    });
    expect(() => M.sortRoster([tr('a', null), tr('b', '乙')])).not.toThrow();
  });

  test('N4：canManage 為 false 才隱藏按鈕；沒帶（舊後端）或 true 都顯示；自己的紀錄（blockedUserId）一律隱藏', () => {
    expect(M.canManageRow({ userId: 'x', canManage: false })).toBe(false);
    expect(M.canManageRow({ userId: 'x', canManage: true })).toBe(true);
    expect(M.canManageRow({ userId: 'x' })).toBe(true);
    expect(M.canManageRow({ userId: 'me', canManage: true }, 'me')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// UX 優化（核心層）：A1 未設定部門、A3 名單列資訊、C3a 日期快選（營業日）、B1a/B3 小工具
// ---------------------------------------------------------------------------
describe('UX：A1 未設定上班時間', () => {
  const r = (department, hasRule) => ({ department, hasRule });

  test('pendingRuleDepts：hasRule===false 且不在 noFixed 的部門，依第一次出現順序，帶人數', () => {
    expect(M.pendingRuleDepts([])).toEqual([]);
    expect(M.pendingRuleDepts([r('A', true), r('B', true)])).toEqual([]);
    const rows = [r('B', false), r('A', true), r('B', false), r('C', false), r('B', false)];
    expect(M.pendingRuleDepts(rows)).toEqual([
      { id: 'B', count: 3 },
      { id: 'C', count: 1 },
    ]);
    // 省略 noFixed 與傳空陣列相同
    expect(M.pendingRuleDepts(rows, [])).toEqual(M.pendingRuleDepts(rows));
    // 標記部門不算待處理
    expect(M.pendingRuleDepts(rows, ['B'])).toEqual([{ id: 'C', count: 1 }]);
    expect(M.pendingRuleDepts(rows, ['B', 'C'])).toEqual([]);
  });

  test('noFixedWithPeople：只列名單裡有人的標記部門，依 noFixed 順序，帶人數', () => {
    expect(M.noFixedWithPeople([])).toEqual([]);
    expect(M.noFixedWithPeople([r('A', false)], [])).toEqual([]);
    const rows = [r('B', false), r('A', false), r('B', false), r('C', true)];
    expect(M.noFixedWithPeople(rows, ['A', 'B', 'Z'])).toEqual([
      { id: 'A', count: 1 },
      { id: 'B', count: 2 },
    ]); // Z 沒有人，不列
    expect(M.noFixedWithPeople(rows)).toEqual([]);
    expect(M.noFixedWithPeople([], ['A'])).toEqual([]);
  });

  test('ruleScopeState：有時間／未設定／全部標記', () => {
    // 單一
    expect(M.ruleScopeState([r('A', true)])).toBe('HAS_TIME');
    expect(M.ruleScopeState([r('A', false)])).toBe('UNSET');
    expect(M.ruleScopeState([r('A', false)], ['A'])).toBe('ALL_NO_FIXED');
    // 空名單一律 UNSET（即使有標記）
    expect(M.ruleScopeState([])).toBe('UNSET');
    expect(M.ruleScopeState([], ['A'])).toBe('UNSET');
    // 混合
    expect(M.ruleScopeState([r('A', true), r('B', false)], ['B'])).toBe('HAS_TIME');
    expect(M.ruleScopeState([r('A', true), r('B', false)])).toBe('HAS_TIME');
    expect(M.ruleScopeState([r('A', false), r('B', false)], ['A'])).toBe('UNSET'); // A 標記＋B 沒設
    expect(M.ruleScopeState([r('A', false), r('B', false)], ['A', 'B'])).toBe('ALL_NO_FIXED');
  });

  test('「目前沒有人沒到或遲到」：標記部門不列入條件；其餘每列都有時間且為 0 才顯示', () => {
    const zero = { overdue: 0, late: 0 };
    expect(M.showAllClear([r('A', true), r('B', true)], zero)).toBe(true);
    expect(M.showAllClear([r('A', true), r('B', false)], zero)).toBe(false); // 有部門沒設定
    expect(M.showAllClear([r('A', true)], { overdue: 1, late: 0 })).toBe(false);
    expect(M.showAllClear([r('A', true)], { overdue: 0, late: 2 })).toBe(false);
    expect(M.showAllClear([], zero)).toBe(false);
    // A 有時間全準時＋B 標記 → true
    expect(M.showAllClear([r('A', true), r('B', false)], zero, ['B'])).toBe(true);
    // 全部標記 → false（沒有可判斷的部門）
    expect(M.showAllClear([r('B', false)], zero, ['B'])).toBe(false);
    // 標記＋沒設的部門 → false
    expect(M.showAllClear([r('A', true), r('B', false), r('C', false)], zero, ['B'])).toBe(false);
    // 有人遲到仍 false
    expect(M.showAllClear([r('A', true), r('B', false)], { overdue: 0, late: 1 }, ['B'])).toBe(
      false
    );
  });
});

describe('UX：A3 名單列資訊與分組小標', () => {
  const rules = {
    A: { startTime: '09:00', graceMinutes: 10 },
    B: { startTime: '08:30', graceMinutes: 0 },
  };

  test('沒到列：寬限大於 0 才有括號；沒設定規則的列沒有應到', () => {
    expect(M.dueInfoText({ hasRule: true, department: 'A' }, rules)).toBe(
      '應到 09:00（寬限到 09:10）'
    );
    expect(M.dueInfoText({ hasRule: true, department: 'B' }, rules)).toBe('應到 08:30');
    expect(M.dueInfoText({ hasRule: false, department: 'A' }, rules)).toBeNull();
    expect(M.dueInfoText({ hasRule: true, department: 'Z' }, rules)).toBeNull();
    expect(M.dueInfoText({ hasRule: true, department: 'A' }, null)).toBeNull();
  });

  test('寬限跨整點與跨午夜也算得對', () => {
    const r2 = {
      A: { startTime: '08:55', graceMinutes: 10 },
      B: { startTime: '23:55', graceMinutes: 10 },
    };
    expect(M.dueInfoText({ hasRule: true, department: 'A' }, r2)).toBe(
      '應到 08:55（寬限到 09:05）'
    );
    expect(M.dueInfoText({ hasRule: true, department: 'B' }, r2)).toBe(
      '應到 23:55（寬限到 00:05）'
    );
  });

  test('遲到列：「09:00 上班　09:42 打卡」（全形空白）、不寫寬限；非遲到或沒規則回 null', () => {
    const row = {
      hasRule: true,
      department: 'A',
      late: true,
      firstClockInAt: '2026-12-07T01:42:00.000Z',
    };
    expect(M.lateInfoText(row, rules, '2026-12-07')).toBe('09:00 上班\u3000' + '09:42 打卡');
    expect(M.lateInfoText({ ...row, late: false }, rules, '2026-12-07')).toBeNull();
    expect(M.lateInfoText({ ...row, hasRule: false }, rules, '2026-12-07')).toBeNull();
    expect(M.lateInfoText(row, {}, '2026-12-07')).toBeNull();
  });

  test('分組小標：「沒到 2」「待補登 1」…', () => {
    expect(M.groupHeading('overdue', 2)).toBe('沒到 2');
    expect(M.groupHeading('missing', 1)).toBe('待補登 1');
    expect(M.groupHeading('late', 3)).toBe('遲到 3');
    expect(M.groupHeading('notyet', 4)).toBe('尚未打卡 4');
    expect(M.groupHeading('working', 5)).toBe('上班中 5');
    expect(M.groupHeading('done', 6)).toBe('已下班 6');
  });

  test('A4：待補登卡標籤是「待補登（30 天）」，其餘卡的標籤不變', () => {
    expect(M.COUNT_CARDS.map((c) => c.label)).toEqual([
      '沒到',
      '遲到',
      '上班中',
      '已下班',
      '待補登（30 天）',
      '休假',
    ]);
  });
});

describe('UX：C3a 日期快選（一律營業日 UTC+8，與瀏覽器時區無關）', () => {
  const at = (iso) => Date.parse(iso);

  test('一般日子', () => {
    // 2026-12-07（一）10:00 +08:00
    const now = at('2026-12-07T10:00:00+08:00');
    expect(M.datePresetRange('today', now)).toEqual({ from: '2026-12-07', to: '2026-12-07' });
    expect(M.datePresetRange('last7', now)).toEqual({ from: '2026-12-01', to: '2026-12-07' });
    expect(M.datePresetRange('month', now)).toEqual({ from: '2026-12-01', to: '2026-12-07' });
    expect(M.datePresetRange('lastMonth', now)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });

  test('營業日換日以 UTC+8 為準：UTC 還是 12/06 16:30，台灣已是 12/07 00:30', () => {
    const now = at('2026-12-06T16:30:00Z');
    expect(M.datePresetRange('today', now).from).toBe('2026-12-07');
    // 台灣 12/06 23:30＝UTC 12/06 15:30：仍是 12/06
    expect(M.datePresetRange('today', at('2026-12-06T15:30:00Z')).from).toBe('2026-12-06');
  });

  test('跨月、跨年、閏年', () => {
    expect(M.datePresetRange('month', at('2026-03-01T00:10:00+08:00'))).toEqual({
      from: '2026-03-01',
      to: '2026-03-01',
    });
    expect(M.datePresetRange('lastMonth', at('2026-03-01T00:10:00+08:00'))).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
    expect(M.datePresetRange('lastMonth', at('2028-03-15T12:00:00+08:00'))).toEqual({
      from: '2028-02-01',
      to: '2028-02-29',
    });
    expect(M.datePresetRange('lastMonth', at('2027-01-05T12:00:00+08:00'))).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    });
    expect(M.datePresetRange('last7', at('2027-01-03T12:00:00+08:00'))).toEqual({
      from: '2026-12-28',
      to: '2027-01-03',
    });
  });

  test('四顆快選的順序與文字；每個範圍都在 93 天內', () => {
    expect(M.DATE_PRESETS.map((p) => p.label)).toEqual(['今天', '近 7 天', '本月', '上個月']);
    const now = at('2026-12-31T12:00:00+08:00');
    for (const p of M.DATE_PRESETS) {
      const { from, to } = M.datePresetRange(p.key, now);
      expect(M.rangeDays(from, to)).toBeLessThanOrEqual(M.DAY_PRESET_RANGE_MAX);
    }
  });
});

describe('UX：員工小工具的顯示與網路錯誤判斷（B1a、B3）', () => {
  test('現在時間 24 小時制（UTC+8）', () => {
    expect(M.fmtClock24(Date.parse('2026-12-07T13:05:09+08:00'))).toBe('13:05:09');
    expect(M.fmtClock24(Date.parse('2026-12-07T00:00:00+08:00'))).toBe('00:00:00');
    expect(M.fmtClock24(Date.parse('2026-12-07T23:59:59+08:00'))).toBe('23:59:59');
  });

  test('已上班多久：無條件捨去到分、時鐘倒退或解析失敗回 0；配 fmtDurationZh 是「7 小時 1 分」', () => {
    const start = Date.parse('2026-12-07T08:32:00+08:00');
    expect(M.elapsedMinutes(start, start + (7 * 60 + 1) * 60000 + 59000)).toBe(421);
    expect(M.fmtDurationZh(M.elapsedMinutes(start, start + 421 * 60000))).toBe('7 小時 1 分');
    expect(M.elapsedMinutes(start, start - 5000)).toBe(0);
    expect(M.elapsedMinutes(null, Date.now())).toBe(0);
    expect(M.elapsedMinutes(NaN, Date.now())).toBe(0);
  });

  test('網路錯誤：fetch 拋的 TypeError／Failed to fetch 算；後端回的錯誤（有 status）不算', () => {
    expect(M.isNetworkError(new TypeError('Failed to fetch'))).toBe(true);
    expect(M.isNetworkError(new Error('NetworkError when attempting to fetch resource.'))).toBe(
      true
    );
    expect(M.isNetworkError(new Error('Load failed'))).toBe(true);
    const server = new Error('已經打過卡了');
    server.status = 400;
    expect(M.isNetworkError(server)).toBe(false);
    const server500 = new TypeError('x');
    server500.status = 500;
    expect(M.isNetworkError(server500)).toBe(false);
    expect(M.isNetworkError(new Error('尚未打卡'))).toBe(false);
    expect(M.isNetworkError(null)).toBe(false);
    expect(M.isNetworkError('Failed to fetch')).toBe(false);
  });

  test('網路錯誤文案不說「失敗」也不說「沒送出」', () => {
    expect(M.NETWORK_ERROR_MESSAGE).toBe(
      '網路不穩，這次可能沒有打成功。請先不要重複按，畫面會自動確認。'
    );
  });
});

describe('UX：A6 自動更新判斷', () => {
  const base = { visible: true, dialogOpen: false, lastInteractionMs: null, nowMs: 100000 };
  test('預設間隔 60 秒、靜止門檻 10 秒', () => {
    expect(M.AUTO_REFRESH_MS).toBe(60000);
    expect(M.AUTO_REFRESH_QUIET_MS).toBe(10000);
  });
  test('背景分頁或有視窗開著：略過', () => {
    expect(M.autoRefreshDecision({ ...base, visible: false })).toBe('skip');
    expect(M.autoRefreshDecision({ ...base, dialogOpen: true })).toBe('skip');
  });
  test('10 秒內操作過：延後；剛好 10 秒或沒操作過：更新', () => {
    expect(M.autoRefreshDecision({ ...base, lastInteractionMs: 95000 })).toBe('defer');
    expect(M.autoRefreshDecision({ ...base, lastInteractionMs: 90000 })).toBe('refresh');
    expect(M.autoRefreshDecision(base)).toBe('refresh');
  });
  test('內容相同判斷忽略 nowIso', () => {
    const a = { nowIso: 'x', rows: [{ id: 1 }], summary: { n: 1 } };
    expect(M.sameBoardData(a, { ...a, nowIso: 'y' })).toBe(true);
    expect(M.sameBoardData(a, { ...a, rows: [{ id: 2 }] })).toBe(false);
    expect(M.sameBoardData(null, a)).toBe(false);
  });
});

describe('UX：A5 遲到與工時文字', () => {
  const L = (m) => M.lateText({ late: true, lateMinutes: m });
  test('未滿 60 分維持「遲到 N 分」，滿 60 分改成小時', () => {
    expect(L(1)).toBe('遲到 1 分');
    expect(L(59)).toBe('遲到 59 分');
    expect(L(60)).toBe('遲到 1 小時');
    expect(L(61)).toBe('遲到 1 小時 1 分');
    expect(L(150)).toBe('遲到 2 小時 30 分');
    expect(M.lateText({ late: false, lateMinutes: 90 })).toBeNull();
  });
  test('工時欄：待補登「—」、上班中「上班中」、其餘照舊；全域 fmtDuration 不變', () => {
    expect(M.minutesCellText({ pending: true, working: false, minutes: 0 })).toBe('—');
    expect(M.minutesCellText({ pending: false, working: true, minutes: 0 })).toBe('上班中');
    expect(M.minutesCellText({ pending: false, working: true, minutes: 240 })).toBe('4h 0m');
    expect(M.minutesCellText({ pending: false, working: false, minutes: 552 })).toBe('9h 12m');
    expect(M.fmtDuration(0)).toBe('0h 0m');
  });
});

describe('UX：B5 忘了打下班確認文字', () => {
  const now = Date.parse('2026-12-07T10:00:00+08:00');
  test('今天開始的班：今天 HH:mm 開始的這一班', () => {
    const t = M.forgotPrevConfirmText('2026-12-07T00:30:00.000Z', '2026-12-07', now);
    expect(t).toContain('今天 08:30 開始的這一班');
    expect(t).toContain(
      '，按下後會立刻開始新的一班，再請你補上這一班的下班時間；補登確認前，這段先不計工時。'
    );
    expect(t).not.toContain('接著');
    expect(t).not.toContain('主管確認前');
  });
  test('昨天以前開始的班：MM/DD HH:mm 開始的那一班', () => {
    const t = M.forgotPrevConfirmText('2026-12-06T12:00:00.000Z', '2026-12-06', now);
    expect(t).toContain('12/06 20:00 開始的那一班');
  });
  test('讀不到時間：退回「上一班」', () => {
    expect(M.forgotPrevConfirmText(null, null, now)).toMatch(/^上一班，/);
  });
});

describe('UX：B1b 送出逾時階段', () => {
  test('8 秒顯示較慢、25 秒放棄', () => {
    expect(M.SUBMIT_SLOW_MS).toBe(8000);
    expect(M.SUBMIT_GIVEUP_MS).toBe(25000);
    expect(M.submitStage(0)).toBe('normal');
    expect(M.submitStage(7999)).toBe('normal');
    expect(M.submitStage(8000)).toBe('slow');
    expect(M.submitStage(24999)).toBe('slow');
    expect(M.submitStage(25000)).toBe('giveup');
    expect(M.submitStage(1500, 1000, 3000)).toBe('slow');
  });
});

describe('UX：C4 補登面板提醒與快選', () => {
  test('快選三個原因', () => {
    expect(Array.from(M.RESOLVE_REASON_CHIPS)).toEqual(['忘記簽退', '手機沒電', '外出公務']);
  });
  test('超過 13 小時才軟警告；剛好 13 小時、太短、無效都不警告', () => {
    const W = (p) => M.resolveLongShiftWarning(p);
    expect(W({ kind: 'ok', minutes: 13 * 60 + 1 })).toBe(
      '這一班超過 13 小時，請確認上午／下午有沒有選對'
    );
    expect(W({ kind: 'ok', minutes: 13 * 60 })).toBeNull();
    expect(W({ kind: 'ok', minutes: 5 })).toBeNull();
    expect(W({ kind: 'invalid' })).toBeNull();
    expect(W({ kind: 'empty' })).toBeNull();
  });
  test('previewResolve 的 ok 結果可直接餵警告判斷', () => {
    const p = M.previewResolve('2026-12-05T09:00:00', '2026-12-05', '23:30', false);
    expect(M.resolveLongShiftWarning(p)).not.toBeNull();
    const q = M.previewResolve('2026-12-05T09:00:00', '2026-12-05', '18:00', false);
    expect(M.resolveLongShiftWarning(q)).toBeNull();
  });
});

describe('UX：C5 整天補登的員工名單', () => {
  const users = [
    { id: 'b', role: 'BOSS', department: 'd1' },
    { id: 'm', role: 'MANAGER', department: 'd1' },
    { id: 's', role: 'SUPERVISOR', department: 'd1' },
    { id: 'e1', role: 'EMPLOYEE', department: 'd1' },
    { id: 'e2', role: 'EMPLOYEE', department: 'd2' },
  ];
  const ids = (a) => a.map((u) => u.id);
  test('BOSS／MANAGER：全部非 BOSS；選了部門就只看該部門', () => {
    const boss = { id: 'b', role: 'BOSS', department: 'd1' };
    expect(ids(M.manualCandidates(users, boss, 'ALL'))).toEqual(['m', 's', 'e1', 'e2']);
    expect(ids(M.manualCandidates(users, boss, 'd2'))).toEqual(['e2']);
    expect(ids(M.manualCandidates(users, boss, 'd1'))).toEqual(['m', 's', 'e1']);
  });
  test('manualCandidates：MANAGER 看不到自己、其他經理、老闆', () => {
    const more = [...users, { id: 'm2', role: 'MANAGER', department: 'd2' }];
    const mgr = users[1];
    expect(ids(M.manualCandidates(more, mgr, 'ALL'))).toEqual(['s', 'e1', 'e2']);
    expect(ids(M.manualCandidates(more, mgr, 'd1'))).toEqual(['s', 'e1']);
    expect(ids(M.manualCandidates(more, mgr, 'd2'))).toEqual(['e2']);
  });
  test('blockedUserIdFor：SUPERVISOR、MANAGER 回自己的 id；BOSS、EMPLOYEE 回 undefined', () => {
    expect(M.blockedUserIdFor({ id: 's', role: 'SUPERVISOR' })).toBe('s');
    expect(M.blockedUserIdFor({ id: 'm', role: 'MANAGER' })).toBe('m');
    expect(M.blockedUserIdFor({ id: 'b', role: 'BOSS' })).toBeUndefined();
    expect(M.blockedUserIdFor({ id: 'e', role: 'EMPLOYEE' })).toBeUndefined();
  });
  test('SUPERVISOR：同部門且不含自己（沿用原邏輯）；EMPLOYEE：沒有人', () => {
    expect(ids(M.manualCandidates(users, users[2], 'd1'))).toEqual(['b', 'm', 'e1']);
    expect(ids(M.manualCandidates(users, users[2], 'd2'))).toEqual([]);
    expect(M.manualCandidates(users, users[3], 'ALL')).toEqual([]);
  });
});

describe('UX：C3b 明細統計卡篩選與問題數', () => {
  const row = (o) => ({ pending: false, late: false, mismatch: false, timeError: false, ...o });
  const rows = [row({ pending: true }), row({ late: true }), row({ mismatch: true }), row({})];
  test('待補登／遲到卡各自篩選；null 不篩', () => {
    expect(rows.filter((r) => M.dayMatchesCard(r, 'pending')).length).toBe(1);
    expect(rows.filter((r) => M.dayMatchesCard(r, 'late')).length).toBe(1);
    expect(rows.filter((r) => M.dayMatchesCard(r, null)).length).toBe(4);
    expect(M.dayMatchesCard(row({ late: null }), 'late')).toBe(false);
  });
  test('有問題的天數＝待補登、遲到、工時不符、時間異常', () => {
    expect(M.problemDayCount(rows)).toBe(3);
    expect(M.problemDayCount([])).toBe(0);
  });
});

describe('UX：D1 首頁今日出勤小卡', () => {
  const S = { overdue: 2, late: 1, missing: 3 };
  test('範圍內沒有任何一列設定上班時間：標示未設定', () => {
    expect(M.dashCardInfo([{ hasRule: false }, { hasRule: false }], S).unset).toBe(true);
    expect(M.dashCardInfo([], S).unset).toBe(true);
  });
  test('標記部門：全部標記＝allNoFixed；unset 意義不變；空名單 allNoFixed 為 false', () => {
    const nf = M.dashCardInfo([{ department: 'A', hasRule: false }], S, ['A']);
    expect(nf).toEqual({ unset: true, allNoFixed: true, overdue: 2, late: 1, missing: 3 });
    expect(
      M.dashCardInfo(
        [
          { department: 'A', hasRule: false },
          { department: 'B', hasRule: false },
        ],
        S,
        ['A']
      ).allNoFixed
    ).toBe(false);
    expect(
      M.dashCardInfo(
        [
          { department: 'A', hasRule: true },
          { department: 'B', hasRule: false },
        ],
        S,
        ['B']
      ).allNoFixed
    ).toBe(false);
    expect(M.dashCardInfo([], S, ['A']).allNoFixed).toBe(false);
    expect(M.dashCardInfo([], S).allNoFixed).toBe(false);
  });
  test('只要有一列設定了就不算未設定，數字照後端', () => {
    const i = M.dashCardInfo([{ hasRule: false }, { hasRule: true }], S);
    expect(i).toEqual({ unset: false, allNoFixed: false, overdue: 2, late: 1, missing: 3 });
  });
});

describe('UX 終審修正：確認訊息、逾時開關、不確定失敗、匯出標籤', () => {
  test('三種確認後的訊息文字', () => {
    expect(M.NETWORK_CONFIRMED_FAILED_MESSAGE).toBe('確認過了，這次沒有打成功，請再按一次');
    expect(M.NETWORK_CANNOT_CONFIRM_MESSAGE).toBe('目前無法確認是否打成功，請稍後按「再試一次」');
    expect(M.NETWORK_CONFIRMED_FAILED_MESSAGE).not.toContain('自動確認');
    expect(M.CONFIRM_RECHECK_MS).toEqual([5000, 15000]);
  });
  test('devSwitchMs：正式建置一律預設值；開發建置才讀，且不得低於 1000；非數字或非正數用預設', () => {
    expect(M.devSwitchMs(1500, 60000, false)).toBe(60000);
    expect(M.devSwitchMs(1500, 60000, true)).toBe(1500);
    expect(M.devSwitchMs(1, 60000, true)).toBe(1000);
    expect(M.devSwitchMs(-1, 60000, true)).toBe(60000);
    expect(M.devSwitchMs(0, 60000, true)).toBe(60000);
    expect(M.devSwitchMs('abc', 60000, true)).toBe(60000);
    expect(M.devSwitchMs(undefined, 60000, true)).toBe(60000);
    expect(M.devSwitchMs(NaN, 8000, true)).toBe(8000);
  });
  test('isUncertainFailure：沒回應、HTML 錯誤頁（SyntaxError）、代理層 5xx 算不確定；後端中文錯誤不算', () => {
    expect(M.isUncertainFailure(new TypeError('Failed to fetch'))).toBe(true);
    expect(M.isUncertainFailure(new SyntaxError("Unexpected token '<'"))).toBe(true);
    for (const st of [502, 503, 504, 520, 524]) {
      expect(M.isUncertainFailure(Object.assign(new Error('x'), { status: st }))).toBe(true);
    }
    expect(M.isUncertainFailure(Object.assign(new Error('尚未打卡'), { status: 400 }))).toBe(false);
    expect(M.isUncertainFailure(Object.assign(new Error('伺服器錯誤'), { status: 500 }))).toBe(
      false
    );
    expect(M.isUncertainFailure(null)).toBe(false);
  });
  test('autoRefreshDecision 可注入安靜門檻', () => {
    const i = { visible: true, dialogOpen: false, lastInteractionMs: 99500, nowMs: 100000 };
    expect(M.autoRefreshDecision(i)).toBe('defer');
    expect(M.autoRefreshDecision(i, 400)).toBe('refresh');
  });
  test('匯出鈕文字', () => {
    expect(M.exportButtonLabel(12, false)).toBe('匯出 12 列');
    expect(M.exportButtonLabel(3, true)).toBe('匯出篩選後 3 列');
  });
});

describe('主管端：整天沒打卡清單', () => {
  const day = (over) => ({
    userId: 'u1',
    name: '小明',
    department: 'd1',
    date: '2026-12-10',
    daysAgo: 5,
    status: 'WAITING',
    reply: null,
    note: null,
    ...over,
  });
  test('absentBannerTitle：空清單、只有已申請補登都不顯示', () => {
    expect(M.absentBannerTitle([])).toBeNull();
    expect(M.absentBannerTitle(undefined)).toBeNull();
    expect(M.absentBannerTitle([day({ status: 'REQUESTED' })])).toBeNull();
  });
  test('absentBannerTitle：只有等員工處理（含被退回）', () => {
    expect(M.absentBannerTitle([day(), day({ date: '2026-12-09', status: 'REJECTED' })])).toBe(
      '2 筆整天沒打卡，等員工處理（近 14 天）'
    );
  });
  test('absentBannerTitle：只有員工回報非漏打', () => {
    expect(
      M.absentBannerTitle([
        day({ status: 'NOT_MISSED', reply: 'LEAVE' }),
        day({ status: 'REQUESTED' }),
      ])
    ).toBe('1 筆員工回報非漏打（近 14 天）');
  });
  test('absentBannerTitle：兩者都有', () => {
    expect(
      M.absentBannerTitle([
        day(),
        day({ date: '2026-12-09' }),
        day({ date: '2026-12-08', status: 'NOT_MISSED', reply: 'OFF' }),
      ])
    ).toBe('2 筆整天沒打卡，等員工處理；1 筆員工回報非漏打（近 14 天）');
  });
  test('absentStatusText：四種狀態與其他原因', () => {
    expect(M.absentStatusText(day({ daysAgo: 3 }))).toBe('等員工回覆（已 3 天）');
    expect(M.absentStatusText(day({ status: 'REJECTED' }))).toBe('補登已退回，等員工重送');
    expect(M.absentStatusText(day({ status: 'REQUESTED' }))).toBe('已申請補登');
    expect(M.absentStatusText(day({ status: 'NOT_MISSED', reply: 'LEAVE' }))).toBe(
      '員工回報：那天請假'
    );
    expect(M.absentStatusText(day({ status: 'NOT_MISSED', reply: 'OFF' }))).toBe(
      '員工回報：那天沒有班'
    );
    expect(
      M.absentStatusText(day({ status: 'NOT_MISSED', reply: 'OTHER', note: '出差在外' }))
    ).toBe('員工回報：其他（出差在外）');
  });
});
