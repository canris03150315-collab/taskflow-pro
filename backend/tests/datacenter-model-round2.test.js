/**
 * 修正輪二：欄位順序（識別欄在前）、sticky、公費金額帶正負號、逾期欄不混入狀態、
 * 放寬條件（widenPlan 只放寬、夠寬就回 null）、匯出鈕文字、範圍說明。
 */
const path = require('path');
const { loadTs } = require('./helpers/loadTs');

const M = loadTs(
  path.join(__dirname, '..', '..', 'components', 'datacenter', 'dataCenterModel.ts')
);
// 台灣 2026-12-08 12:00
const NOW = Date.UTC(2026, 11, 8, 4, 0, 0);

const keys = (cols) => cols.map((c) => c.key);

describe('欄位順序與固定欄', () => {
  test('績效：月份、姓名、部門、總分、評級、狀態在最前面', () => {
    expect(keys(M.PERF_COLUMNS).slice(0, 6)).toEqual([
      'period',
      'name',
      'dept',
      'score',
      'grade',
      'status',
    ]);
    expect(M.PERF_COLUMNS.find((c) => c.sticky).key).toBe('name');
  });
  test('任務：建立日、標題、負責人、狀態、進度、期限、逾期在最前面', () => {
    expect(keys(M.TASK_COLUMNS).slice(0, 7)).toEqual([
      'date',
      'title',
      'owner',
      'status',
      'progress',
      'deadline',
      'overdue',
    ]);
    expect(M.TASK_COLUMNS.find((c) => c.sticky).key).toBe('title');
  });
  test('工作日誌：附圖在備註之前', () => {
    const k = keys(M.REPORT_COLUMNS);
    expect(k.indexOf('images')).toBeLessThan(k.indexOf('notes'));
    expect(M.REPORT_COLUMNS.find((c) => c.sticky).key).toBe('name');
  });
});

describe('公費金額與逾期欄', () => {
  const amount = M.FINANCE_COLUMNS.find((c) => c.key === 'amount');
  test('支出為負、收入為正，顯示都帶符號', () => {
    expect(amount.get({ type: 'EXPENSE', amount: 800 })).toBe(-800);
    expect(amount.get({ type: 'INCOME', amount: 800 })).toBe(800);
    expect(amount.fmt(-800)).toBe('-$800');
    expect(amount.fmt(800)).toBe('$800');
  });
  const overdue = M.TASK_COLUMNS.find((c) => c.key === 'overdue');
  test('逾期欄只會是「已逾期」或破折號，不出現「已完成」', () => {
    expect(overdue.get({ isOverdue: true, status: '已完成' })).toBe('已逾期');
    expect(overdue.get({ isOverdue: false, status: '已完成' })).toBe(M.DASH);
  });
});

describe('widenPlan：只放寬、夠寬就不給', () => {
  const cur = (from, to) => ({ from, to, periodFrom: '2026-12', periodTo: '2026-12' });
  test('少於 30 天 → 近 30 天', () => {
    const p = M.widenPlan('TASKS', cur('2026-12-08', '2026-12-08'), NOW);
    expect(p.label).toBe('改看近 30 天');
  });
  test('已是 31 天 → 近 90 天，範圍比原來大', () => {
    const p = M.widenPlan('FINANCE', cur('2026-11-08', '2026-12-08'), NOW);
    expect(p.label).toBe('改看近 90 天');
    expect(p.range).toEqual({ from: '2026-09-10', to: '2026-12-08' });
  });
  test('已 90 天以上 → null', () => {
    expect(M.widenPlan('REPORTS', cur('2026-01-01', '2026-12-08'), NOW)).toBeNull();
  });
  test('績效：1 個月 → 近三個月；3 個月 → 近 12 個月；12 個月 → null', () => {
    const c = (a, b) => ({ from: '', to: '', periodFrom: a, periodTo: b });
    expect(M.widenPlan('PERFORMANCE', c('2026-12', '2026-12'), NOW).label).toBe('改看近三個月');
    const p = M.widenPlan('PERFORMANCE', c('2026-10', '2026-12'), NOW);
    expect(p.label).toBe('改看近 12 個月');
    expect(p.range).toEqual({ periodFrom: '2026-01', periodTo: '2026-12' });
    expect(M.widenPlan('PERFORMANCE', c('2026-01', '2026-12'), NOW)).toBeNull();
  });
});

describe('匯出鈕文字與範圍說明', () => {
  test('dcExportLabel', () => {
    expect(M.dcExportLabel(12, false)).toBe('匯出 12 筆');
    expect(M.dcExportLabel(3, true)).toBe('匯出篩選後 3 筆');
  });
  test('rangeText：起迄相同只寫一個', () => {
    expect(M.rangeText('2026-12-08', '2026-12-08')).toBe('2026-12-08');
    expect(M.rangeText('2026-12-01', '2026-12-08')).toBe('2026-12-01 到 2026-12-08');
  });
});
