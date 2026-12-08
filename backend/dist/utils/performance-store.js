"use strict";
// 績效考核的資料庫讀寫（計畫 3.1）。
//
// 寫入一律同步：database-v2.js 的 runAsync／logAction 不等待、寫入出錯會變成沒人接的 rejection，
// 而 index.js 對 unhandledRejection 會 process.exit(1)。所以這裡取 better-sqlite3 原生連線，
// 用 prepare().run() 寫，讀寫整段放在一個同步交易裡（中間不得有 await），錯誤同步拋出、由路由 try/catch。
// 禁止用 db.logAction、runAsync。
//
// 去重規則（全案一致）：同一（target_user_id、period）有多列時，只認 updated_at 最新的一列
// （同時間取 rowid 最大）；其餘列不刪、不回傳、不計入任何數字。

const { canViewReview, canWriteReview, computeScore } = require('./performance-policy');
const scope = require('./datacenter-scope');

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_RANGE_MONTHS = 24;

const getRawDb = scope.getRawDb;

// 稽核：寫進 system_logs。失敗只記 log，不影響主要操作、不拋出。
function audit(db, actor, action, details, level = 'INFO') {
  try {
    const raw = getRawDb(db);
    const id = `log-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
    raw
      .prepare(
        'INSERT INTO system_logs (id, timestamp, user_id, user_name, action, details, level) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        id,
        new Date().toISOString(),
        (actor && actor.id) || 'system',
        (actor && actor.name) || 'system',
        action,
        JSON.stringify(details === undefined ? {} : details),
        level
      );
    return true;
  } catch (err) {
    console.error('[Performance] audit write failed:', action, err && err.message);
    return false;
  }
}

// 資料列 → 前端用的駝峰形狀（與舊 GET 完全一致）
function mapRow(r) {
  return {
    id: r.id,
    targetUserId: r.target_user_id,
    period: r.period,
    reviewerId: r.reviewer_id,
    updatedAt: r.updated_at,
    metrics: {
      taskCompletionRate: r.task_completion_rate || 0,
      sopCompletionRate: r.sop_completion_rate || 0,
      attendanceRate: r.attendance_rate || 0,
    },
    ratingWorkAttitude: r.rating_work_attitude || 0,
    ratingProfessionalism: r.rating_professionalism || 0,
    ratingTeamwork: r.rating_teamwork || 0,
    managerComment: r.manager_comment || '',
    totalScore: r.total_score || 0,
    grade: r.grade || 'C',
    status: r.status || 'DRAFT',
  };
}

// 排序：updated_at 新到舊（julianday 解析不出來的排最後），同時間 rowid 大的在前
const ORDER = 'ORDER BY julianday(updated_at) DESC, rowid DESC';

// 同一（對象、月份）只留第一列（已依 ORDER 排序）
function dedupe(rows) {
  const seen = new Set();
  const out = [];
  for (const r of rows) {
    const key = `${r.target_user_id}\u0000${r.period}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

function latestFor(raw, targetUserId, period) {
  return (
    raw
      .prepare(
        `SELECT * FROM performance_reviews WHERE target_user_id = ? AND period = ? ${ORDER} LIMIT 1`
      )
      .get(targetUserId, period) || null
  );
}

function usersMap(raw) {
  const m = new Map();
  for (const u of raw.prepare('SELECT * FROM users').all()) m.set(u.id, u);
  return m;
}

// GET /reviews：先去重，再用 canViewReview 過濾
function listVisible(db, viewer, { period, userId } = {}) {
  const raw = getRawDb(db);
  let sql = 'SELECT * FROM performance_reviews WHERE 1=1';
  const params = [];
  if (period) {
    sql += ' AND period = ?';
    params.push(period);
  }
  if (userId) {
    sql += ' AND target_user_id = ?';
    params.push(userId);
  }
  sql += ` ${ORDER}`;
  const users = usersMap(raw);
  return dedupe(raw.prepare(sql).all(...params))
    .filter((r) => canViewReview(viewer, users.get(r.target_user_id) || null, r))
    .map(mapRow);
}

function monthsInclusive(from, to) {
  const [fy, fm] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  return (ty - fy) * 12 + (tm - fm) + 1;
}

// 驗證 periodFrom／periodTo；錯誤回 { error }，正確回 { from, to }
function parsePeriodRange(periodFrom, periodTo) {
  if (!PERIOD_RE.test(String(periodFrom || '')) || !PERIOD_RE.test(String(periodTo || ''))) {
    return { error: '月份格式必須是 YYYY-MM' };
  }
  if (periodFrom > periodTo) return { error: '起始月份不能晚於結束月份' };
  if (monthsInclusive(periodFrom, periodTo) > MAX_RANGE_MONTHS) {
    return { error: `月份區間最長 ${MAX_RANGE_MONTHS} 個月` };
  }
  return { from: periodFrom, to: periodTo };
}

// GET /reviews/range：SQL 取月份區間內全部列 → JS 去重 → JS 套部門與 canViewReview
// → total 是過濾後的列數 → 取前 rangeCap 筆
function listRange(db, viewer, { periodFrom, periodTo, department }) {
  const raw = getRawDb(db);
  const rows = dedupe(
    raw
      .prepare(`SELECT * FROM performance_reviews WHERE period >= ? AND period <= ? ${ORDER}`)
      .all(periodFrom, periodTo)
  );
  const users = usersMap(raw);
  const depts = scope.loadDepartments(raw);
  const deptName = new Map(depts.map((d) => [d.id, d.name]));
  const sc = scope.resolveScope(viewer, department, depts);
  const filtered = rows.filter((r) => {
    const target = users.get(r.target_user_id) || null;
    return scope.userInScope(sc, viewer, target) && canViewReview(viewer, target, r);
  });
  const cap = scope.config.rangeCap;
  const items = filtered.slice(0, cap).map((r) => {
    const target = users.get(r.target_user_id) || null;
    const reviewer = r.reviewer_id ? users.get(r.reviewer_id) : null;
    return {
      ...mapRow(r),
      targetUserName: target ? target.name : null,
      targetDepartmentId: target ? target.department : null,
      targetDepartmentName: target ? deptName.get(target.department) || null : null,
      targetIsActive: target ? target.is_active !== 0 && target.is_active !== false : false,
      reviewerName: reviewer ? reviewer.name : null,
    };
  });
  return { items, total: filtered.length, truncated: filtered.length > items.length };
}

const isNil = (v) => v === undefined || v === null;
const inRange = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

// 驗證請求本體；回 { error } 或 { value }
function validateBody(body) {
  const b = body && typeof body === 'object' ? body : {};
  if (typeof b.targetUserId !== 'string' || !b.targetUserId) {
    return { error: '請指定評核對象' };
  }
  if (typeof b.period !== 'string' || !PERIOD_RE.test(b.period)) {
    return { error: '考核月份格式必須是 YYYY-MM' };
  }
  if (!isNil(b.status) && b.status !== 'DRAFT' && b.status !== 'PUBLISHED') {
    return { error: '狀態只能是 DRAFT 或 PUBLISHED' };
  }
  const m = b.metrics && typeof b.metrics === 'object' ? b.metrics : {};
  for (const v of [m.taskCompletionRate, m.sopCompletionRate, m.attendanceRate]) {
    if (!isNil(v) && !inRange(v, 0, 100)) return { error: '完成率必須在 0-100 之間' };
  }
  for (const v of [b.ratingWorkAttitude, b.ratingProfessionalism, b.ratingTeamwork]) {
    if (!isNil(v) && !inRange(v, 0, 5)) return { error: '評分項目必須在 0-5 之間' };
  }
  if (!isNil(b.managerComment)) {
    if (typeof b.managerComment !== 'string') return { error: '評語必須是文字' };
    if (b.managerComment.length > 2000) return { error: '評語最長 2000 字' };
  }
  return {
    value: {
      targetUserId: b.targetUserId,
      period: b.period,
      status: isNil(b.status) ? null : b.status,
      taskCompletionRate: m.taskCompletionRate || 0,
      sopCompletionRate: m.sopCompletionRate || 0,
      attendanceRate: m.attendanceRate || 0,
      ratingWorkAttitude: b.ratingWorkAttitude || 0,
      ratingProfessionalism: b.ratingProfessionalism || 0,
      ratingTeamwork: b.ratingTeamwork || 0,
      managerComment: isNil(b.managerComment) ? '' : b.managerComment,
    },
  };
}

// POST /reviews 的核心。回 { ok:true, review } 或 { ok:false, status, error }。
// 請求帶的 id 一律忽略：existing 永遠是（對象、月份）最新的一列，找不到就新增。
// 第二步到寫入整段在同一個同步交易裡，中間沒有 await。
function saveReview(db, viewer, body) {
  const v = validateBody(body);
  if (v.error) return { ok: false, status: 400, error: v.error };
  const val = v.value;
  const raw = getRawDb(db);

  const tx = raw.transaction(() => {
    const target = raw.prepare('SELECT * FROM users WHERE id = ?').get(val.targetUserId) || null;
    const existing = latestFor(raw, val.targetUserId, val.period);
    const existingReviewer =
      existing && existing.reviewer_id
        ? raw.prepare('SELECT * FROM users WHERE id = ?').get(existing.reviewer_id) || null
        : null;
    const nextStatus = val.status || (existing ? existing.status || 'DRAFT' : 'DRAFT');

    const perm = canWriteReview(viewer, target, existing, { existingReviewer, nextStatus });
    if (!perm.ok) return { ok: false, status: 403, error: perm.reason };

    const { totalScore, grade } = computeScore(val);
    const now = new Date().toISOString();
    let id;
    if (existing) {
      id = existing.id;
      raw
        .prepare(
          `UPDATE performance_reviews SET
             reviewer_id = ?, updated_at = ?,
             task_completion_rate = ?, sop_completion_rate = ?, attendance_rate = ?,
             rating_work_attitude = ?, rating_professionalism = ?, rating_teamwork = ?,
             manager_comment = ?, total_score = ?, grade = ?, status = ?
           WHERE id = ?`
        )
        .run(
          viewer.id,
          now,
          val.taskCompletionRate,
          val.sopCompletionRate,
          val.attendanceRate,
          val.ratingWorkAttitude,
          val.ratingProfessionalism,
          val.ratingTeamwork,
          val.managerComment,
          totalScore,
          grade,
          nextStatus,
          id
        );
    } else {
      id = `perf-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
      raw
        .prepare(
          `INSERT INTO performance_reviews (
             id, target_user_id, period, reviewer_id, updated_at,
             task_completion_rate, sop_completion_rate, attendance_rate,
             rating_work_attitude, rating_professionalism, rating_teamwork,
             manager_comment, total_score, grade, status
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          val.targetUserId,
          val.period,
          viewer.id,
          now,
          val.taskCompletionRate,
          val.sopCompletionRate,
          val.attendanceRate,
          val.ratingWorkAttitude,
          val.ratingProfessionalism,
          val.ratingTeamwork,
          val.managerComment,
          totalScore,
          grade,
          nextStatus
        );
    }
    const saved = raw.prepare('SELECT * FROM performance_reviews WHERE id = ?').get(id);
    return {
      ok: true,
      review: mapRow(saved),
      audit: {
        target: val.targetUserId,
        period: val.period,
        mode: existing ? 'update' : 'create',
        statusBefore: existing ? existing.status || 'DRAFT' : null,
        statusAfter: nextStatus,
        scoreBefore: existing ? existing.total_score || 0 : null,
        scoreAfter: totalScore,
      },
    };
  });

  const result = tx();
  if (result.ok) {
    audit(db, viewer, 'PERFORMANCE_REVIEW_SAVE', result.audit);
    delete result.audit;
  }
  return result;
}

module.exports = {
  PERIOD_RE,
  audit,
  mapRow,
  dedupe,
  latestFor,
  listVisible,
  parsePeriodRange,
  listRange,
  validateBody,
  saveReview,
};
