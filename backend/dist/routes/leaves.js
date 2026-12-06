const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middleware/auth');
const {
  normalizeLeaveType,
  todayTaipei,
  permList,
  reviewScope,
  canReview,
  ownerDepartment,
  validateNewLeave,
  checkTextFields
} = require('../utils/leave-policy');

// 回傳給前端的格式：department_id 用申請人現在的部門、leave_type 正規化
function formatLeave(row) {
  if (!row) return row;
  const { owner_dept, ...rest } = row;
  const normalized = normalizeLeaveType(rest.leave_type);
  return {
    ...rest,
    department_id: owner_dept ? owner_dept : rest.department_id,
    leave_type: normalized || rest.leave_type
  };
}

const LEAVE_SELECT = 'SELECT l.*, u.department AS owner_dept FROM leave_requests l LEFT JOIN users u ON u.id = l.user_id';

async function getFormattedLeave(db, id) {
  const row = await db.get(`${LEAVE_SELECT} WHERE l.id = ?`, [id]);
  return formatLeave(row);
}

// Get all leave requests
router.get('/', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const scope = reviewScope(currentUser);

    let query = LEAVE_SELECT;
    let params = [];

    if (scope === 'ALL') {
      // 全部
    } else if (scope === 'DEPT' && (typeof currentUser.department !== 'string' || currentUser.department === '')) {
      query += ' WHERE l.user_id = ?';
      params.push(currentUser.id);
    } else if (scope === 'DEPT') {
      query += " WHERE COALESCE(NULLIF(u.department, ''), l.department_id) = ? OR l.user_id = ?";
      params.push(currentUser.department, currentUser.id);
    } else {
      query += ' WHERE l.user_id = ?';
      params.push(currentUser.id);
    }

    query += ' ORDER BY l.created_at DESC';

    const leaves = (await db.all(query, params)) || [];
    res.json(leaves.map(formatLeave));
  } catch (error) {
    console.error('Get leaves error:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});

// Get single leave request
router.get('/:id', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const { id } = req.params;
    const currentUser = req.user;

    const leave = await db.get(`${LEAVE_SELECT} WHERE l.id = ?`, [id]);

    if (!leave) {
      return res.status(404).json({ error: '找不到該請假申請' });
    }

    // 本人可看；其餘需有審核範圍（不套「自己的單」那條）
    if (leave.user_id !== currentUser.id) {
      const ownerDept = leave.owner_dept ? leave.owner_dept : leave.department_id;
      const r = canReview(currentUser, leave.user_id, ownerDept);
      if (!r.ok) {
        return res.status(403).json({ error: '無權查看他人的請假申請' });
      }
    }

    res.json(formatLeave(leave));
  } catch (error) {
    console.error('Get leave error:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});

// Create leave request
router.post('/', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { leave_type, start_date, end_date, start_period, end_period, reason, proxy_user_id } = req.body;

    const textErr = checkTextFields(req.body, ['reason', 'proxy_user_id']);
    if (textErr) {
      return res.status(400).json({ error: textErr });
    }

    // 驗證與寫入之間不能有 await，並行送單才會被重疊檢查擋下
    const department = await ownerDepartment(db, currentUser.id, currentUser.department);
    const v = validateNewLeave(db, currentUser.id, { leave_type, start_date, end_date });
    if (!v.ok) {
      return res.status(v.status).json({ error: v.error });
    }
    const leaveTypeCode = v.leaveType;
    const days = v.days;

    const id = `leave-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const now = new Date().toISOString();

    await db.run(
      `INSERT INTO leave_requests (
        id, user_id, department_id, leave_type, start_date, end_date,
        start_period, end_period, days, reason, status, has_conflict,
        conflict_details, proxy_user_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, currentUser.id, department, leaveTypeCode, start_date, end_date,
        start_period || 'FULL', end_period || 'FULL', days, reason,
        'PENDING', 0, null, proxy_user_id, now, now
      ]
    );

    const leave = await getFormattedLeave(db, id);

    // Broadcast notification via WebSocket
    // 只廣播非敏感的信號欄位（不含 reason 等隱私內容）；需要細節的前端自行走有授權的 REST API 取回
    if (req.wsServer) {
      req.wsServer.broadcastToAll('LEAVE_CREATED', {
        leaveId: leave.id,
        userId: leave.user_id,
        departmentId: leave.department_id,
        status: leave.status,
        timestamp: new Date().toISOString()
      });
    }

    res.json(leave);
  } catch (error) {
    console.error('Create leave error:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});

// 核准／駁回共用的前置檢查；失敗時已回應並回傳 null
async function loadReviewableLeave(req, res) {
  const db = req.db;
  const currentUser = req.user;
  const { id } = req.params;

  if (reviewScope(currentUser) === 'NONE') {
    res.status(403).json({ error: '權限不足' });
    return null;
  }

  const leave = await db.get('SELECT * FROM leave_requests WHERE id = ?', [id]);
  if (!leave) {
    res.status(404).json({ error: '找不到該請假申請' });
    return null;
  }

  const ownerDept = await ownerDepartment(db, leave.user_id, leave.department_id);
  const r = canReview(currentUser, leave.user_id, ownerDept);
  if (!r.ok) {
    res.status(r.status).json({ error: r.error });
    return null;
  }

  // 可處理的狀態：PENDING 或 CONFLICT（讓舊衝突單有出口）
  if (leave.status !== 'PENDING' && leave.status !== 'CONFLICT') {
    res.status(400).json({ error: `此假單狀態為「${leave.status}」，無法再次操作` });
    return null;
  }
  return leave;
}

function broadcastUpdated(req, updatedLeave) {
  // 只廣播非敏感信號欄位，不含 reason 等隱私內容
  if (req.wsServer) {
    req.wsServer.broadcastToAll('LEAVE_UPDATED', {
      leaveId: updatedLeave.id,
      userId: updatedLeave.user_id,
      departmentId: updatedLeave.department_id,
      status: updatedLeave.status,
      timestamp: new Date().toISOString()
    });
  }
}

// Approve leave request
router.post('/:id/approve', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { id } = req.params;
    const { approval_notes } = req.body || {};

    const textErr = checkTextFields(req.body, ['approval_notes']);
    if (textErr) return res.status(400).json({ error: textErr });

    const leave = await loadReviewableLeave(req, res);
    if (!leave) return;

    const now = new Date().toISOString();
    // 只有原狀態是 CONFLICT 的單批准時才記 conflict_override=1（不看 body）
    const override = leave.status === 'CONFLICT' ? 1 : 0;

    const result = await db.run(
      `UPDATE leave_requests SET
        status = 'APPROVED',
        approver_id = ?,
        approval_notes = ?,
        conflict_override = ?,
        approved_at = ?,
        updated_at = ?
      WHERE id = ? AND status IN ('PENDING', 'CONFLICT')`,
      [currentUser.id, approval_notes === undefined ? null : approval_notes, override, now, now, id]
    );

    if (!result || result.changes === 0) {
      return res.status(409).json({ error: '此假單已被處理' });
    }

    const updatedLeave = await getFormattedLeave(db, id);
    broadcastUpdated(req, updatedLeave);
    res.json(updatedLeave);
  } catch (error) {
    console.error('Approve leave error:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});

// Reject leave request
router.post('/:id/reject', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { id } = req.params;
    const { approval_notes } = req.body || {};

    const textErr = checkTextFields(req.body, ['approval_notes']);
    if (textErr) return res.status(400).json({ error: textErr });

    const leave = await loadReviewableLeave(req, res);
    if (!leave) return;

    if (typeof approval_notes !== 'string' || approval_notes.trim() === '') {
      return res.status(400).json({ error: '駁回需填寫原因' });
    }

    const now = new Date().toISOString();

    const result = await db.run(
      `UPDATE leave_requests SET
        status = 'REJECTED',
        approver_id = ?,
        approval_notes = ?,
        approved_at = ?,
        updated_at = ?
      WHERE id = ? AND status IN ('PENDING', 'CONFLICT')`,
      [currentUser.id, approval_notes, now, now, id]
    );

    if (!result || result.changes === 0) {
      return res.status(409).json({ error: '此假單已被處理' });
    }

    const updatedLeave = await getFormattedLeave(db, id);
    broadcastUpdated(req, updatedLeave);
    res.json(updatedLeave);
  } catch (error) {
    console.error('Reject leave error:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});

// Delete/Cancel leave request
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { id } = req.params;

    const leave = await db.get('SELECT * FROM leave_requests WHERE id = ?', [id]);

    if (!leave) {
      return res.status(404).json({ error: '找不到該請假申請' });
    }

    // 本人，或 canReview 通過的主管可取消
    if (leave.user_id !== currentUser.id) {
      const ownerDept = await ownerDepartment(db, leave.user_id, leave.department_id);
      const r = canReview(currentUser, leave.user_id, ownerDept);
      if (!r.ok) {
        return res.status(r.status).json({ error: r.error });
      }
    }

    if (!['PENDING', 'CONFLICT', 'APPROVED'].includes(leave.status)) {
      return res.status(400).json({ error: `此假單狀態為「${leave.status}」，無法取消` });
    }

    // 本人不可取消已休完的假（canReview 通過者仍可）
    if (leave.user_id === currentUser.id && leave.status === 'APPROVED' && leave.end_date < todayTaipei()) {
      if (!canReview(currentUser, leave.user_id, leave.department_id).ok) {
        return res.status(400).json({ error: '已結束的假期不能取消，請洽主管' });
      }
    }

    const now = new Date().toISOString();

    const result = await db.run(
      "UPDATE leave_requests SET status = ?, updated_at = ? WHERE id = ? AND status IN ('PENDING', 'CONFLICT', 'APPROVED')",
      ['CANCELLED', now, id]
    );
    if (!result || result.changes === 0) {
      return res.status(409).json({ error: '此假單已被處理' });
    }

    // Broadcast update
    if (req.wsServer) {
      req.wsServer.broadcastToAll('LEAVE_DELETED', {
        leave_id: id,
        timestamp: new Date().toISOString()
      });
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Delete leave error:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});

// Get department leave rules
router.get('/rules/:departmentId', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const { departmentId } = req.params;

    const rules = await db.get('SELECT * FROM department_leave_rules WHERE department_id = ?', [departmentId]);

    if (!rules) {
      return res.json({
        department_id: departmentId,
        max_concurrent_leaves: 2,
        min_on_duty_staff: 3,
        min_advance_days: 3
      });
    }

    res.json(rules);
  } catch (error) {
    console.error('Get rules error:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});

// Update department leave rules
router.put('/rules/:departmentId', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { departmentId } = req.params;
    const rules = req.body || {};

    // Check permission
    const canManageRules =
      currentUser.role === 'BOSS' ||
      currentUser.role === 'MANAGER' ||
      (currentUser.role === 'SUPERVISOR' && currentUser.department === departmentId) ||
      (permList(currentUser).includes('MANAGE_LEAVE_RULES') && currentUser.department === departmentId);

    if (!canManageRules) {
      return res.status(403).json({ error: '權限不足' });
    }

    // 缺的欄位保留舊值；給了就必須是 >=0 的整數
    const FIELDS = ['max_concurrent_leaves', 'min_on_duty_staff', 'min_advance_days'];
    const provided = {};
    for (const f of FIELDS) {
      if (rules[f] !== undefined) {
        const v = rules[f];
        const n = (typeof v === 'number') ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
        if (!Number.isInteger(n) || n < 0 || n > 999) {
          return res.status(400).json({ error: `${f} 必須是 0 到 999 的整數` });
        }
        provided[f] = n;
      }
    }

    const existing = await db.get('SELECT * FROM department_leave_rules WHERE department_id = ?', [departmentId]);
    const now = new Date().toISOString();

    if (existing) {
      const m = {};
      for (const f of FIELDS) m[f] = provided[f] !== undefined ? provided[f] : existing[f];
      await db.run(
        `UPDATE department_leave_rules SET
          max_concurrent_leaves = ?,
          min_on_duty_staff = ?,
          min_advance_days = ?,
          updated_at = ?
        WHERE department_id = ?`,
        [m.max_concurrent_leaves, m.min_on_duty_staff, m.min_advance_days, now, departmentId]
      );
    } else {
      const defaults = { max_concurrent_leaves: 2, min_on_duty_staff: 3, min_advance_days: 3 };
      const m = {};
      for (const f of FIELDS) m[f] = provided[f] !== undefined ? provided[f] : defaults[f];
      const id = `rule-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      await db.run(
        `INSERT INTO department_leave_rules (
          id, department_id, max_concurrent_leaves, min_on_duty_staff, min_advance_days,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, departmentId, m.max_concurrent_leaves, m.min_on_duty_staff, m.min_advance_days, currentUser.id, now, now]
      );
    }

    const updatedRules = await db.get('SELECT * FROM department_leave_rules WHERE department_id = ?', [departmentId]);
    res.json(updatedRules);
  } catch (error) {
    console.error('Update rules error:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});

exports.leavesRoutes = router;
