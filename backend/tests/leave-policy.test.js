const {
  LEAVE_TYPE_CODES,
  normalizeLeaveType,
  todayTaipei,
  permList,
  reviewScope,
  canReview,
  ownerDepartment,
} = require('../dist/utils/leave-policy');

describe('normalizeLeaveType', () => {
  const zh = {
    病假: 'SICK',
    事假: 'PERSONAL',
    特休: 'ANNUAL',
    年假: 'ANNUAL',
    婚假: 'MARRIAGE',
    喪假: 'BEREAVEMENT',
    產假: 'MATERNITY',
    生理假: 'MENSTRUAL',
  };
  for (const [k, v] of Object.entries(zh)) {
    it(`輸入中文「${k}」→ 回代碼 ${v}`, () => {
      expect(normalizeLeaveType(k)).toBe(v);
    });
  }
  for (const code of [
    'SICK',
    'PERSONAL',
    'ANNUAL',
    'MARRIAGE',
    'BEREAVEMENT',
    'MATERNITY',
    'MENSTRUAL',
  ]) {
    it(`輸入代碼 ${code} → 原樣回傳`, () => {
      expect(normalizeLeaveType(code)).toBe(code);
    });
  }
  it('LEAVE_TYPE_CODES 恰為七個規格代碼', () => {
    expect([...LEAVE_TYPE_CODES].sort()).toEqual([
      'ANNUAL',
      'BEREAVEMENT',
      'MARRIAGE',
      'MATERNITY',
      'MENSTRUAL',
      'PERSONAL',
      'SICK',
    ]);
  });
  it('前後有空白的「特休」→ trim 後仍認得', () => {
    expect(normalizeLeaveType('  特休 ')).toBe('ANNUAL');
  });
  it('不認得的字串 → null', () => {
    expect(normalizeLeaveType('外星假')).toBeNull();
  });
  it('小寫代碼 annual（大小寫不同）→ null（不做大小寫容錯）', () => {
    expect(normalizeLeaveType('annual')).toBeNull();
  });
  it('空字串／全空白 → null', () => {
    expect(normalizeLeaveType('')).toBeNull();
    expect(normalizeLeaveType('   ')).toBeNull();
  });
  it('非字串（undefined／null／數字／物件）→ null', () => {
    expect(normalizeLeaveType(undefined)).toBeNull();
    expect(normalizeLeaveType(null)).toBeNull();
    expect(normalizeLeaveType(5)).toBeNull();
    expect(normalizeLeaveType({})).toBeNull();
  });
  it('原型鏈名稱 toString／constructor → null（不被 Object 原型汙染）', () => {
    expect(normalizeLeaveType('toString')).toBeNull();
    expect(normalizeLeaveType('constructor')).toBeNull();
    expect(normalizeLeaveType('__proto__')).toBeNull();
  });
});

describe('permList', () => {
  it('user 為 undefined／null → []', () => {
    expect(permList(undefined)).toEqual([]);
    expect(permList(null)).toEqual([]);
  });
  it('permissions 為 undefined → []', () => {
    expect(permList({})).toEqual([]);
  });
  it('permissions 為 null → []', () => {
    expect(permList({ permissions: null })).toEqual([]);
  });
  it('permissions 為陣列 → 原陣列內容', () => {
    expect(permList({ permissions: ['APPROVE_LEAVES', 'X'] })).toEqual(['APPROVE_LEAVES', 'X']);
  });
  it('permissions 為 JSON 字串 → 解析成陣列', () => {
    expect(permList({ permissions: '["APPROVE_LEAVES"]' })).toEqual(['APPROVE_LEAVES']);
  });
  it('permissions 為壞字串 → []', () => {
    expect(permList({ permissions: '{not json' })).toEqual([]);
  });
  it('permissions 為合法 JSON 但不是陣列（物件／數字）→ []', () => {
    expect(permList({ permissions: '{"a":1}' })).toEqual([]);
    expect(permList({ permissions: '5' })).toEqual([]);
    expect(permList({ permissions: { a: 1 } })).toEqual([]);
  });
  it('permissions 為空字串 → []', () => {
    expect(permList({ permissions: '' })).toEqual([]);
  });
});

describe('reviewScope', () => {
  const P = ['APPROVE_LEAVES'];
  const cases = [
    ['BOSS', undefined, 'ALL'],
    ['BOSS', P, 'ALL'],
    ['MANAGER', undefined, 'ALL'],
    ['MANAGER', P, 'ALL'],
    ['SUPERVISOR', undefined, 'DEPT'],
    ['SUPERVISOR', [], 'DEPT'],
    ['SUPERVISOR', ['OTHER'], 'DEPT'],
    ['SUPERVISOR', P, 'ALL'],
    ['SUPERVISOR', JSON.stringify(P), 'ALL'],
    ['EMPLOYEE', undefined, 'NONE'],
    ['EMPLOYEE', ['OTHER'], 'NONE'],
    ['EMPLOYEE', P, 'DEPT'],
    ['EMPLOYEE', JSON.stringify(P), 'DEPT'],
    ['EMPLOYEE', '壞掉', 'NONE'],
    ['GUEST', P, 'NONE'],
    [undefined, P, 'NONE'],
  ];
  for (const [role, perms, expected] of cases) {
    it(`角色 ${role} 權限 ${JSON.stringify(perms)} → ${expected}`, () => {
      expect(reviewScope({ role, permissions: perms })).toBe(expected);
    });
  }
  it('user 為 undefined／null → NONE', () => {
    expect(reviewScope(undefined)).toBe('NONE');
    expect(reviewScope(null)).toBe('NONE');
  });
});

describe('canReview', () => {
  const boss = { id: 'b', role: 'BOSS', department: 'M' };
  const mgr = { id: 'm', role: 'MANAGER', department: 'M' };
  const supA = { id: 'sa', role: 'SUPERVISOR', department: 'A' };
  const supAperm = {
    id: 'sp',
    role: 'SUPERVISOR',
    department: 'A',
    permissions: ['APPROVE_LEAVES'],
  };
  const empPermA = { id: 'ep', role: 'EMPLOYEE', department: 'A', permissions: ['APPROVE_LEAVES'] };
  const emp = { id: 'e', role: 'EMPLOYEE', department: 'A' };

  it('scope NONE（一般員工）→ 403 權限不足', () => {
    expect(canReview(emp, 'x', 'A')).toEqual({ ok: false, status: 403, error: '權限不足' });
  });
  it('本人的單且非 BOSS（SUPERVISOR）→ 400 不可審核自己的申請', () => {
    const r = canReview(supA, 'sa', 'A');
    expect(r.ok).toBe(false);
    expect(r.status).toBe(400);
    expect(r.error).toMatch(/不可審核自己的申請/);
  });
  it('本人的單且是 MANAGER → 400', () => {
    expect(canReview(mgr, 'm', 'M').status).toBe(400);
  });
  it('本人的單且是 EMPLOYEE+APPROVE_LEAVES → 400', () => {
    expect(canReview(empPermA, 'ep', 'A').status).toBe(400);
  });
  it('本人的單且是 SUPERVISOR+權限（scope ALL）→ 400', () => {
    expect(canReview(supAperm, 'sp', 'A').status).toBe(400);
  });
  it('BOSS 審自己的單 → ok', () => {
    expect(canReview(boss, 'b', 'M')).toEqual({ ok: true });
  });
  it('MANAGER 審他人任何部門 → ok', () => {
    expect(canReview(mgr, 'x', 'Z')).toEqual({ ok: true });
  });
  it('SUPERVISOR（DEPT）審同部門他人 → ok', () => {
    expect(canReview(supA, 'x', 'A')).toEqual({ ok: true });
  });
  it('SUPERVISOR（DEPT）審他部門 → 403 只能審核自己部門', () => {
    const r = canReview(supA, 'x', 'B');
    expect(r.ok).toBe(false);
    expect(r.status).toBe(403);
    expect(r.error).toMatch(/只能審核自己部門/);
  });
  it('SUPERVISOR+APPROVE_LEAVES（ALL）審他部門 → ok', () => {
    expect(canReview(supAperm, 'x', 'B')).toEqual({ ok: true });
  });
  it('EMPLOYEE+APPROVE_LEAVES（DEPT）審同部門 → ok、他部門 → 403', () => {
    expect(canReview(empPermA, 'x', 'A')).toEqual({ ok: true });
    expect(canReview(empPermA, 'x', 'B').status).toBe(403);
  });
  it('scope NONE 且是本人的單 → 仍先回 403（權限判斷在自審之前）', () => {
    expect(canReview(emp, 'e', 'A').status).toBe(403);
  });
});

describe('todayTaipei（jest fake timers）', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('UTC 15:59:59 → 台北仍是當天', () => {
    jest.setSystemTime(new Date('2026-12-07T15:59:59Z'));
    expect(todayTaipei()).toBe('2026-12-07');
  });
  it('UTC 16:00:00 → 台北已是隔天', () => {
    jest.setSystemTime(new Date('2026-12-07T16:00:00Z'));
    expect(todayTaipei()).toBe('2026-12-08');
  });
  it('UTC 年底 12-31 16:00 → 跨年到隔年 01-01', () => {
    jest.setSystemTime(new Date('2026-12-31T16:00:00Z'));
    expect(todayTaipei()).toBe('2027-01-01');
  });
  it('UTC 00:00 → 台北當天（08:00）', () => {
    jest.setSystemTime(new Date('2026-03-01T00:00:00Z'));
    expect(todayTaipei()).toBe('2026-03-01');
  });
  it('閏年 2028-02-28 UTC 16:00 → 02-29', () => {
    jest.setSystemTime(new Date('2028-02-28T16:00:00Z'));
    expect(todayTaipei()).toBe('2028-02-29');
  });
  it('回傳格式為 YYYY-MM-DD', () => {
    expect(todayTaipei()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('ownerDepartment', () => {
  const mkDb = (impl) => ({ get: impl });
  it('users 有部門 → 回該部門', async () => {
    expect(
      await ownerDepartment(
        mkDb(async () => ({ department: 'B' })),
        'u',
        'A'
      )
    ).toBe('B');
  });
  it('users.department 為空字串 → 退回 fallback', async () => {
    expect(
      await ownerDepartment(
        mkDb(async () => ({ department: '' })),
        'u',
        'A'
      )
    ).toBe('A');
  });
  it('使用者不存在 → 退回 fallback', async () => {
    expect(
      await ownerDepartment(
        mkDb(async () => undefined),
        'u',
        'A'
      )
    ).toBe('A');
  });
  it('查詢丟例外 → 退回 fallback', async () => {
    expect(
      await ownerDepartment(
        mkDb(async () => {
          throw new Error('boom');
        }),
        'u',
        'A'
      )
    ).toBe('A');
  });
});
