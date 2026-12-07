const express = require('express');
const router = express.Router();
const { permList, reviewScope, canReview, ownerDepartment, todayTaipei, checkTextFields } = require('../utils/leave-policy');

// 驗證 selectedDays：非空、不重複、整數、1..當月天數；回傳錯誤訊息或 null
function validateSelectedDays(selectedDays, year, month) {
  if (!Array.isArray(selectedDays) || selectedDays.length === 0) {
    return '請至少選擇一天';
  }
  const daysInMonth = new Date(year, month, 0).getDate();
  const seen = new Set();
  for (const d of selectedDays) {
    if (!Number.isInteger(d) || d < 1 || d > daysInMonth) {
      return `選擇的日期必須是 1 到 ${daysInMonth} 的整數`;
    }
    if (seen.has(d)) {
      return '選擇的日期不可重複';
    }
    seen.add(d);
  }
  return null;
}

function parseRuleInt(v, min = 0, max = Infinity) {
  const n = (typeof v === 'number') ? v : (typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

// 排假規則欄位範圍
const RULE_RANGES = {
  max_days_per_month: [0, 31],
  submission_deadline: [1, 31],
  min_on_duty_staff: [0, 999]
};

const SCHEDULE_SELECT = 'SELECT s.*, u.department AS owner_dept FROM schedules s LEFT JOIN users u ON u.id = s.user_id';
const SCHEDULE_ORDER = ' ORDER BY s.year DESC, s.month DESC, s.submitted_at DESC';

// department_id 回申請人現在的部門
function formatSchedule(row) {
  if (!row) return row;
  const { owner_dept, ...rest } = row;
  return { ...rest, department_id: owner_dept ? owner_dept : rest.department_id };
}

// 排休即時推播：只送 id／部門／狀態／時間，不含個資；失敗不影響請求
function notifySchedule(req, type, row) {
  try {
    const ws = req.wsServer;
    if (ws && typeof ws.broadcastToAll === 'function') {
      ws.broadcastToAll(type, {
        scheduleId: row.id,
        departmentId: row.department_id,
        status: row.status,
        timestamp: new Date().toISOString(),
      });
    }
  } catch (e) {
    console.error('Schedule notify error:', e);
  }
}

function schedulesRoutes(db, wsServer) {
  const { authenticateToken } = require('../middleware/auth');

  async function getFormattedSchedule(id) {
    return formatSchedule(await db.get(`${SCHEDULE_SELECT} WHERE s.id = ?`, [id]));
  }

  // Get all schedules (filtered by role)
  router.get('/', authenticateToken, async (req, res) => {
    try {
      const currentUser = req.user;
      const scope = reviewScope(currentUser);
      const curDept = "COALESCE(NULLIF(u.department, ''), s.department_id)";
      let rows;

      if (scope === 'ALL') {
        rows = await db.all(SCHEDULE_SELECT + SCHEDULE_ORDER);
      } else if (scope === 'DEPT' && (typeof currentUser.department !== 'string' || currentUser.department === '')) {
        // 部門為空的審核者只看得到自己的
        rows = await db.all(`${SCHEDULE_SELECT} WHERE s.user_id = ?${SCHEDULE_ORDER}`, [currentUser.id]);
      } else if (scope === 'DEPT') {
        rows = await db.all(
          `${SCHEDULE_SELECT} WHERE ${curDept} = ? OR s.user_id = ?${SCHEDULE_ORDER}`,
          [currentUser.department, currentUser.id]
        );
      } else {
        // 自己的 + 本部門已批准的
        rows = await db.all(
          `${SCHEDULE_SELECT} WHERE s.user_id = ? OR (${curDept} = ? AND s.status = 'APPROVED')${SCHEDULE_ORDER}`,
          [currentUser.id, currentUser.department]
        );
      }

      res.json((rows || []).map(formatSchedule));
    } catch (error) {
      console.error('Get schedules error:', error);
      res.status(500).json({ error: '伺服器內部錯誤' });
    }
  });

  // Submit schedule
  router.post('/', authenticateToken, async (req, res) => {
    try {
      const currentUser = req.user;
      const { year, month, selectedDays } = req.body;

      if (!Number.isInteger(year) || year < 2020 || year > 2100 ||
          !Number.isInteger(month) || month < 1 || month > 12) {
        return res.status(400).json({ error: '輸入資料無效' });
      }

      // 不可送早於本月的月份（以台北時間的年月判斷）
      const [ty, tm] = todayTaipei().split('-').map(Number);
      if (year < ty || (year === ty && month < tm)) {
        return res.status(400).json({ error: '不可送出已過去月份的排班' });
      }

      const daysError = validateSelectedDays(selectedDays, year, month);
      if (daysError) {
        return res.status(400).json({ error: daysError });
      }

      const department = await ownerDepartment(db, currentUser.id, currentUser.department);

      const rules = await db.get('SELECT * FROM schedule_rules WHERE department_id = ?', [department]);
      const maxDays = rules && rules.max_days_per_month != null ? rules.max_days_per_month : 8;
      if (selectedDays.length > maxDays) {
        return res.status(400).json({ error: `每月最多可排 ${maxDays} 天假` });
      }

      const dup = await db.get(
        "SELECT id FROM schedules WHERE user_id = ? AND year = ? AND month = ? AND status IN ('PENDING', 'APPROVED')",
        [currentUser.id, year, month]
      );
      if (dup) {
        return res.status(409).json({ error: '這個月已送過假表' });
      }

      const id = `schedule-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      const now = new Date().toISOString();
      const selectedDaysStr = JSON.stringify(selectedDays);
      const totalDays = selectedDays.length;

      await db.run(
        `INSERT INTO schedules (
          id, user_id, department_id, year, month, selected_days, total_days,
          status, submitted_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`,
        [id, currentUser.id, department, year, month, selectedDaysStr, totalDays, now, now, now]
      );

      const schedule = await getFormattedSchedule(id);

      notifySchedule(req, 'SCHEDULE_CREATED', schedule);

      res.json({ success: true, schedule });
    } catch (error) {
      console.error('Submit schedule error:', error);
      res.status(500).json({ error: '伺服器內部錯誤' });
    }
  });

  // 審核共用前置檢查（approve / reject / PUT）；失敗時已回應並回 null
  async function loadReviewable(req, res, allowedStatuses, deniedMsg) {
    const currentUser = req.user;
    const { id } = req.params;

    if (reviewScope(currentUser) === 'NONE') {
      res.status(403).json({ error: '權限不足' });
      return null;
    }

    const schedule = await db.get('SELECT * FROM schedules WHERE id = ?', [id]);
    if (!schedule) {
      res.status(404).json({ error: '找不到該排班' });
      return null;
    }

    const ownerDept = await ownerDepartment(db, schedule.user_id, schedule.department_id);
    const r = canReview(currentUser, schedule.user_id, ownerDept);
    if (!r.ok) {
      res.status(r.status).json({ error: r.error });
      return null;
    }

    if (!allowedStatuses.includes(schedule.status)) {
      res.status(400).json({ error: `${deniedMsg}（目前狀態：${schedule.status}）` });
      return null;
    }
    return { schedule, ownerDept };
  }

  // Approve schedule
  router.post('/:id/approve', authenticateToken, async (req, res) => {
    try {
      const currentUser = req.user;
      const { id } = req.params;
      const { review_notes } = req.body || {};

      const textErr = checkTextFields(req.body, ['review_notes']);
      if (textErr) return res.status(400).json({ error: textErr });

      const ctx = await loadReviewable(req, res, ['PENDING'], '只能審核待審的排班');
      if (!ctx) return;

      const now = new Date().toISOString();

      const result = await db.run(
        `UPDATE schedules SET
          status = 'APPROVED',
          reviewed_by = ?,
          reviewed_at = ?,
          review_notes = ?,
          updated_at = ?
        WHERE id = ? AND status = 'PENDING'`,
        [currentUser.id, now, review_notes || '', now, id]
      );
      if (!result || result.changes === 0) {
        return res.status(409).json({ error: '此排班已被處理' });
      }

      const updatedSchedule = await getFormattedSchedule(id);

      notifySchedule(req, 'SCHEDULE_UPDATED', updatedSchedule);

      res.json({ success: true, schedule: updatedSchedule });
    } catch (error) {
      console.error('Approve schedule error:', error);
      res.status(500).json({ error: '伺服器內部錯誤' });
    }
  });

  // Reject schedule
  router.post('/:id/reject', authenticateToken, async (req, res) => {
    try {
      const currentUser = req.user;
      const { id } = req.params;
      const { review_notes } = req.body || {};

      const textErr = checkTextFields(req.body, ['review_notes']);
      if (textErr) return res.status(400).json({ error: textErr });

      const ctx = await loadReviewable(req, res, ['PENDING'], '只能審核待審的排班');
      if (!ctx) return;

      if (typeof review_notes !== 'string' || review_notes.trim() === '') {
        return res.status(400).json({ error: '駁回需填寫原因' });
      }

      const now = new Date().toISOString();

      const result = await db.run(
        `UPDATE schedules SET
          status = 'REJECTED',
          reviewed_by = ?,
          reviewed_at = ?,
          review_notes = ?,
          updated_at = ?
        WHERE id = ? AND status = 'PENDING'`,
        [currentUser.id, now, review_notes, now, id]
      );
      if (!result || result.changes === 0) {
        return res.status(409).json({ error: '此排班已被處理' });
      }

      const updatedSchedule = await getFormattedSchedule(id);

      notifySchedule(req, 'SCHEDULE_UPDATED', updatedSchedule);

      res.json({ success: true, schedule: updatedSchedule });
    } catch (error) {
      console.error('Reject schedule error:', error);
      res.status(500).json({ error: '伺服器內部錯誤' });
    }
  });

  // Update schedule (for supervisor adjustment)
  router.put('/:id', authenticateToken, async (req, res) => {
    try {
      const { id } = req.params;
      const { selectedDays } = req.body;

      const ctx = await loadReviewable(req, res, ['PENDING', 'APPROVED'], '只能調整待審或已批准的排班');
      if (!ctx) return;
      const { schedule, ownerDept } = ctx;

      const daysError = validateSelectedDays(selectedDays, schedule.year, schedule.month);
      if (daysError) {
        return res.status(400).json({ error: daysError });
      }

      // 天數不可超過該部門每月上限
      const limitRules = await db.get('SELECT * FROM schedule_rules WHERE department_id = ?', [ownerDept]);
      const maxDays = limitRules && limitRules.max_days_per_month != null ? limitRules.max_days_per_month : 8;
      if (selectedDays.length > maxDays) {
        return res.status(400).json({ error: `每月最多可排 ${maxDays} 天假` });
      }

      const now = new Date().toISOString();
      const selectedDaysStr = JSON.stringify(selectedDays);
      const totalDays = selectedDays.length;

      // Re-check conflicts
      const deptSchedules = await db.all(
        `SELECT s.* FROM schedules s LEFT JOIN users u ON u.id = s.user_id
         WHERE COALESCE(NULLIF(u.department, ''), s.department_id) = ?
         AND s.year = ? AND s.month = ? AND s.id != ? AND s.status = ?`,
        [ownerDept, schedule.year, schedule.month, id, 'APPROVED']
      );

      // 排除停用帳號（欄位不存在時 is_active 為 undefined，視為在職）
      const deptUsers = ((await db.all('SELECT * FROM users WHERE department = ?', [ownerDept])) || [])
        .filter(u => u.is_active !== 0);
      const conflicts = [];
      const daysInMonth = new Date(schedule.year, schedule.month, 0).getDate();
      const rules = await db.get('SELECT * FROM schedule_rules WHERE department_id = ?', [ownerDept]);
      const minOnDuty = rules && rules.min_on_duty_staff != null ? rules.min_on_duty_staff : 3;

      for (let day = 1; day <= daysInMonth; day++) {
        let offCount = 0;
        for (const s of deptSchedules) {
          const offDays = JSON.parse(s.selected_days || '[]');
          if (offDays.includes(day)) offCount++;
        }
        if (selectedDays.includes(day)) offCount++;

        const totalStaff = deptUsers.length;
        const onDutyCount = totalStaff - offCount;

        if (onDutyCount < minOnDuty) {
          conflicts.push({ day, onDuty: onDutyCount, required: minOnDuty });
        }
      }

      const hasConflict = conflicts.length > 0 ? 1 : 0;
      const conflictDetails = conflicts.length > 0 ? JSON.stringify(conflicts) : null;

      const result = await db.run(
        "UPDATE schedules SET selected_days = ?, total_days = ?, has_conflict = ?, conflict_details = ?, updated_at = ? WHERE id = ? AND status IN ('PENDING', 'APPROVED')",
        [selectedDaysStr, totalDays, hasConflict, conflictDetails, now, id]
      );
      if (!result || result.changes === 0) {
        return res.status(409).json({ error: '此排班已被處理' });
      }

      const updatedSchedule = await getFormattedSchedule(id);
      notifySchedule(req, 'SCHEDULE_UPDATED', updatedSchedule);
      res.json({ success: true, schedule: updatedSchedule });
    } catch (error) {
      console.error('Update schedule error:', error);
      res.status(500).json({ error: '伺服器內部錯誤' });
    }
  });

  // Get department rules（沒有規則列時回預設值，不寫入）
  router.get('/rules/:departmentId', authenticateToken, async (req, res) => {
    try {
      const { departmentId } = req.params;

      const rules = await db.get(
        'SELECT * FROM schedule_rules WHERE department_id = ?',
        [departmentId]
      );

      if (!rules) {
        return res.json({
          department_id: departmentId,
          max_days_per_month: 8,
          submission_deadline: 25,
          min_on_duty_staff: 3
        });
      }

      res.json(rules);
    } catch (error) {
      console.error('Get rules error:', error);
      res.status(500).json({ error: '伺服器內部錯誤' });
    }
  });

  // Update department rules
  router.put('/rules/:departmentId', authenticateToken, async (req, res) => {
    try {
      const currentUser = req.user;
      const { departmentId } = req.params;
      const body = req.body || {};

      const canManage =
        currentUser.role === 'BOSS' ||
        currentUser.role === 'MANAGER' ||
        (currentUser.role === 'SUPERVISOR' && currentUser.department === departmentId) ||
        (permList(currentUser).includes('MANAGE_LEAVE_RULES') && currentUser.department === departmentId);

      if (!canManage) {
        return res.status(403).json({ error: '權限不足' });
      }

      // 缺欄位保留舊值；給了就必須是 >=0 整數
      const FIELDS = ['max_days_per_month', 'submission_deadline', 'min_on_duty_staff'];
      const provided = {};
      for (const f of FIELDS) {
        if (body[f] !== undefined) {
          const [lo, hi] = RULE_RANGES[f];
          const n = parseRuleInt(body[f], lo, hi);
          if (n === null) {
            return res.status(400).json({ error: `${f} 必須是 ${lo} 到 ${hi} 的整數` });
          }
          provided[f] = n;
        }
      }

      const now = new Date().toISOString();

      let rules = await db.get(
        'SELECT * FROM schedule_rules WHERE department_id = ?',
        [departmentId]
      );

      if (rules) {
        const m = {};
        for (const f of FIELDS) m[f] = provided[f] !== undefined ? provided[f] : rules[f];
        await db.run(
          `UPDATE schedule_rules SET
            max_days_per_month = ?,
            submission_deadline = ?,
            min_on_duty_staff = ?,
            updated_at = ?
          WHERE department_id = ?`,
          [m.max_days_per_month, m.submission_deadline, m.min_on_duty_staff, now, departmentId]
        );
      } else {
        const defaults = { max_days_per_month: 8, submission_deadline: 25, min_on_duty_staff: 3 };
        const m = {};
        for (const f of FIELDS) m[f] = provided[f] !== undefined ? provided[f] : defaults[f];
        const id = `rule-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

        await db.run(
          `INSERT INTO schedule_rules (
            id, department_id, max_days_per_month, submission_deadline, min_on_duty_staff,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [id, departmentId, m.max_days_per_month, m.submission_deadline, m.min_on_duty_staff, now, now]
        );
      }

      rules = await db.get('SELECT * FROM schedule_rules WHERE department_id = ?', [departmentId]);

      res.json({ success: true, rules });
    } catch (error) {
      console.error('Update rules error:', error);
      res.status(500).json({ error: '伺服器內部錯誤' });
    }
  });

  // DELETE /:id - 本人撤回待審（直接刪除）；主管取消已批准（軟刪除）
  router.delete('/:id', authenticateToken, async (req, res) => {
    try {
      const { id } = req.params;
      const currentUser = req.user;

      const schedule = await db.get('SELECT * FROM schedules WHERE id = ?', [id]);

      if (!schedule) {
        return res.status(404).json({ error: '排班不存在' });
      }

      const isOwner = schedule.user_id === currentUser.id;

      // 本人撤回自己 PENDING 的假表：直接刪除該列
      if (isOwner && schedule.status === 'PENDING') {
        const del = await db.run("DELETE FROM schedules WHERE id = ? AND status = 'PENDING'", [id]);
        if (!del || del.changes === 0) {
          return res.status(409).json({ error: '此排班已被處理' });
        }
        if (db.logAction) {
          db.logAction(currentUser.id, currentUser.name, 'WITHDRAW_SCHEDULE',
            `撤回排班: ${schedule.year}年${schedule.month}月`, 'INFO');
        }
        notifySchedule(req, 'SCHEDULE_DELETED', { ...schedule, status: 'DELETED' });
        return res.json({ success: true, message: '排班已撤回' });
      }

      // 其餘情況需 canReview（BOSS 可處理自己的；其他人不可處理自己的）
      const ownerDept = await ownerDepartment(db, schedule.user_id, schedule.department_id);
      const r = canReview(currentUser, schedule.user_id, ownerDept);
      if (!r.ok) {
        const status = (isOwner && r.status === 400) ? 403 : r.status;
        const error = (isOwner && r.status === 400) ? '已批准的排班請由上一層主管取消' : r.error;
        return res.status(status).json({ error });
      }

      if (schedule.status !== 'APPROVED') {
        return res.status(400).json({ error: '只能取消已批准的排班' });
      }

      const now = new Date();
      const currentMonth = new Date(now.getFullYear(), now.getMonth(), 1);
      const scheduleMonth = new Date(schedule.year, schedule.month - 1, 1);

      if (scheduleMonth < currentMonth) {
        return res.status(400).json({ error: '無法刪除過去的排班' });
      }

      const now_iso = new Date().toISOString();
      const result = await db.run(
        "UPDATE schedules SET status = ?, updated_at = ? WHERE id = ? AND status = 'APPROVED'",
        ['CANCELLED', now_iso, id]
      );
      if (!result || result.changes === 0) {
        return res.status(409).json({ error: '此排班已被處理' });
      }

      if (db.logAction) {
        db.logAction(currentUser.id, currentUser.name, 'DELETE_SCHEDULE',
          `刪除排班: ${schedule.year}年${schedule.month}月`, 'INFO');
      }

      notifySchedule(req, 'SCHEDULE_DELETED', { ...schedule, status: 'CANCELLED' });
      console.log(`Schedule deleted: ${id} by ${currentUser.name}`);
      res.json({ success: true, message: '排班已刪除' });
    } catch (error) {
      console.error('Delete schedule error:', error);
      res.status(500).json({ error: error.message || '刪除失敗' });
    }
  });

  return router;
}

exports.schedulesRoutes = schedulesRoutes;
