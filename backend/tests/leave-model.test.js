/**
 * 假表頁前端純函式單元測試（不需要後端、不碰資料庫）。
 * 轉譯 components/leave/leaveModel.ts 這一個檔來測：結果提示判斷、待審總數。
 */
const fs = require('fs');
const path = require('path');
const ts = require('typescript');

function loadLeaveModel() {
  const file = path.join(__dirname, '..', '..', 'components', 'leave', 'leaveModel.ts');
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
  }).outputText;
  const m = { exports: {} };
  new Function('module', 'exports', 'require', code)(m, m.exports, require);
  return m.exports;
}

const M = loadLeaveModel();

describe('結果提示：computeUnseenResults', () => {
  const items = [
    { key: 'leave:1', status: 'APPROVED' },
    { key: 'leave:2', status: 'REJECTED' },
    { key: 'leave:3', status: 'PENDING' },
    { key: 'schedule:4', status: 'APPROVED' },
  ];

  it('沒有任何紀錄（新裝置／清過瀏覽器／第一次）→ 一律視為已看，不提示', () => {
    expect(M.computeUnseenResults(items, null)).toEqual([]);
  });

  it('狀態和上次看過的不同、且是結果狀態 → 提示', () => {
    const seen = {
      'leave:1': 'PENDING',
      'leave:2': 'PENDING',
      'leave:3': 'PENDING',
      'schedule:4': 'PENDING',
    };
    expect(M.computeUnseenResults(items, seen).sort()).toEqual([
      'leave:1',
      'leave:2',
      'schedule:4',
    ]);
  });

  it('狀態沒變 → 不提示', () => {
    expect(M.computeUnseenResults(items, M.buildSeenMap(items))).toEqual([]);
  });

  it('紀錄裡沒有這張單（新送出的）→ 視為已看；變成待審／重疊不算結果', () => {
    const seen = { 'leave:3': 'CONFLICT' };
    expect(M.computeUnseenResults(items, seen)).toEqual([]);
  });

  it('已看過 APPROVED，後來被取消 → 提示（CANCELLED 也是結果）', () => {
    expect(
      M.computeUnseenResults([{ key: 'leave:9', status: 'CANCELLED' }], { 'leave:9': 'APPROVED' })
    ).toEqual(['leave:9']);
  });

  it('壞掉的 localStorage 內容 → 當作沒有紀錄', () => {
    expect(M.parseSeenMap('not json')).toBeNull();
    expect(M.parseSeenMap('[1,2]')).toBeNull();
    expect(M.parseSeenMap('')).toBeNull();
    expect(M.parseSeenMap(null)).toBeNull();
    expect(M.parseSeenMap('{"leave:1":"APPROVED"}')).toEqual({ 'leave:1': 'APPROVED' });
  });

  it('儲存鍵含使用者 id（換人登入互不影響）', () => {
    expect(M.getSeenStorageKey('u1')).not.toBe(M.getSeenStorageKey('u2'));
    expect(M.getSeenStorageKey('u1')).toContain('u1');
  });

  it('buildSeenMap：只留目前還存在的單', () => {
    expect(M.buildSeenMap([{ key: 'leave:1', status: 'APPROVED' }])).toEqual({
      'leave:1': 'APPROVED',
    });
  });
});

describe('待審總數：pickPendingSchedules / countPendingTotal', () => {
  const sup = { id: 'sup', role: 'SUPERVISOR', department: 'A', permissions: [] };
  const boss = { id: 'boss', role: 'BOSS', department: 'A', permissions: [] };
  const emp = { id: 'emp', role: 'EMPLOYEE', department: 'A', permissions: [] };

  const leaves = [
    { id: 'l1', user_id: 'emp', department_id: 'A', status: 'PENDING' },
    { id: 'l2', user_id: 'emp', department_id: 'A', status: 'CONFLICT' },
    { id: 'l3', user_id: 'emp', department_id: 'A', status: 'APPROVED' },
    { id: 'l4', user_id: 'sup', department_id: 'A', status: 'PENDING' }, // 自己的單
  ];
  const schedules = [
    { id: 's1', user_id: 'emp', department_id: 'A', status: 'PENDING' },
    { id: 's2', user_id: 'emp', department_id: 'A', status: 'APPROVED' },
    { id: 's3', user_id: 'sup', department_id: 'A', status: 'PENDING' }, // 自己的單
  ];

  it('只留待審排休；非陣列不炸', () => {
    expect(M.pickPendingSchedules(schedules).map((s) => s.id)).toEqual(['s1', 's3']);
    expect(M.pickPendingSchedules(null)).toEqual([]);
  });

  it('主管：請假 PENDING＋CONFLICT 與待審排休，自己的單不算', () => {
    expect(M.countPendingTotal(leaves, M.pickPendingSchedules(schedules), sup)).toBe(3);
  });

  it('老闆：自己的單也算（老闆例外）', () => {
    const bossOwn = [{ id: 'l5', user_id: 'boss', department_id: 'A', status: 'PENDING' }];
    expect(M.countPendingTotal(bossOwn, [], boss)).toBe(1);
  });

  it('一般員工沒有審核權 → 0', () => {
    expect(M.countPendingTotal(leaves, M.pickPendingSchedules(schedules), emp)).toBe(0);
  });

  it('沒有待審 → 0', () => {
    expect(M.countPendingTotal([], [], sup)).toBe(0);
  });

  it('只給過濾後的待審排休，與給完整清單再過濾，數字相同', () => {
    expect(M.countPendingTotal(leaves, M.pickPendingSchedules(schedules), sup)).toBe(
      M.countPendingTotal(
        leaves,
        schedules.filter((s) => s.status === 'PENDING'),
        sup
      )
    );
  });
});

describe('A2：已請假日判斷、帶入剔除、日期快捷', () => {
  const L = (user_id, status, start_date, end_date) => ({ user_id, status, start_date, end_date });

  it('getLeaveDaysInMonth：只算本人、待審／重疊／已批准；跨月只取該月', () => {
    const leaves = [
      L('me', 'PENDING', '2027-03-03', '2027-03-04'),
      L('me', 'CONFLICT', '2027-03-10', '2027-03-10'),
      L('me', 'APPROVED', '2027-02-27', '2027-03-02'), // 跨月，3 月只取 1、2
      L('me', 'REJECTED', '2027-03-20', '2027-03-21'),
      L('me', 'CANCELLED', '2027-03-22', '2027-03-22'),
      L('other', 'APPROVED', '2027-03-15', '2027-03-15'),
    ];
    expect(M.getLeaveDaysInMonth(leaves, 'me', 2027, 3)).toEqual([1, 2, 3, 4, 10]);
    expect(M.getLeaveDaysInMonth(leaves, 'me', 2027, 2)).toEqual([27, 28]);
    expect(M.getLeaveDaysInMonth(leaves, 'nobody', 2027, 3)).toEqual([]);
    expect(M.getLeaveDaysInMonth(null, 'me', 2027, 3)).toEqual([]);
  });

  it('stripLeaveDays：剔除已請假的日子，回傳留下與剔除（由小到大）', () => {
    expect(M.stripLeaveDays([10, 3, 17, 4], [3, 4, 20])).toEqual({
      kept: [10, 17],
      removed: [3, 4],
    });
    expect(M.stripLeaveDays([5], [])).toEqual({ kept: [5], removed: [] });
  });

  it('formatRemovedNotice：沒有剔除回空字串，有則列 M/D', () => {
    expect(M.formatRemovedNotice(3, [])).toBe('');
    expect(M.formatRemovedNotice(3, [3, 4])).toBe('3/3、3/4 已請假，已自動移除');
  });

  it('getLeaveShortcutRange：今天／明天（含跨月）', () => {
    const now = new Date(2027, 0, 31, 15, 0, 0);
    expect(M.getLeaveShortcutRange('today', now)).toEqual({
      start: '2027-01-31',
      end: '2027-01-31',
    });
    expect(M.getLeaveShortcutRange('tomorrow', now)).toEqual({
      start: '2027-02-01',
      end: '2027-02-01',
    });
  });

  it('nextEndDate：結束日空白或早於開始日 → 帶同一天；否則不動', () => {
    expect(M.nextEndDate('2027-03-05', '')).toBe('2027-03-05');
    expect(M.nextEndDate('2027-03-05', '2027-03-01')).toBe('2027-03-05');
    expect(M.nextEndDate('2027-03-05', '2027-03-08')).toBe('2027-03-08');
  });

  it('getScheduleDatesInRange：本人待審／已批准的排休日落在區間內才算', () => {
    const sch = [
      { user_id: 'me', status: 'APPROVED', year: 2027, month: 3, selected_days: '[5,12]' },
      { user_id: 'me', status: 'PENDING', year: 2027, month: 3, selected_days: '[20]' },
      { user_id: 'me', status: 'REJECTED', year: 2027, month: 3, selected_days: '[6]' },
      { user_id: 'x', status: 'APPROVED', year: 2027, month: 3, selected_days: '[7]' },
    ];
    expect(M.getScheduleDatesInRange(sch, 'me', '2027-03-05', '2027-03-12')).toEqual([
      '2027-03-05',
      '2027-03-12',
    ]);
    expect(M.getScheduleDatesInRange(sch, 'me', '2027-03-01', '2027-03-31')).toEqual([
      '2027-03-05',
      '2027-03-12',
      '2027-03-20',
    ]);
    expect(M.getScheduleDatesInRange(sch, 'me', '', '')).toEqual([]);
  });

  it('getMonthNavBounds：當月到未來 3 個月', () => {
    const now = new Date(2027, 10, 15); // 2027/11
    expect(M.getMonthNavBounds(2027, 11, now)).toEqual({ canPrev: false, canNext: true });
    expect(M.getMonthNavBounds(2028, 1, now)).toEqual({ canPrev: true, canNext: true });
    expect(M.getMonthNavBounds(2028, 2, now)).toEqual({ canPrev: true, canNext: false });
  });
});

describe('終審修正：parseSelectedDays、重送條件、待審 id 比對、過期回應、下個月', () => {
  it('parseSelectedDays：數字字串也解析成整數；非數字仍丟棄', () => {
    expect(M.parseSelectedDays('["3","10",17]')).toEqual([3, 10, 17]);
    expect(M.parseSelectedDays('["3","x","2.5",null,4.5,true]')).toEqual([3]);
    expect(M.parseSelectedDays('[10,3]')).toEqual([3, 10]);
    expect(M.parseSelectedDays('not json')).toEqual([]);
    expect(M.parseSelectedDays(null)).toEqual([]);
  });

  const S = (id, status, year, month, user_id = 'me') => ({ id, status, year, month, user_id });
  const now = new Date(2027, 5, 10); // 2027/6

  it('canResubmitSchedule：只有已駁回、不是過去月份、同月沒有待審／已批准才可重送', () => {
    const rej = S('r', 'REJECTED', 2027, 7);
    expect(M.canResubmitSchedule(rej, [rej], 'me', now)).toBe(true);
    expect(M.canResubmitSchedule(S('p', 'PENDING', 2027, 7), [], 'me', now)).toBe(false);
    expect(M.canResubmitSchedule(S('r2', 'REJECTED', 2027, 5), [], 'me', now)).toBe(false); // 過去月份
    expect(M.canResubmitSchedule(rej, [rej, S('p', 'PENDING', 2027, 7)], 'me', now)).toBe(false);
    expect(M.canResubmitSchedule(rej, [rej, S('a', 'APPROVED', 2027, 7)], 'me', now)).toBe(false);
    // 別人的單、別的月份、已取消的單都不擋
    expect(
      M.canResubmitSchedule(
        rej,
        [
          rej,
          S('x', 'PENDING', 2027, 7, 'other'),
          S('y', 'PENDING', 2027, 8),
          S('z', 'CANCELLED', 2027, 7),
        ],
        'me',
        now
      )
    ).toBe(true);
  });

  it('canEditPendingSchedule：待審且不是過去月份', () => {
    expect(M.canEditPendingSchedule(S('p', 'PENDING', 2027, 6), now)).toBe(true);
    expect(M.canEditPendingSchedule(S('p', 'PENDING', 2027, 5), now)).toBe(false);
    expect(M.canEditPendingSchedule(S('a', 'APPROVED', 2027, 7), now)).toBe(false);
  });

  it('samePendingIds：只比待審 id 集合（與順序無關）', () => {
    const list = [
      S('a', 'PENDING', 2027, 7),
      S('b', 'APPROVED', 2027, 7),
      S('c', 'PENDING', 2027, 7),
    ];
    expect(M.samePendingIds(['c', 'a'], list)).toBe(true);
    expect(M.samePendingIds(['a'], list)).toBe(false);
    expect(M.samePendingIds(['a', 'c', 'd'], list)).toBe(false);
    expect(M.samePendingIds([], [])).toBe(true);
  });

  it('isStaleResponse：發出請求時的使用者不是現在的使用者（或已登出）→ 丟棄', () => {
    expect(M.isStaleResponse('u1', 'u1')).toBe(false);
    expect(M.isStaleResponse('u1', 'u2')).toBe(true);
    expect(M.isStaleResponse('u1', null)).toBe(true);
    expect(M.isStaleResponse(null, 'u1')).toBe(true);
  });

  it('getNextMonth：每次依現在時間算（12 月 → 隔年 1 月）', () => {
    expect(M.getNextMonth(new Date(2027, 11, 31))).toEqual({ year: 2028, month: 1 });
    expect(M.getNextMonth(new Date(2027, 0, 1))).toEqual({ year: 2027, month: 2 });
  });
});

describe('C：buildResubmitForm（被駁回請假改期重送）', () => {
  const base = {
    leave_type: 'SICK',
    start_date: '2026-12-20',
    end_date: '2026-12-22',
    reason: '感冒',
  };

  it('原開始日未過 → 帶入原起訖日與天數', () => {
    expect(M.buildResubmitForm(base, '2026-12-10')).toEqual({
      leave_type: 'SICK',
      start_date: '2026-12-20',
      end_date: '2026-12-22',
      days: 3,
      reason: '感冒',
    });
  });

  it('原開始日就是今天 → 視為未過，保留日期', () => {
    expect(M.buildResubmitForm(base, '2026-12-20').start_date).toBe('2026-12-20');
  });

  it('原開始日已過 → 日期清空、天數 1，假別與原因仍保留', () => {
    expect(M.buildResubmitForm(base, '2026-12-21')).toEqual({
      leave_type: 'SICK',
      start_date: '',
      end_date: '',
      days: 1,
      reason: '感冒',
    });
  });

  it('假別正規化：中文與小寫都轉成代碼；認不得的退回特休', () => {
    expect(M.buildResubmitForm({ ...base, leave_type: '事假' }, '2026-12-10').leave_type).toBe(
      'PERSONAL'
    );
    expect(M.buildResubmitForm({ ...base, leave_type: 'sick' }, '2026-12-10').leave_type).toBe(
      'SICK'
    );
    expect(M.buildResubmitForm({ ...base, leave_type: '不存在' }, '2026-12-10').leave_type).toBe(
      'ANNUAL'
    );
  });

  it('原因為空或缺值 → 空字串', () => {
    expect(M.buildResubmitForm({ ...base, reason: '' }, '2026-12-10').reason).toBe('');
    expect(M.buildResubmitForm({ ...base, reason: null }, '2026-12-10').reason).toBe('');
  });
});
