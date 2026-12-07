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

describe('B：人力計算 isOffOnDate / evaluateApproval', () => {
  const mk = (id, extra = {}) => ({ id, department: 'D', ...extra });
  const A = mk('a');
  const Bm = mk('b');
  const C = mk('c');
  const Dm = mk('d');
  const E = mk('e');
  const members = [A, Bm, C, Dm, E];
  const sch = (userId, year, month, days, status = 'APPROVED') => ({
    user_id: userId,
    status,
    year,
    month,
    selected_days: JSON.stringify(days),
  });
  const lv = (userId, start, end, status = 'APPROVED') => ({
    user_id: userId,
    status,
    start_date: start,
    end_date: end,
  });
  const base = { members, minOnDuty: 3, leaves: [], schedules: [], requesterId: 'a' };

  it('isActiveUser：false／0 為停用，缺值與 true／1 為在職', () => {
    expect(M.isActiveUser({ is_active: false })).toBe(false);
    expect(M.isActiveUser({ is_active: 0 })).toBe(false);
    expect(M.isActiveUser({})).toBe(true);
    expect(M.isActiveUser({ is_active: true })).toBe(true);
    expect(M.isActiveUser({ is_active: 1 })).toBe(true);
  });

  it('isOffOnDate 與重構前的月曆邏輯在各種組合下結果一致', () => {
    // 重構前：先找該人該月的已批准排休（含部門範圍），再看已批准請假
    const old = (userId, y, m, d, leaves, schedules) => {
      const t = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      const us = schedules
        .filter((s) => s.status === 'APPROVED' && s.year === y && s.month === m)
        .find((s) => s.user_id === userId);
      if (us && JSON.parse(us.selected_days || '[]').includes(d)) return true;
      return leaves.some(
        (l) =>
          l.user_id === userId && l.status === 'APPROVED' && l.start_date <= t && l.end_date >= t
      );
    };
    const schedules = [
      sch('a', 2026, 12, [3, 10]),
      sch('b', 2026, 12, [3], 'PENDING'),
      sch('c', 2026, 11, [30]),
      sch('d', 2027, 1, [1, 2]),
    ];
    const leaves = [
      lv('a', '2026-12-09', '2026-12-11'),
      lv('b', '2026-11-28', '2027-01-02'),
      lv('c', '2026-12-05', '2026-12-05', 'PENDING'),
      lv('e', '2026-12-31', '2027-01-01'),
    ];
    const dates = [];
    for (let d = 1; d <= 31; d++) dates.push([2026, 12, d]);
    for (let d = 1; d <= 3; d++) dates.push([2027, 1, d]);
    dates.push([2026, 11, 30]);
    for (const u of ['a', 'b', 'c', 'd', 'e']) {
      for (const [y, m, d] of dates) {
        const s = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        expect(M.isOffOnDate(u, s, leaves, schedules)).toBe(old(u, y, m, d, leaves, schedules));
      }
    }
  });

  it('無人休 → ok，人力為成員數減申請人', () => {
    const r = M.evaluateApproval({ ...base, dates: ['2026-12-10'] });
    expect(r.state).toBe('ok');
    expect(r.headcount).toBe(5);
    expect(r.required).toBe(3);
    expect(r.days).toEqual([{ date: '2026-12-10', onDuty: 4, short: false }]);
  });

  it('同日已有人批准 → short（5 人、b 已休、a 再休 → 剩 3 還夠；再多一人才不足）', () => {
    const one = M.evaluateApproval({
      ...base,
      schedules: [sch('b', 2026, 12, [10])],
      dates: ['2026-12-10'],
    });
    expect(one.state).toBe('ok');
    const two = M.evaluateApproval({
      ...base,
      schedules: [sch('b', 2026, 12, [10]), sch('c', 2026, 12, [10])],
      dates: ['2026-12-10', '2026-12-11'],
    });
    expect(two.state).toBe('short');
    expect(two.days).toEqual([
      { date: '2026-12-10', onDuty: 2, short: true },
      { date: '2026-12-11', onDuty: 4, short: false },
    ]);
  });

  it('跨月請假只影響區間內的日子', () => {
    const r = M.evaluateApproval({
      ...base,
      leaves: [lv('b', '2026-12-30', '2027-01-02'), lv('c', '2026-12-30', '2027-01-02')],
      dates: ['2026-12-29', '2026-12-31', '2027-01-03'],
    });
    expect(r.days.map((d) => d.onDuty)).toEqual([4, 2, 4]);
  });

  it('同人同日排休＋請假只算一次', () => {
    const r = M.evaluateApproval({
      ...base,
      schedules: [sch('b', 2026, 12, [10])],
      leaves: [lv('b', '2026-12-10', '2026-12-10')],
      dates: ['2026-12-10'],
    });
    expect(r.days[0].onDuty).toBe(3);
  });

  it('停用者不計入成員，也不算在休的人', () => {
    const r = M.evaluateApproval({
      ...base,
      members: [...members, mk('x', { is_active: false })],
      dates: ['2026-12-10'],
    });
    expect(r.headcount).toBe(5);
    expect(r.days[0].onDuty).toBe(4);
  });

  it('申請人非成員（例如不在名單）不多扣', () => {
    const r = M.evaluateApproval({ ...base, requesterId: 'outsider', dates: ['2026-12-10'] });
    expect(r.days[0].onDuty).toBe(5);
  });

  it('申請人當日已休不重複扣', () => {
    const r = M.evaluateApproval({
      ...base,
      schedules: [sch('a', 2026, 12, [10])],
      dates: ['2026-12-10'],
    });
    expect(r.days[0].onDuty).toBe(4);
  });

  it('成員數 − 最少在職 ≤ 0 → unmeasurable', () => {
    expect(M.evaluateApproval({ ...base, members: [A, Bm, C], dates: ['2026-12-10'] }).state).toBe(
      'unmeasurable'
    );
    expect(M.evaluateApproval({ ...base, members: [A, Bm], dates: ['2026-12-10'] }).state).toBe(
      'unmeasurable'
    );
    const r = M.evaluateApproval({ ...base, members: [A, Bm, C], dates: ['2026-12-10'] });
    expect(r.headcount).toBe(3);
    expect(r.required).toBe(3);
  });

  it('他人待審的排休與請假不計', () => {
    const r = M.evaluateApproval({
      ...base,
      schedules: [sch('b', 2026, 12, [10], 'PENDING')],
      leaves: [lv('c', '2026-12-10', '2026-12-10', 'PENDING')],
      dates: ['2026-12-10'],
    });
    expect(r.days[0].onDuty).toBe(4);
  });

  it('超過 92 天、名單為空、規則未載入、沒有日期 → unknown', () => {
    const many = M.expandDateRange('2026-01-01', '2026-12-31');
    expect(many).toBeNull();
    const ninety = M.expandDateRange('2026-12-01', '2027-02-10'); // 72 天
    expect(ninety.length).toBe(72);
    const long = Array.from({ length: 93 }, (_, i) => `d${i}`);
    expect(M.evaluateApproval({ ...base, dates: long }).state).toBe('unknown');
    expect(M.evaluateApproval({ ...base, members: [], dates: ['2026-12-10'] }).state).toBe(
      'unknown'
    );
    expect(M.evaluateApproval({ ...base, minOnDuty: undefined, dates: ['2026-12-10'] }).state).toBe(
      'unknown'
    );
    expect(M.evaluateApproval({ ...base, minOnDuty: null, dates: ['2026-12-10'] }).state).toBe(
      'unknown'
    );
    expect(M.evaluateApproval({ ...base, dates: [] }).state).toBe('unknown');
  });

  it('extraOff：本輪已收的單視為已休；非成員的 extraOff 不計', () => {
    const r = M.evaluateApproval({
      ...base,
      requesterId: 'a',
      extraOff: [
        { userId: 'b', dates: ['2026-12-10'] },
        { userId: 'zzz', dates: ['2026-12-10'] },
      ],
      dates: ['2026-12-10'],
    });
    expect(r.days[0].onDuty).toBe(3);
  });

  it('expandDateRange：逐日展開、跨月、起訖顛倒回 null', () => {
    expect(M.expandDateRange('2026-12-30', '2027-01-02')).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
    expect(M.expandDateRange('2026-12-05', '2026-12-04')).toBeNull();
    expect(M.scheduleDateList({ year: 2026, month: 12, selected_days: '[3,10]' })).toEqual([
      '2026-12-03',
      '2026-12-10',
    ]);
  });
});

describe('B：審核卡片文字與逐張評估', () => {
  const mkUser = (id, dept = 'D', extra = {}) => ({ id, department: dept, ...extra });
  const users = ['a', 'b', 'c', 'd', 'e'].map((id) => mkUser(id));
  const leaveOf = (id, owner, start, end, status = 'PENDING') => ({
    id,
    user_id: owner,
    department_id: 'D',
    status,
    start_date: start,
    end_date: end,
  });

  it('formatStaffingHint 四種狀態的文字', () => {
    expect(M.formatStaffingHint({ state: 'ok', headcount: 5, required: 3, days: [] })).toBe(
      '批准後人力足夠'
    );
    expect(M.formatStaffingHint({ state: 'unknown', headcount: 0, required: 0, days: [] })).toBe(
      '無法計算人力'
    );
    expect(
      M.formatStaffingHint({ state: 'unmeasurable', headcount: 2, required: 3, days: [] })
    ).toBe('本部門 2 人、規則要求最少 3 人，無法計算名額');
    const day = (date, onDuty) => ({ date, onDuty, short: true });
    expect(
      M.formatStaffingHint({
        state: 'short',
        headcount: 5,
        required: 3,
        days: [day('2026-12-05', 2), day('2026-12-12', 2)],
      })
    ).toBe('批准後 12/5、12/12 只剩 2 人（需 3 人）');
    expect(
      M.formatStaffingHint({
        state: 'short',
        headcount: 5,
        required: 3,
        days: [
          day('2026-12-05', 2),
          day('2026-12-06', 2),
          day('2026-12-07', 1),
          day('2026-12-08', 2),
          day('2026-12-09', 2),
        ],
      })
    ).toBe('批准後 12/5、12/6、12/7 等 5 天 只剩 1 人（需 3 人）');
  });

  it('evaluateStaffingItem：用申請人現況部門；名單為空或規則未載入 → unknown；超過 92 天 → unknown', () => {
    const item = {
      key: 'leave:1',
      kind: 'leave',
      ownerId: 'a',
      deptId: 'D',
      leave: leaveOf('1', 'a', '2026-12-10', '2026-12-10'),
    };
    const ctx = { users, minByDept: { D: 3 }, leaves: [], schedules: [] };
    expect(M.evaluateStaffingItem(item, ctx).state).toBe('ok');
    expect(M.evaluateStaffingItem(item, { ...ctx, users: [] }).state).toBe('unknown');
    expect(M.evaluateStaffingItem(item, { ...ctx, minByDept: {} }).state).toBe('unknown');
    expect(M.evaluateStaffingItem(item, { ...ctx, minByDept: { D: null } }).state).toBe('unknown');
    const long = { ...item, leave: leaveOf('1', 'a', '2026-01-01', '2026-12-31') };
    expect(M.evaluateStaffingItem(long, ctx).state).toBe('unknown');
    // 申請人現況部門為 E，單上部門 D：以現況為準（E 沒規則 → unknown）
    const moved = users.map((u) => (u.id === 'a' ? { ...u, department: 'E' } : u));
    expect(M.evaluateStaffingItem(item, { ...ctx, users: moved }).state).toBe('unknown');
    // 申請人不在名單、單上部門為空 → unknown
    expect(M.evaluateStaffingItem({ ...item, ownerId: 'zz', deptId: '' }, ctx).state).toBe(
      'unknown'
    );
  });
});

describe('D：pickBatchApprovable', () => {
  const mkU = (id, dept = 'D') => ({ id, department: dept });
  const mkLeave = (id, owner, date, extra = {}) => ({
    key: `leave:${id}`,
    kind: 'leave',
    ownerId: owner,
    deptId: extra.dept || 'D',
    leave: {
      id,
      user_id: owner,
      department_id: extra.dept || 'D',
      status: extra.status || 'PENDING',
      has_conflict: extra.has_conflict || 0,
      start_date: date,
      end_date: extra.end || date,
      created_at: extra.created_at || `2026-12-01T00:00:0${id.length}Z`,
    },
  });
  const mkSch = (id, owner, days, extra = {}) => ({
    key: `schedule:${id}`,
    kind: 'schedule',
    ownerId: owner,
    deptId: 'D',
    schedule: {
      id,
      user_id: owner,
      department_id: 'D',
      status: extra.status || 'PENDING',
      has_conflict: extra.has_conflict || 0,
      year: 2026,
      month: 12,
      selected_days: JSON.stringify(days),
      submitted_at: extra.submitted_at || '2026-12-01T00:00:00Z',
    },
  });
  const me = 'boss';
  const opts = { currentUserId: me, canReviewItem: () => true };
  const members = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => mkU(id));
  const ctx = (extra = {}) => ({
    users: members,
    minByDept: { D: 3 },
    leaves: [],
    schedules: [],
    ...extra,
  });
  const keys = (r) => r.map((x) => x.key);

  it('空陣列 → 空', () => {
    expect(M.pickBatchApprovable([], ctx(), opts)).toEqual([]);
  });

  it('全部足夠 → 全收', () => {
    const items = [mkLeave('1', 'a', '2026-12-10'), mkLeave('2', 'b', '2026-12-11')];
    expect(keys(M.pickBatchApprovable(items, ctx(), opts))).toEqual(['leave:1', 'leave:2']);
  });

  it('同日兩張各自足夠、合起來不足 → 只收較舊的那張', () => {
    // 6 人、最少 5：一人休剩 5（夠），兩人休剩 4（不足）
    const c = ctx({ minByDept: { D: 5 } });
    const items = [
      mkLeave('22', 'b', '2026-12-10', { created_at: '2026-12-02T00:00:00Z' }),
      mkLeave('1', 'a', '2026-12-10', { created_at: '2026-12-01T00:00:00Z' }),
    ];
    expect(keys(M.pickBatchApprovable(items, c, opts))).toEqual(['leave:1']);
  });

  it('自己的單（含老闆自審）、CONFLICT、has_conflict、非待審、無權審的都排除', () => {
    const items = [
      mkLeave('1', me, '2026-12-10'),
      mkLeave('2', 'a', '2026-12-11', { status: 'CONFLICT' }),
      mkLeave('3', 'b', '2026-12-12', { has_conflict: 1 }),
      mkLeave('4', 'c', '2026-12-13', { status: 'APPROVED' }),
      mkLeave('5', 'd', '2026-12-14'),
      mkSch('6', 'e', [20], { has_conflict: 1 }),
      mkSch('7', 'f', [21]),
    ];
    const r = M.pickBatchApprovable(items, ctx({ users: [...members, mkU(me)] }), {
      currentUserId: me,
      canReviewItem: (owner) => owner !== 'd',
    });
    expect(keys(r)).toEqual(['schedule:7']);
  });

  it('非 ok（short／unmeasurable／unknown）一律不收', () => {
    const item = mkLeave('1', 'a', '2026-12-10');
    // short：已有 3 人同日已批准休
    const off = ['b', 'c', 'd'].map((u) => ({
      user_id: u,
      status: 'APPROVED',
      start_date: '2026-12-10',
      end_date: '2026-12-10',
    }));
    expect(M.pickBatchApprovable([item], ctx({ leaves: off }), opts)).toEqual([]);
    // unmeasurable：部門 3 人、最少 3
    expect(M.pickBatchApprovable([item], ctx({ users: members.slice(0, 3) }), opts)).toEqual([]);
    // unknown：規則沒載入、名單為空
    expect(M.pickBatchApprovable([item], ctx({ minByDept: {} }), opts)).toEqual([]);
    expect(M.pickBatchApprovable([item], ctx({ users: [] }), opts)).toEqual([]);
  });

  it('跨部門各自累計：A 部門收滿不影響 B 部門', () => {
    const users = [
      ...['a1', 'a2', 'a3', 'a4'].map((id) => mkU(id, 'A')),
      ...['b1', 'b2', 'b3', 'b4'].map((id) => mkU(id, 'B')),
    ];
    const c = { users, minByDept: { A: 3, B: 3 }, leaves: [], schedules: [] };
    const items = [
      mkLeave('1', 'a1', '2026-12-10', { dept: 'A' }),
      mkLeave('22', 'a2', '2026-12-10', { dept: 'A' }), // A：4 人休 2 人剩 2 < 3，不收
      mkLeave('333', 'b1', '2026-12-10', { dept: 'B' }), // B 不受 A 影響
    ];
    expect(keys(M.pickBatchApprovable(items, c, opts))).toEqual(['leave:1', 'leave:333']);
  });

  it('請假與排休混合時也會累計', () => {
    const c = ctx({ minByDept: { D: 5 } });
    const items = [
      mkSch('1', 'a', [10], { submitted_at: '2026-12-01T00:00:00Z' }),
      mkLeave('22', 'b', '2026-12-10', { created_at: '2026-12-02T00:00:00Z' }),
    ];
    expect(keys(M.pickBatchApprovable(items, c, opts))).toEqual(['schedule:1']);
  });
});

describe('終審修正：規則載入上限與批次錯誤分類', () => {
  const U = (id, dept) => ({ id, department: dept });
  const item = (id, owner, dept, created) => ({
    key: `leave:${id}`,
    kind: 'leave',
    ownerId: owner,
    deptId: dept,
    leave: { id, user_id: owner, department_id: dept, status: 'PENDING', created_at: created },
  });

  it('pickRuleDeptsToLoad：由舊到新第一次出現的部門、略過已嘗試與空部門、受上限', () => {
    const users = [U('a', 'A'), U('b', 'B'), U('c', 'C'), U('d', 'D')];
    const items = [
      item('3', 'c', 'C', '2026-12-03'),
      item('1', 'a', 'A', '2026-12-01'),
      item('2', 'b', 'B', '2026-12-02'),
      item('4', 'a', 'A', '2026-12-04'),
      item('5', 'd', 'D', '2026-12-05'),
      item('6', 'zz', '', '2026-12-00'),
    ];
    expect(M.pickRuleDeptsToLoad(items, new Set(), users, 15)).toEqual(['A', 'B', 'C', 'D']);
    expect(M.pickRuleDeptsToLoad(items, new Set(), users, 2)).toEqual(['A', 'B']);
    expect(M.pickRuleDeptsToLoad(items, new Set(['A', 'C']), users, 2)).toEqual(['B', 'D']);
    expect(M.pickRuleDeptsToLoad([], new Set(), users)).toEqual([]);
  });

  it('pickRuleDeptsToLoad：部門再多也只回上限個（預設 15）', () => {
    const users = [];
    const items = [];
    for (let i = 0; i < 300; i++) {
      users.push(U(`u${i}`, `D${i}`));
      items.push(
        item(String(i), `u${i}`, `D${i}`, `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}`)
      );
    }
    expect(M.pickRuleDeptsToLoad(items, new Set(), users).length).toBe(15);
  });

  it('loadRulesLimited：同時最多 2 個請求', async () => {
    let inFlight = 0;
    let peak = 0;
    const results = {};
    await M.loadRulesLimited(
      ['A', 'B', 'C', 'D', 'E', 'F'],
      async () => {
        inFlight++;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight--;
        return 4;
      },
      (d, v) => {
        results[d] = v;
      }
    );
    expect(peak).toBe(2);
    expect(Object.keys(results).length).toBe(6);
  });

  it('loadRulesLimited：失敗（null／例外）後不再開始新請求、不重試', async () => {
    const calls = [];
    const results = {};
    await M.loadRulesLimited(
      ['A', 'B', 'C', 'D', 'E', 'F'],
      async (d) => {
        calls.push(d);
        await new Promise((r) => setTimeout(r, 5));
        if (d === 'B') return null; // getRules 失敗（含 429）回 null
        return 3;
      },
      (d, v) => {
        results[d] = v;
      }
    );
    expect(calls.length).toBeLessThanOrEqual(4); // A、B 同時；A 完成後再取 C，B 失敗後停
    expect(calls.filter((d) => d === 'B').length).toBe(1);
    expect(results.B).toBeNull();
    expect(calls).not.toContain('F');
    const thrown = [];
    await M.loadRulesLimited(
      ['A', 'B', 'C'],
      async (d) => {
        thrown.push(d);
        throw new Error('429');
      },
      () => {},
      1
    );
    expect(thrown).toEqual(['A']);
  });

  it('classifyBatchApproveError：已被處理→略過；其他→停止', () => {
    const c = M.classifyBatchApproveError;
    expect(c('leave', 400, '此假單狀態為「APPROVED」，無法再次操作')).toBe('skip');
    expect(c('schedule', 400, '只能審核待審的排班（目前狀態：APPROVED）')).toBe('skip');
    expect(c('leave', 409, '')).toBe('skip');
    expect(c('schedule', 404, '')).toBe('skip');
    expect(c('leave', 403, '權限不足')).toBe('stop');
    expect(c('schedule', 500, 'x')).toBe('stop');
    expect(c('leave', undefined, 'Failed to fetch')).toBe('stop');
    expect(c('leave', 400, '請假原因含有不允許的字元')).toBe('stop');
    expect(c('schedule', 400, '此假單狀態為「APPROVED」，無法再次操作')).toBe('stop');
    expect(c('leave', 400, '只能審核待審的排班（目前狀態：APPROVED）')).toBe('stop');
  });
});
