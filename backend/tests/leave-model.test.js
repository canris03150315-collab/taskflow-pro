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
