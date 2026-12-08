"use strict";
// 數據中心的可見範圍（計畫 3.0）。純函式加少量「只讀」同步查詢。
//
// | 角色          | 可見的人                       | department 參數                         |
// | BOSS、MANAGER | 全公司                         | 省略或 ALL＝全公司；指定部門＝含所有子部門 |
// | SUPERVISOR    | 自己部門的人（精確，不含子部門） | 忽略                                     |
// | EMPLOYEE      | 只有自己                       | 忽略                                     |
//
// 越權的參數不報錯，靜默收斂到可見範圍。
// 「部門」一律指使用者目前的部門（員工調部門後，舊主管看不到他的歷史資料，這是預期行為）。

function getRawDb(db) {
  const raw = (db && db.db) || db;
  if (!raw || typeof raw.prepare !== 'function') throw new Error('Database connection missing');
  return raw;
}

// 讀部門平面列。沒有 parent_department_id 欄位（舊庫）時退回「沒有階層」。
function loadDepartments(db) {
  const raw = getRawDb(db);
  try {
    return raw.prepare('SELECT id, name, parent_department_id FROM departments').all();
  } catch (e) {
    return raw
      .prepare('SELECT id, name FROM departments')
      .all()
      .map((r) => ({ ...r, parent_department_id: null }));
  }
}

// 含自己的所有子孫部門 id；用 visited 防循環（資料壞掉時也不當機）。
function deptSubtreeIds(rows, id) {
  const children = new Map();
  for (const r of rows || []) {
    const p = r.parent_department_id;
    if (p === null || p === undefined || p === '') continue;
    if (!children.has(p)) children.set(p, []);
    children.get(p).push(r.id);
  }
  const visited = new Set();
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop();
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const c of children.get(cur) || []) stack.push(c);
  }
  return visited;
}

// 解出這次查詢的人員範圍。
//  kind：'all'（不加任何人員條件）／'depts'（使用者目前部門在 deptIds 內）／'self'
function resolveScope(viewer, department, deptRows) {
  const role = viewer && viewer.role;
  if (role === 'BOSS' || role === 'MANAGER') {
    const d = typeof department === 'string' ? department.trim() : '';
    if (!d || d === 'ALL') return { kind: 'all', deptIds: null };
    return { kind: 'depts', deptIds: deptSubtreeIds(deptRows, d), requested: d };
  }
  if (role === 'SUPERVISOR') {
    // 部門是空值的主管：看不到任何人（不把兩個空值當同部門）
    const own = typeof viewer.department === 'string' && viewer.department !== '' ? [viewer.department] : [];
    return { kind: 'depts', deptIds: new Set(own), exact: true };
  }
  return { kind: 'self', deptIds: null };
}

// 這個使用者（users 的列，可為 null＝已刪除）在範圍內嗎？
function userInScope(scope, viewer, user) {
  if (scope.kind === 'all') return true;
  if (!user) return false;
  if (scope.kind === 'self') return user.id === viewer.id;
  if (typeof user.department !== 'string' || user.department === '') return false;
  return scope.deptIds.has(user.department);
}

// 轉成 SQL 條件：回 { sql, params }（sql 為空字串＝不加條件）。column 例如 'r.user_id'。
function userCondition(scope, viewer, column) {
  if (scope.kind === 'all') return { sql: '', params: [] };
  if (scope.kind === 'self') return { sql: `${column} = ?`, params: [viewer.id] };
  const ids = [...scope.deptIds];
  if (!ids.length) return { sql: '0', params: [] };
  const ph = ids.map(() => '?').join(',');
  return { sql: `${column} IN (SELECT id FROM users WHERE department IN (${ph}))`, params: ids };
}

// 任務可見範圍（逐字沿用 routes/tasks.js 列表原本的條件；舊端點與數據中心共用，行為不得改變）。
// 回 { sql, params }：sql 為空字串＝不加條件（BOSS、MANAGER）；否則是一段不含前導 AND 的括號條件，欄位用別名 t.
//  - EMPLOYEE：指派給自己、指派給自己部門、或沒指派人也沒指派部門
//  - SUPERVISOR：目標部門是自己部門、自己建立的、或三者皆空
function taskVisibilityClause(user) {
  if (user.role === 'EMPLOYEE') {
    return {
      sql: '(t.assigned_to_user_id = ? OR t.assigned_to_department = ? OR (t.assigned_to_user_id IS NULL AND t.assigned_to_department IS NULL))',
      params: [user.id, user.department],
    };
  }
  if (user.role === 'SUPERVISOR') {
    return {
      sql: '(t.target_department = ? OR t.created_by = ? OR (t.assigned_to_user_id IS NULL AND t.assigned_to_department IS NULL AND t.target_department IS NULL))',
      params: [user.department, user.id],
    };
  }
  return { sql: '', params: [] };
}

// 全部使用者 id → 列。只取用得到的欄位（不把密碼等欄位撈進記憶體）；數據中心與績效共用這一份
const USER_COLS = 'id, name, role, department, is_active';
function usersMap(db) {
  const m = new Map();
  for (const u of getRawDb(db).prepare(`SELECT ${USER_COLS} FROM users`).all()) m.set(u.id, u);
  return m;
}

// 單次查詢最多回幾筆。放成可改的設定，讓測試能用小上限驗證 truncated／total。
const config = { rangeCap: 2000 };

module.exports = {
  config,
  getRawDb,
  loadDepartments,
  deptSubtreeIds,
  resolveScope,
  userInScope,
  userCondition,
  taskVisibilityClause,
  usersMap,
};
