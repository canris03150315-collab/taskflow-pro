"use strict";
// 數據中心的三支區間查詢（計畫 3.2）：工作日誌、任務、公費。全部「只讀」。
//
// 回應一律 { items, total, truncated }（任務另帶 unparsedCount）：
//  - total 用同條件的 COUNT(*)；items 取最新的 rangeCap（預設 2000）筆；truncated = total > items.length
//  - 欄位用駝峰，姓名與部門由後端直接帶出（員工打 /users 會 403，前端查不到人）
// 時間比較：reports／tasks 用 julianday()（Z、+08:00、空格沒有時區＝UTC 都正確）；
// finance_records.date 是營業日字串，直接比字串。

const scope = require('./datacenter-scope');
const { parseBizRange, bizDateOfStamp, bizDateOfDeadline, todayTaipei } = require('./biz-range');

const isTop = (u) => u.role === 'BOSS' || u.role === 'MANAGER';
const placeholders = (n) => new Array(n).fill('?').join(',');

// ── 工作日誌（數據中心的「工作報表」分頁；舊報表功能 2026-06-02 已移除）──────────
// work_logs.date 是營業日字串（YYYY-MM-DD），直接比字串。可見範圍沿用 GET /api/work-logs 的規則，
// 只多一點：BOSS／MANAGER 指定部門時含子部門。parseImages 由 routes/work-logs.js 傳入（沿用該檔既有的解析）。

function queryWorkLogsRange(db, viewer, q, parseImages) {
  const r = parseBizRange(q.from, q.to);
  const raw = scope.getRawDb(db);
  const depts = scope.loadDepartments(raw);
  const deptName = new Map(depts.map((d) => [d.id, d.name]));

  const conds = [];
  const params = [];
  if (isTop(viewer)) {
    const sc = scope.resolveScope(viewer, q.department, depts);
    if (sc.kind === 'depts') {
      const ids = [...sc.deptIds];
      conds.push(`wl.department_id IN (${placeholders(ids.length)})`);
      params.push(...ids);
    }
  } else if (viewer.role === 'SUPERVISOR') {
    // 部門為空值的主管看不到任何列（不把兩個空值當同部門）
    conds.push(viewer.department ? 'wl.department_id = ?' : '0');
    if (viewer.department) params.push(viewer.department);
  } else {
    conds.push('wl.user_id = ?');
    params.push(viewer.id);
  }
  const visSql = conds.length ? ` AND ${conds.join(' AND ')}` : '';
  const where = `WHERE wl.date >= ? AND wl.date <= ?${visSql}`;
  const all = [r.from, r.to, ...params];

  const total = raw.prepare(`SELECT COUNT(*) AS n FROM work_logs wl ${where}`).get(...all).n;
  const rows = raw
    .prepare(
      `SELECT wl.* FROM work_logs wl ${where} ORDER BY wl.date DESC, wl.created_at DESC, wl.rowid DESC LIMIT ?`
    )
    .all(...all, scope.config.rangeCap);

  const users = scope.usersMap(raw);
  const items = rows.map((row) => {
    const u = users.get(row.user_id) || null;
    const im = parseImages(row.images);
    return {
      id: row.id,
      userId: row.user_id,
      userName: u ? u.name : null,
      userIsActive: u ? u.is_active !== 0 && u.is_active !== false : false,
      departmentId: row.department_id,
      departmentName: deptName.get(row.department_id) || null,
      date: row.date,
      todayTasks: row.today_tasks || '',
      tomorrowTasks: row.tomorrow_tasks || '',
      notes: row.notes || '',
      imageCount: im.today.length + im.tomorrow.length + im.notes.length,
      createdAt: row.created_at,
      updatedAt: row.updated_at || null,
    };
  });
  return { items, total, truncated: total > items.length };
}

// ── 任務 ───────────────────────────────────────────────

const TASK_DONE = new Set(['已完成', 'Completed', '已取消', 'Cancelled']);

function queryTasksRange(db, viewer, q) {
  const r = parseBizRange(q.from, q.to);
  const raw = scope.getRawDb(db);
  const depts = scope.loadDepartments(raw);
  const deptName = new Map(depts.map((d) => [d.id, d.name]));

  // 可見範圍條件（不含日期）
  const conds = [];
  const params = [];
  if (isTop(viewer)) {
    const sc = scope.resolveScope(viewer, q.department, depts);
    if (sc.kind === 'depts') {
      const ids = [...sc.deptIds];
      const ph = placeholders(ids.length);
      const people = `(SELECT id FROM users WHERE department IN (${ph}))`;
      conds.push(
        `(t.assigned_to_user_id IN ${people} OR t.accepted_by_user_id IN ${people}` +
          ` OR t.target_department IN (${ph}) OR t.assigned_to_department IN (${ph}))`
      );
      params.push(...ids, ...ids, ...ids, ...ids);
    }
    // kind === 'all'：不加任何條件（沒指派的任務也會出現）
  } else {
    // 主管、員工：逐字沿用任務列表的可見範圍，不放寬也不收緊
    const vis = scope.taskVisibilityClause(viewer);
    if (vis.sql) {
      conds.push(vis.sql);
      params.push(...vis.params);
    }
  }
  const visSql = conds.length ? ` AND ${conds.join(' AND ')}` : '';

  const dateSql =
    'julianday(t.created_at) >= julianday(?) AND julianday(t.created_at) < julianday(?)';
  const where = `WHERE ${dateSql}${visSql}`;
  const all = [r.fromUtc, r.toUtcExclusive, ...params];

  const total = raw.prepare(`SELECT COUNT(*) AS n FROM tasks t ${where}`).get(...all).n;
  const rows = raw
    .prepare(
      `SELECT t.* FROM tasks t ${where} ORDER BY julianday(t.created_at) DESC, t.rowid DESC LIMIT ?`
    )
    .all(...all, scope.config.rangeCap);
  const unparsedCount = raw
    .prepare(`SELECT COUNT(*) AS n FROM tasks t WHERE julianday(t.created_at) IS NULL${visSql}`)
    .get(...params).n;

  const users = scope.usersMap(raw);
  const today = todayTaipei();
  // 不載入 timeline（不逐筆查詢）
  const items = rows.map((t) => {
    const assignee = t.assigned_to_user_id ? users.get(t.assigned_to_user_id) || null : null;
    const acceptor = t.accepted_by_user_id ? users.get(t.accepted_by_user_id) || null : null;
    const owner = assignee || acceptor;
    const departmentId = owner
      ? owner.department
      : t.target_department || t.assigned_to_department || null;
    const deadlineBizDate = bizDateOfDeadline(t.deadline);
    return {
      id: t.id,
      title: t.title,
      description: t.description,
      urgency: t.urgency,
      deadline: t.deadline,
      createdAt: t.created_at,
      status: t.status,
      targetDepartment: t.target_department,
      assignedToUserId: t.assigned_to_user_id,
      assignedToDepartment: t.assigned_to_department,
      acceptedByUserId: t.accepted_by_user_id,
      completionNotes: t.completion_notes,
      progress: t.progress || 0,
      createdBy: t.created_by,
      isArchived: t.is_archived === 1 || t.is_archived === true,
      bizDate: bizDateOfStamp(t.created_at),
      deadlineBizDate,
      isOverdue: !!deadlineBizDate && !TASK_DONE.has(t.status) && deadlineBizDate < today,
      ownerName: owner ? owner.name : null,
      departmentId,
      departmentName: departmentId ? deptName.get(departmentId) || null : null,
    };
  });
  return { items, total, truncated: total > items.length, unparsedCount };
}

// ── 公費 ───────────────────────────────────────────────

const OWNER_EXPR = "COALESCE(NULLIF(f.owner_id, ''), f.user_id)";

function queryFinanceRange(db, viewer, q) {
  const r = parseBizRange(q.from, q.to);
  const raw = scope.getRawDb(db);
  const depts = scope.loadDepartments(raw);
  const deptName = new Map(depts.map((d) => [d.id, d.name]));

  // 歸屬欄位：owner_id 是款項擁有者；user_id 是「記帳的人」，不可拿來判斷歸屬
  const conds = [];
  const params = [];
  if (isTop(viewer)) {
    const sc = scope.resolveScope(viewer, q.department, depts);
    if (sc.kind === 'depts') {
      const ids = [...sc.deptIds];
      const ph = placeholders(ids.length);
      conds.push(
        `(f.department_id IN (${ph}) OR (f.scope = 'PERSONAL' AND ${OWNER_EXPR} IN (SELECT id FROM users WHERE department IN (${ph}))))`
      );
      params.push(...ids, ...ids);
    }
    // kind === 'all'：部門公費、個人記錄全部納入
  } else if (viewer.role === 'SUPERVISOR') {
    // 逐字沿用 financeService.getRecordsForUser：department_id = 自己部門
    conds.push(viewer.department ? 'f.department_id = ?' : '0');
    if (viewer.department) params.push(viewer.department);
  } else {
    // 員工：自己部門的部門公費＋自己的個人記錄
    conds.push(
      "((f.scope = 'DEPARTMENT' AND f.department_id = ?) OR (f.scope = 'PERSONAL' AND f.owner_id = ?))"
    );
    params.push(viewer.department, viewer.id);
  }
  const visSql = conds.length ? ` AND ${conds.join(' AND ')}` : '';
  const where = `WHERE f.date >= ? AND f.date <= ?${visSql}`;
  const all = [r.from, r.to, ...params];

  const total = raw.prepare(`SELECT COUNT(*) AS n FROM finance_records f ${where}`).get(...all).n;
  const rows = raw
    .prepare(
      `SELECT f.* FROM finance_records f ${where} ORDER BY f.date DESC, f.created_at DESC, f.id DESC LIMIT ?`
    )
    .all(...all, scope.config.rangeCap);

  const users = scope.usersMap(raw);
  const nameOf = (id) => (id && users.get(id) ? users.get(id).name : null);
  const items = rows.map((f) => {
    const scopeName = f.scope || 'DEPARTMENT';
    const ownerId = f.owner_id || (scopeName === 'PERSONAL' ? f.user_id : null) || null;
    return {
      id: f.id,
      type: f.type,
      amount: Number(f.amount) || 0,
      category: f.category,
      description: f.description,
      userId: f.user_id,
      departmentId: f.department_id,
      date: f.date,
      status: f.status,
      confirmedBy: f.confirmed_by,
      confirmedAt: f.confirmed_at,
      createdAt: f.created_at,
      updatedAt: f.updated_at,
      scope: scopeName,
      ownerId: f.owner_id,
      recordedBy: f.recorded_by,
      attachment: f.attachment,
      // 擁有者（個人款才有）與該筆的部門；記帳的人另帶
      userName: nameOf(ownerId),
      recordedByName: nameOf(f.user_id),
      departmentName: f.department_id ? deptName.get(f.department_id) || null : null,
      settled: f.status === 'CONFIRMED' || f.status === 'COMPLETED',
    };
  });
  return { items, total, truncated: total > items.length };
}

module.exports = { queryWorkLogsRange, queryTasksRange, queryFinanceRange };
