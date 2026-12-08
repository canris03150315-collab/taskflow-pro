/**
 * dataCenterModel（計畫第 5 節）：用 loadTs 載入 .ts（含它 import 的 attendanceModel）。
 * 標籤兩套值、摘要口徑（含字串數字與 null）、欄位定義與匯出表頭一致、合計列等於摘要、
 * 月份工具、快選、預設區間在各瀏覽器時區下相同（子行程帶 TZ）。
 */
const path = require('path');
const { execFileSync } = require('child_process');
const { loadTs } = require('./helpers/loadTs');

const M = loadTs(
  path.join(__dirname, '..', '..', 'components', 'datacenter', 'dataCenterModel.ts')
);
// 台灣 2026-12-08 02:00（UTC 12-07 18:00）
const NOW = Date.UTC(2026, 11, 7, 18, 0, 0);

describe('標籤：中英兩套值、未知值原樣顯示不留白', () => {
  test('任務狀態', () => {
    for (const [raw, label, group] of [
      ['待接取', '待接取', 'open'],
      ['Open', '待接取', 'open'],
      ['已指派', '已指派', 'open'],
      ['Assigned', '已指派', 'open'],
      ['進行中', '進行中', 'doing'],
      ['In Progress', '進行中', 'doing'],
      ['已完成', '已完成', 'done'],
      ['Completed', '已完成', 'done'],
      ['已取消', '已取消', 'cancelled'],
      ['Cancelled', '已取消', 'cancelled'],
    ]) {
      expect(M.taskStatus(raw)).toMatchObject({ label, group });
    }
    expect(M.taskStatus('怪狀態')).toMatchObject({ label: '怪狀態', group: 'other' });
    expect(M.taskStatus(null).label).toBe('—');
    expect(M.taskStatus(undefined).label).toBe('—');
  });
  test('優先級兩套', () => {
    const pairs = [
      ['low', '低'],
      ['低', '低'],
      ['medium', '中'],
      ['中', '中'],
      ['high', '高'],
      ['高', '高'],
      ['urgent', '緊急'],
      ['緊急', '緊急'],
    ];
    for (const [raw, label] of pairs) expect(M.urgencyLabel(raw).label).toBe(label);
    expect(M.urgencyLabel('xyz').label).toBe('xyz');
    expect(M.urgencyLabel('').label).toBe('—');
  });
  test('績效狀態、評級、公費狀態與類型', () => {
    expect(M.perfStatus('PUBLISHED').label).toBe('已發布');
    expect(M.perfStatus('DRAFT').label).toBe('草稿');
    expect(M.perfStatus('WEIRD').label).toBe('WEIRD');
    for (const g of ['S', 'A', 'B', 'C', 'D']) expect(M.gradeChip(g)).toMatch(/bg-/);
    expect(M.financeStatus(true).label).toBe('已入帳');
    expect(M.financeStatus(false).label).toBe('待確認');
    expect(M.financeTypeLabel('INCOME')).toBe('收入');
    expect(M.financeTypeLabel('EXPENSE')).toBe('支出');
    expect(M.financeTypeLabel('X')).toBe('X');
  });
  test('顯示名稱：已刪除、已停用', () => {
    expect(M.displayName(null)).toBe('已刪除的使用者');
    expect(M.displayName('小明', false)).toBe('小明（已停用）');
    expect(M.displayName('小明', true)).toBe('小明');
    expect(M.displayName('小明')).toBe('小明');
  });
  test('數字與文字格式：千分位、NaN 當 0、空值是「—」，不出現 undefined／NaN／null', () => {
    expect(M.fmtNum(1234567)).toBe('1,234,567');
    expect(M.fmtNum(-1234.5)).toBe('-1,234.5');
    expect(M.fmtNum('2500')).toBe('2,500');
    expect(M.fmtNum('abc')).toBe('0');
    expect(M.fmtNum(null)).toBe('0');
    expect(M.fmtNum(NaN)).toBe('0');
    expect(M.fmtMoney(1000)).toBe('$1,000');
    expect(M.fmtMoney(-888)).toBe('-$888');
    expect(M.text(undefined)).toBe('—');
    expect(M.text(null)).toBe('—');
    expect(M.text('  ')).toBe('—');
    expect(M.text('NaN')).toBe('—');
    expect(M.num('12')).toBe(12);
    expect(M.num({})).toBe(0);
  });
});

const rep = (o) => ({
  id: 'r',
  userId: 'u1',
  userName: 'A',
  departmentName: 'D',
  userIsActive: true,
  date: '2026-12-08',
  todayTasks: '做了甲',
  tomorrowTasks: '要做乙',
  notes: '',
  imageCount: 0,
  ...o,
});
const task = (o) => ({
  id: 't',
  title: 'T',
  status: '待接取',
  urgency: 'low',
  progress: 0,
  bizDate: '2026-12-08',
  deadlineBizDate: null,
  isOverdue: false,
  ownerName: null,
  departmentName: null,
  ...o,
});
const fin = (o) => ({
  id: 'f',
  type: 'INCOME',
  amount: 100,
  date: '2026-12-08',
  scope: 'DEPARTMENT',
  userName: null,
  recordedByName: 'x',
  departmentName: 'D',
  settled: false,
  ...o,
});
const perf = (o) => ({
  id: 'p',
  period: '2026-12',
  targetUserName: 'A',
  targetDepartmentName: 'D',
  metrics: {},
  totalScore: 80,
  grade: 'B',
  status: 'PUBLISHED',
  reviewerName: 'R',
  ...o,
});
const card = (cards, id) => cards.find((c) => c.id === id);

describe('摘要口徑', () => {
  test('工作日誌：篇數、不重複填寫人數、有附圖篇數、平均每人篇數（一位小數）；只有「有附圖」可點', () => {
    const items = [
      rep({ id: '1', userId: 'u1', imageCount: 2 }),
      rep({ id: '2', userId: 'u1', imageCount: 0 }),
      rep({ id: '3', userId: 'u2', imageCount: null }),
      rep({ id: '4', userId: 'u3', imageCount: 1 }),
    ];
    const c = M.summaryCards('REPORTS', items);
    expect(card(c, 'count').value).toBe('4 篇');
    expect(card(c, 'writers').value).toBe('3 人');
    expect(card(c, 'withImg').value).toBe('2 篇');
    expect(card(c, 'avg').value).toBe('1.3'); // 4 ÷ 3 = 1.33
    expect(c.map((x) => x.clickable)).toEqual([false, false, true, false]);
    expect(M.matchesCard('REPORTS', items[0], 'withImg')).toBe(true);
    expect(M.matchesCard('REPORTS', items[2], 'withImg')).toBe(false);
    // 沒有資料：平均是「—」，不出現 NaN
    expect(card(M.summaryCards('REPORTS', []), 'avg').value).toBe('—');
    expect(card(M.summaryCards('REPORTS', []), 'count').value).toBe('0 篇');
  });
  test('工作日誌：沒有 userId 的（已刪除的人）以姓名算人，不會全部合成一個人', () => {
    const t = M.reportTotals([rep({ userId: undefined, userName: null }), rep({ userId: 'u9' })]);
    expect(t.writers).toBe(2);
  });
  test('任務卡片標題叫「未完成」（待接取＋已指派＋進行中；逾期是它的子集，另一張卡）', () => {
    const c = M.summaryCards('TASKS', [
      task({ status: '待接取' }),
      task({ status: '進行中', isOverdue: true }),
    ]);
    expect(card(c, 'active').label).toBe('未完成');
    expect(card(c, 'active').value).toBe('2 件');
    expect(card(c, 'overdue').value).toBe('1 件');
  });
  test('任務：中英兩套歸類、逾期、完成率分母不含已取消、歸不進去的算其他', () => {
    const items = [
      task({ status: '已完成' }),
      task({ status: 'Completed' }),
      task({ status: '進行中', isOverdue: true }),
      task({ status: 'Open' }),
      task({ status: '已取消' }),
      task({ status: 'Cancelled' }),
      task({ status: '神秘' }),
    ];
    const t = M.taskTotals(items);
    expect(t).toMatchObject({ total: 7, active: 2, done: 2, overdue: 1, cancelled: 2, other: 1 });
    expect(t.completionRate).toBe(40); // 2 ÷ (7-2)
    const c = M.summaryCards('TASKS', items);
    expect(card(c, 'total').note).toMatch(/已取消 2/);
    expect(card(c, 'total').note).toMatch(/其他 1/);
    expect(card(c, 'rate').value).toBe('40%');
    expect(['total', 'active', 'done', 'overdue'].every((id) => card(c, id).clickable)).toBe(true);
    expect(card(c, 'rate').clickable).toBe(false);
    // 分母為 0 → 「—」
    expect(card(M.summaryCards('TASKS', [task({ status: '已取消' })]), 'rate').value).toBe('—');
    expect(card(M.summaryCards('TASKS', []), 'rate').value).toBe('—');
  });
  test('公費：已入帳（CONFIRMED／COMPLETED 即 settled）與待確認分開，待確認不併入', () => {
    const items = [
      fin({ type: 'INCOME', amount: 1000, settled: true }),
      fin({ type: 'EXPENSE', amount: '300', settled: true }),
      fin({ type: 'INCOME', amount: 500, settled: false }),
      fin({ type: 'EXPENSE', amount: null, settled: false }),
    ];
    const t = M.financeTotals(items);
    expect(t.settled).toEqual({ income: 1000, expense: 300, net: 700, count: 2 });
    expect(t.pending).toEqual({ income: 500, expense: 0, count: 2 });
    const c = M.summaryCards('FINANCE', items);
    expect(card(c, 'settled').value).toBe('$700');
    expect(card(c, 'settled').subs).toEqual([
      { label: '收入', value: '$1,000' },
      { label: '支出', value: '$300' },
    ]);
    expect(card(c, 'pending').value).toBe('2 筆');
    expect(c.every((x) => x.clickable)).toBe(true);
  });
  test('績效：人數、平均分一位小數、S＋A、C＋D、草稿；沒有資料平均顯示「—」', () => {
    const items = [
      perf({ totalScore: 90, grade: 'A' }),
      perf({ totalScore: '85.55', grade: 'S' }),
      perf({ totalScore: 70, grade: 'C', status: 'DRAFT' }),
      perf({ totalScore: null, grade: 'D', status: 'DRAFT' }),
    ];
    const t = M.perfTotals(items);
    expect(t).toMatchObject({ count: 4, high: 2, low: 2, draft: 2 });
    expect(t.avg).toBe(61.4); // (90+85.55+70+0)/4 = 61.4
    const c = M.summaryCards('PERFORMANCE', items);
    expect(card(c, 'avg').value).toBe('61.4');
    expect(card(c, 'count').clickable).toBe(false);
    expect(card(c, 'avg').clickable).toBe(false);
    expect(card(M.summaryCards('PERFORMANCE', []), 'avg').value).toBe('—');
  });
  test('摘要卡篩選', () => {
    expect(M.matchesCard('TASKS', task({ status: 'Open' }), 'active')).toBe(true);
    expect(M.matchesCard('TASKS', task({ status: '已完成' }), 'active')).toBe(false);
    expect(M.matchesCard('TASKS', task({ isOverdue: true }), 'overdue')).toBe(true);
    expect(M.matchesCard('TASKS', task({}), 'total')).toBe(true);
    expect(M.matchesCard('FINANCE', fin({ settled: true }), 'settled')).toBe(true);
    expect(M.matchesCard('FINANCE', fin({ settled: true }), 'pending')).toBe(false);
    expect(M.matchesCard('PERFORMANCE', perf({ grade: 'S' }), 'high')).toBe(true);
    expect(M.matchesCard('PERFORMANCE', perf({ grade: 'D' }), 'low')).toBe(true);
    expect(M.matchesCard('PERFORMANCE', perf({ status: 'DRAFT' }), 'draft')).toBe(true);
    expect(M.matchesCard('REPORTS', rep({}), null)).toBe(true);
  });
});

describe('欄位定義、匯出表頭與合計', () => {
  const samples = {
    REPORTS: [rep({ imageCount: 3, notes: '好' }), rep({ userName: null, userId: 'u2' })],
    TASKS: [
      task({
        status: 'In Progress',
        urgency: 'urgent',
        progress: 55,
        isOverdue: true,
        ownerName: '甲',
      }),
      task({ isArchived: true }),
    ],
    FINANCE: [
      fin({ settled: true, amount: 5000 }),
      fin({ type: 'EXPENSE', scope: 'PERSONAL', userName: '乙', amount: 300 }),
    ],
    PERFORMANCE: [
      perf({ metrics: { taskCompletionRate: 90 } }),
      perf({ targetUserName: null, grade: 'S' }),
    ],
  };
  test.each(Object.keys(samples))(
    '%s：匯出表頭＝欄位標題，每列長度一致，畫面文字不含壞字',
    (tab) => {
      const cols = M.columnsFor(tab);
      const b = M.buildExport(tab, samples[tab], {
        deptName: '全公司',
        from: 'a',
        to: 'b',
        truncated: false,
        total: 2,
      });
      expect(b.headers).toEqual(cols.map((c) => c.title));
      expect(b.sheetName).toBe(M.TAB_LABEL[tab]);
      for (const r of [...b.rows, ...b.totals]) expect(r).toHaveLength(cols.length);
      expect(b.colWidths).toHaveLength(cols.length);
      for (const s of samples[tab]) {
        for (const c of cols) {
          const t = M.cellText(c, s);
          expect(t).not.toMatch(/undefined|NaN|null|\d{4}-\d{2}-\d{2}T\d{2}:/);
          expect(t).not.toBe('');
        }
      }
    }
  );
  test('列舉值用中文標籤、金額欄匯出數字', () => {
    const b = M.buildExport('TASKS', samples.TASKS, {
      deptName: 'X',
      from: 'a',
      to: 'b',
      truncated: false,
      total: 2,
    });
    const hi = b.headers;
    expect(b.rows[0][hi.indexOf('狀態')]).toBe('進行中');
    expect(b.rows[0][hi.indexOf('優先級')]).toBe('緊急');
    expect(b.rows[0][hi.indexOf('逾期')]).toBe('已逾期');
    const f = M.buildExport('FINANCE', samples.FINANCE, {
      deptName: 'X',
      from: 'a',
      to: 'b',
      truncated: false,
      total: 2,
    });
    expect(f.rows[0][f.headers.indexOf('狀態')]).toBe('已入帳');
    expect(f.rows[0][f.headers.indexOf('金額')]).toBe(5000);
    expect(f.rows[1][f.headers.indexOf('歸屬')]).toBe('個人：乙');
  });
  test('合計列＝摘要（同一份計算）；公費分已入帳與待確認兩列', () => {
    const r = M.buildExport('REPORTS', samples.REPORTS, {
      deptName: 'X',
      from: 'a',
      to: 'b',
      truncated: false,
      total: 2,
    });
    const t = M.reportTotals(samples.REPORTS);
    expect(r.totals).toHaveLength(1);
    expect(r.totals[0][0]).toBe('合計（2 筆）');
    expect(r.totals[0][r.headers.indexOf('姓名')]).toBe(`共 ${t.count} 篇、${t.writers} 人`);
    expect(r.totals[0].slice(3).every((x) => x === '')).toBe(true); // 合計列只放篇數與填寫人數
    // 合計算的是「匯出的那些列」（目前篩選後）：只匯出 1 列就是 1 筆，不是畫面摘要的 2 筆
    const one = M.buildExport('REPORTS', [samples.REPORTS[0]], {
      deptName: 'X',
      from: 'a',
      to: 'b',
      truncated: false,
      total: 2,
    });
    expect(one.totals[0][0]).toBe('合計（1 筆）');
    expect(M.summaryCards('REPORTS', samples.REPORTS).find((x) => x.id === 'count').value).toBe(
      '2 篇'
    );
    const f = M.buildExport('FINANCE', samples.FINANCE, {
      deptName: 'X',
      from: 'a',
      to: 'b',
      truncated: false,
      total: 2,
    });
    expect(f.totals).toHaveLength(2);
    expect(f.totals[0][0]).toBe('已入帳合計（1 筆）');
    expect(f.totals[0][f.headers.indexOf('金額')]).toBe(
      M.financeTotals(samples.FINANCE).settled.net
    );
    expect(f.totals[1][0]).toBe('待確認合計（1 筆）');
    const p = M.buildExport('PERFORMANCE', samples.PERFORMANCE, {
      deptName: 'X',
      from: 'a',
      to: 'b',
      truncated: false,
      total: 2,
    });
    expect(p.totals[0][p.headers.indexOf('總分')]).toBe(M.perfTotals(samples.PERFORMANCE).avg);
  });
  test('檔名、截斷說明、欄寬（中文字算兩格）', () => {
    const b = M.buildExport('REPORTS', samples.REPORTS, {
      deptName: 'A/B:部',
      from: '2026-12-01',
      to: '2026-12-08',
      truncated: true,
      total: 2500,
    });
    expect(b.filename).toBe('A_B_部_工作報表中心_2026-12-01_2026-12-08.xlsx');
    expect(b.truncatedNote).toMatch(/2500/);
    expect(
      M.buildExport('REPORTS', [], {
        deptName: '全公司',
        from: 'a',
        to: 'b',
        truncated: false,
        total: 0,
      }).truncatedNote
    ).toBeNull();
    expect(M.displayWidth('abc')).toBe(3);
    expect(M.displayWidth('中文')).toBe(4);
    for (const w of b.colWidths) expect(w).toBeGreaterThanOrEqual(8);
  });
  test('匯出鈕文字沿用出勤的 exportButtonLabel', () => {
    expect(M.exportButtonLabel(5, false)).toBe('匯出 5 列');
    expect(M.exportButtonLabel(2, true)).toBe('匯出篩選後 2 列');
  });
});

describe('日期、月份、快選', () => {
  test('快選：近 30 天＝今天往前 29 天；其餘沿用出勤', () => {
    expect(M.dcPresetRange('today', NOW)).toEqual({ from: '2026-12-08', to: '2026-12-08' });
    expect(M.dcPresetRange('last7', NOW)).toEqual({ from: '2026-12-02', to: '2026-12-08' });
    expect(M.dcPresetRange('last30', NOW)).toEqual({ from: '2026-11-09', to: '2026-12-08' });
    expect(M.dcPresetRange('month', NOW)).toEqual({ from: '2026-12-01', to: '2026-12-08' });
    expect(M.dcPresetRange('lastMonth', NOW)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(M.DC_PRESETS.map((p) => p.key)).toEqual([
      'today',
      'last7',
      'last30',
      'month',
      'lastMonth',
    ]);
  });
  test('預設區間：今天往前 30 天到今天（31 天）', () => {
    expect(M.defaultRange(NOW)).toEqual({ from: '2026-11-08', to: '2026-12-08' });
  });
  test('區間驗證：起>迄、超過 366 天、格式', () => {
    expect(M.validateRange('2026-12-01', '2026-12-08')).toBeNull();
    expect(M.validateRange('2026-12-09', '2026-12-08')).toMatch(/不能晚於/);
    expect(M.validateRange('2026-01-01', '2027-01-02')).toMatch(/366/);
    expect(M.validateRange('2026-01-01', '2027-01-01')).toBeNull();
    expect(M.validateRange('', '2026-12-08')).toMatch(/完整/);
    expect(M.validateRange('2026-02-30', '2026-03-01')).toMatch(/完整/);
  });
  test('績效月份：本月、上月（跨年）、近三個月、驗證', () => {
    expect(M.monthOf(NOW)).toBe('2026-12');
    expect(M.perfPresetRange('this', NOW)).toEqual({ periodFrom: '2026-12', periodTo: '2026-12' });
    expect(M.perfPresetRange('last', NOW)).toEqual({ periodFrom: '2026-11', periodTo: '2026-11' });
    expect(M.perfPresetRange('last3', NOW)).toEqual({ periodFrom: '2026-10', periodTo: '2026-12' });
    const jan = Date.UTC(2027, 0, 5, 4, 0, 0);
    expect(M.perfPresetRange('last', jan)).toEqual({ periodFrom: '2026-12', periodTo: '2026-12' });
    expect(M.perfPresetRange('last3', jan)).toEqual({ periodFrom: '2026-11', periodTo: '2027-01' });
    expect(M.addMonths('2026-12', 1)).toBe('2027-01');
    expect(M.isValidMonth('2026-12')).toBe(true);
    expect(M.isValidMonth('2026-13')).toBe(false);
    expect(M.isValidMonth('2026-1')).toBe(false);
    expect(M.validateMonths('2026-12', '2026-11')).toMatch(/不能晚於/);
    expect(M.validateMonths('2024-12', '2026-12')).toMatch(/24/);
    expect(M.validateMonths('2025-01', '2026-12')).toBeNull();
    expect(M.validateMonths('', '2026-12')).toMatch(/完整/);
  });
});

describe('各瀏覽器時區下預設區間、快選、月份相同（子行程帶 TZ）', () => {
  const probe = path.join(__dirname, 'helpers', 'datacenter-model-tz-probe.js');
  const run = (tz) =>
    JSON.parse(
      execFileSync(process.execPath, [probe], { env: { ...process.env, TZ: tz }, encoding: 'utf8' })
    );
  const zones = [
    'UTC',
    'Asia/Taipei',
    'America/Los_Angeles',
    'Pacific/Kiritimati',
    'Pacific/Honolulu',
  ];
  const expected = {
    def: { from: '2026-11-08', to: '2026-12-08' },
    presets: [
      { from: '2026-12-08', to: '2026-12-08' },
      { from: '2026-12-02', to: '2026-12-08' },
      { from: '2026-11-09', to: '2026-12-08' },
      { from: '2026-12-01', to: '2026-12-08' },
      { from: '2026-11-01', to: '2026-11-30' },
    ],
    months: [
      { periodFrom: '2026-12', periodTo: '2026-12' },
      { periodFrom: '2026-11', periodTo: '2026-11' },
      { periodFrom: '2026-10', periodTo: '2026-12' },
    ],
    monthOf: '2026-12',
  };
  test.each(zones)('TZ=%s', (tz) => {
    expect(run(tz).results).toEqual(expected);
  });
  test('子行程真的換了時區', () => {
    expect(new Set(zones.map((z) => run(z).tzOffsetMinutes)).size).toBe(zones.length);
  });
});
