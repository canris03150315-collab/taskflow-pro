"use strict";
// 績效考核的權限與評分（計畫 3.1）：純函式，不碰資料庫，方便測試。
//
// viewer／target 都是 users 的列（至少有 id、role、department；target 可有 is_active）。
// 「部門」一律指使用者目前的部門。

const isTop = (u) => !!u && (u.role === 'BOSS' || u.role === 'MANAGER');
// 同部門：兩邊都要是「非空」且相等。部門是空字串或 null 的人不算跟任何人同部門（與 SQL 的 = ? 一致）
const sameDept = (a, b) => typeof a === 'string' && a !== '' && a === b;

// 看得到這一列考核嗎？
//  - BOSS、MANAGER：全部（含對象已不存在的列）
//  - SUPERVISOR：同部門的一般員工
//  - 任何角色：自己的、且已發布
function canViewReview(viewer, target, review) {
  if (!viewer) return false;
  if (isTop(viewer)) return true;
  if (target && target.id === viewer.id && review && review.status === 'PUBLISHED') return true;
  if (
    viewer.role === 'SUPERVISOR' &&
    target &&
    sameDept(target.department, viewer.department) &&
    target.role === 'EMPLOYEE'
  ) {
    return true;
  }
  return false;
}

const NO = (reason) => ({ ok: false, reason });

// 能寫（新增或更新）這個人的考核嗎？回 { ok, reason? }。
//  existing：同一（對象、月份）最新的一列，沒有就 null。
//  ctx.existingReviewer：existing 的評核人（users 的列）；existing 的 reviewer_id 有值但查不到該評核人時視為上級（reviewer_id 為空的舊考核不受此限）。
//  ctx.nextStatus：這次要寫入的狀態（用來擋「已發布改回草稿」）。
function canWriteReview(viewer, target, existing, ctx = {}) {
  if (!viewer) return NO('請先登入');
  // 員工一律先回同一句：不能用回應文字探測某個使用者 id 存不存在、有沒有停用
  if (viewer.role === 'EMPLOYEE') return NO('你沒有評核權限');
  if (!target || target.is_active === 0 || target.is_active === false) {
    return NO('找不到評核對象，或該員工已停用');
  }
  if (target.id === viewer.id) {
    if (viewer.role !== 'BOSS') return NO('不能評核自己');
  } else if (viewer.role === 'BOSS') {
    // 老闆：可以
  } else if (viewer.role === 'MANAGER') {
    if (target.role === 'BOSS') return NO('經理不能評核老闆');
  } else if (viewer.role === 'SUPERVISOR') {
    if (!sameDept(target.department, viewer.department) || target.role !== 'EMPLOYEE') {
      return NO('主管只能評核本部門的一般員工');
    }
    // reviewer_id 是 NULL 或空字串的舊考核不算上級寫的；有值但該使用者已不存在才視為上級
    if (existing && existing.reviewer_id) {
      const reviewer = ctx.existingReviewer;
      if (!reviewer || reviewer.role === 'BOSS' || reviewer.role === 'MANAGER') {
        return NO('這份考核由上級評核，主管不能修改');
      }
    }
  } else {
    return NO('你沒有評核權限');
  }
  if (
    existing &&
    existing.status === 'PUBLISHED' &&
    ctx.nextStatus === 'DRAFT' &&
    !isTop(viewer)
  ) {
    return NO('已發布的考核只有老闆或經理能改回草稿');
  }
  return { ok: true };
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

// 總分與評級（公式逐字照 components/PerformanceView.tsx 原本的算法）
function computeScore(input) {
  const i = input || {};
  const metricsScore =
    ((num(i.taskCompletionRate) + num(i.sopCompletionRate) + num(i.attendanceRate)) / 3) * 0.6;
  const managerScore =
    ((num(i.ratingWorkAttitude) + num(i.ratingProfessionalism) + num(i.ratingTeamwork)) / 15) *
    100 *
    0.4;
  const totalScore = Math.round(metricsScore + managerScore);
  let grade = 'D';
  if (totalScore >= 95) grade = 'S';
  else if (totalScore >= 85) grade = 'A';
  else if (totalScore >= 75) grade = 'B';
  else if (totalScore >= 60) grade = 'C';
  return { totalScore, grade };
}

module.exports = { canViewReview, canWriteReview, computeScore };
