/**
 * 績效權限與評分純函式（計畫 3.1）。不碰資料庫。
 */
const { canViewReview, canWriteReview, computeScore } = require('../dist/utils/performance-policy');

const user = (id, role, department, extra = {}) => ({
  id,
  role,
  department,
  is_active: 1,
  ...extra,
});
const boss = user('boss', 'BOSS', 'M');
const mgr = user('mgr', 'MANAGER', 'M');
const supA = user('supA', 'SUPERVISOR', 'A');
const supA2 = user('supA2', 'SUPERVISOR', 'A');
const supB = user('supB', 'SUPERVISOR', 'B');
const empA = user('empA', 'EMPLOYEE', 'A');
const empB = user('empB', 'EMPLOYEE', 'B');
const pub = { status: 'PUBLISHED', target_user_id: 'x' };
const draft = { status: 'DRAFT', target_user_id: 'x' };

describe('canViewReview', () => {
  test('BOSS／MANAGER 全部都能看，含對象已不存在的列', () => {
    for (const v of [boss, mgr]) {
      expect(canViewReview(v, empA, draft)).toBe(true);
      expect(canViewReview(v, supA, pub)).toBe(true);
      expect(canViewReview(v, null, draft)).toBe(true);
    }
  });
  test('SUPERVISOR 只看同部門的一般員工（不含同部門主管、不含他部門）', () => {
    expect(canViewReview(supA, empA, draft)).toBe(true);
    expect(canViewReview(supA, empB, draft)).toBe(false);
    expect(canViewReview(supA, supA2, draft)).toBe(false);
    expect(canViewReview(supA, null, draft)).toBe(false);
  });
  test('任何角色看自己：只有已發布', () => {
    expect(canViewReview(empA, empA, pub)).toBe(true);
    expect(canViewReview(empA, empA, draft)).toBe(false);
    expect(canViewReview(supA, supA, pub)).toBe(true);
    expect(canViewReview(supA, supA, draft)).toBe(false);
  });
  test('員工看不到別人的', () => {
    expect(canViewReview(empA, empB, pub)).toBe(false);
    expect(canViewReview(empA, supA, pub)).toBe(false);
  });
});

describe('canWriteReview', () => {
  const ok = (...a) => canWriteReview(...a).ok;
  test('對象不存在或已停用：誰都不可', () => {
    expect(ok(boss, null, null)).toBe(false);
    expect(ok(boss, { ...empA, is_active: 0 }, null)).toBe(false);
    expect(ok(mgr, { ...empA, is_active: 0 }, null)).toBe(false);
    expect(canWriteReview(boss, null, null).reason).toMatch(/對象/);
  });
  test('寫自己：只有 BOSS', () => {
    expect(ok(boss, boss, null)).toBe(true);
    expect(ok(mgr, mgr, null)).toBe(false);
    expect(ok(supA, supA, null)).toBe(false);
    expect(ok(empA, empA, null)).toBe(false);
  });
  test('BOSS 可寫任何人', () => {
    for (const t of [mgr, supA, empB]) expect(ok(boss, t, null)).toBe(true);
  });
  test('MANAGER 可寫一般人，但不能寫老闆', () => {
    expect(ok(mgr, supA, null)).toBe(true);
    expect(ok(mgr, empB, null)).toBe(true);
    expect(ok(mgr, boss, null)).toBe(false);
  });
  test('SUPERVISOR 只能寫同部門一般員工；不能寫同部門主管、他部門、經理、老闆', () => {
    expect(ok(supA, empA, null)).toBe(true);
    expect(ok(supA, supA2, null)).toBe(false);
    expect(ok(supA, empB, null)).toBe(false);
    expect(ok(supA, mgr, null)).toBe(false);
    expect(ok(supA, boss, null)).toBe(false);
    expect(canWriteReview(supA, supA2, null).reason).toBe('主管只能評核本部門的一般員工');
  });
  test('EMPLOYEE 不可', () => {
    expect(ok(empA, empB, null)).toBe(false);
    expect(ok(empA, empA, null)).toBe(false);
  });
  test('主管不能蓋掉上級（老闆或經理）寫的考核；評核人查不到也視為上級', () => {
    const ex = { ...pub, reviewer_id: 'boss' };
    expect(ok(supA, empA, ex, { existingReviewer: boss })).toBe(false);
    expect(ok(supA, empA, ex, { existingReviewer: mgr })).toBe(false);
    expect(ok(supA, empA, ex, { existingReviewer: null })).toBe(false);
    expect(ok(supA, empA, ex, { existingReviewer: supA })).toBe(true);
    expect(ok(supA, empA, ex, { existingReviewer: supA2 })).toBe(true);
    // 老闆自己、經理不受這條限制
    expect(ok(boss, empA, ex, { existingReviewer: mgr })).toBe(true);
    expect(ok(mgr, empA, ex, { existingReviewer: boss })).toBe(true);
  });
  test('reviewer_id 是 NULL 或空字串的舊考核不算上級寫的，主管可以改；有值但查不到人才視為上級', () => {
    for (const rid of [null, '']) {
      expect(ok(supA, empA, { ...pub, reviewer_id: rid }, { existingReviewer: null })).toBe(true);
    }
    expect(
      ok(supA, empA, { ...pub, reviewer_id: 'deleted-user' }, { existingReviewer: null })
    ).toBe(false);
  });
  test('已發布改回草稿：只有 BOSS、MANAGER', () => {
    const ex = { status: 'PUBLISHED', reviewer_id: 'supA' };
    const c = { existingReviewer: supA, nextStatus: 'DRAFT' };
    expect(ok(supA, empA, ex, c)).toBe(false);
    expect(ok(boss, empA, ex, c)).toBe(true);
    expect(ok(mgr, empA, ex, c)).toBe(true);
    // 已發布→已發布、草稿→草稿，主管照常
    expect(ok(supA, empA, ex, { ...c, nextStatus: 'PUBLISHED' })).toBe(true);
    expect(ok(supA, empA, { ...ex, status: 'DRAFT' }, c)).toBe(true);
  });
});

describe('computeScore', () => {
  const s = (a, b, c, x, y, z) =>
    computeScore({
      taskCompletionRate: a,
      sopCompletionRate: b,
      attendanceRate: c,
      ratingWorkAttitude: x,
      ratingProfessionalism: y,
      ratingTeamwork: z,
    });
  test('滿分是 100、S', () => {
    expect(s(100, 100, 100, 5, 5, 5)).toEqual({ totalScore: 100, grade: 'S' });
  });
  test('公式：三項比率平均 x0.6 加 三項評分總和/15 x100 x0.4，四捨五入', () => {
    expect(s(100, 100, 100, 3, 3, 3)).toEqual({ totalScore: 84, grade: 'B' });
    expect(s(100, 100, 100, 4, 4, 4)).toEqual({ totalScore: 92, grade: 'A' });
    expect(s(90, 60, 30, 5, 5, 5)).toEqual({ totalScore: 76, grade: 'B' }); // 36+40
  });
  test('等級門檻 95 / 85 / 75 / 60', () => {
    expect(s(100, 100, 100, 5, 4, 4).grade).toBe('S'); // 94.67 四捨五入 95
    expect(s(100, 100, 100, 5, 4, 3)).toEqual({ totalScore: 92, grade: 'A' });
    expect(s(100, 100, 100, 5, 3, 2)).toEqual({ totalScore: 87, grade: 'A' });
    expect(s(100, 100, 100, 2, 2, 2).grade).toBe('B'); // 76
    expect(s(100, 100, 100, 0, 0, 0)).toEqual({ totalScore: 60, grade: 'C' });
    expect(s(90, 90, 90, 0, 0, 0)).toEqual({ totalScore: 54, grade: 'D' });
    expect(s(0, 0, 0, 0, 0, 0)).toEqual({ totalScore: 0, grade: 'D' });
  });
  test('缺值與非數字當 0', () => {
    expect(computeScore({})).toEqual({ totalScore: 0, grade: 'D' });
    expect(s(null, undefined, 'abc', 5, 5, 5).totalScore).toBe(40);
  });
});
