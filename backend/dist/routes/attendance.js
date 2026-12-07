"use strict";
const express = require('express');
const { authenticateToken } = require('../middleware/auth');
const router = express.Router();
const attendanceStore = require('../utils/attendance-store');
const calc = require('../utils/attendance-calc');
const { todayTaipei } = require('../utils/leave-policy');

console.log('[Attendance V37.3] Module loading (With History Route)...');

// 「今天」一律是營業時區（UTC+8）的日期，與容器時區無關；重用 leave-policy 的 todayTaipei
const getTaiwanToday = todayTaipei;

// 營業時區的牆上時間（日期 + HH:mm 或 HH:mm:ss）-> 毫秒；解析不出來回 null
const wallToMs = (date, hhmm) =>
    typeof hhmm === 'string' ? calc.parseStored(date + 'T' + hhmm.trim(), date) : null;
const BAD_TIME_MSG = '\u6642\u9593\u683c\u5f0f\u4e0d\u6b63\u78ba';

// 忘記簽退門檻：公司正常班為 12 小時（10 工作 + 2 休息）。開卡超過此門檻仍未簽退
// ＝判定「可能忘記簽退」。加 1 小時緩衝（=13h），讓「準時上滿 12h、只是晚幾分鐘按簽退」
// 或「跨午夜的 12h 班」不會被誤判。要調整判準改這個常數即可。
const FORGOT_CLOCKOUT_MS = calc.FORGOT_CLOCKOUT_MS;

// 標記殘留（可能忘記簽退）紀錄：
// 依 canris 決策——**不補任何工時**（duration = 0），只標記 clockout_missing = 1（前端顯示
// 「可能未打卡」），並把 clock_out 設為 clock_in（工時 0、且非 NULL 以解開死鎖），
// 由主管用手動補登填真實時數。不再像舊版補 8 小時（不合公司 12h 班現實）。
//
// 為何要在「所有讀取路徑」跑（status / clock-in）：殘留紀錄一存在，status 會回報
// 「工作中」、canClockIn=false → 前端隱藏打卡鈕 → 清理永不觸發 → 死鎖。改在 status
// 讀取前先標記即解開。門檻用「開卡時長 > 13h」而非「date < today」，才不會把跨午夜的
// 進行中 12h 班誤標。
const flagStaleOpenRecords = async (db, userId) => {
    try {
        const openRecords = await dbCall(db, 'all',
            'SELECT id, clock_in, date FROM attendance_records WHERE user_id = ? AND clock_out IS NULL',
            [userId]
        );
        const now = Date.now();
        for (const rec of openRecords) {
            // 無時區的字串一律當 +8（與容器時區無關）；解析不出來視同損毀
            const clockInMs = calc.parseStored(rec.clock_in, rec.date);
            if (clockInMs === null || now - clockInMs > FORGOT_CLOCKOUT_MS) {
                // clock_out = clock_in → 工時 0；clock_in 損毀時退回用現在時間（仍記 0 工時）
                const clockOut = clockInMs !== null ? rec.clock_in : new Date(now).toISOString();
                // 同步寫入：不走 dbCall('run')（runAsync 不等待、錯誤會變成沒人接的 rejection）
                attendanceStore.getRawDb(db).prepare(
                    "UPDATE attendance_records SET clock_out = ?, duration_minutes = 0, status = 'OFFLINE', clockout_missing = 1 WHERE id = ?"
                ).run(clockOut, rec.id);
                console.log(`[Attendance] Flagged missing-clockout record ${rec.id} (clock_in ${rec.clock_in})`);
            }
        }
    } catch (staleErr) {
        // 標記失敗不能擋住原本的讀取/打卡流程
        console.error('[Attendance] Stale flag error:', staleErr.message);
    }
};

const dbCall = async (db, method, sql, params = []) => {
    if (!db) throw new Error('Database connection missing in request object');
    const asyncMethod = method + 'Async';
    try {
        if (typeof db[asyncMethod] === 'function') return await db[asyncMethod](sql, params);
        if (typeof db[method] === 'function') {
            if (db.constructor.name === 'Database' && typeof db.prepare === 'function') {
                const stmt = db.prepare(sql);
                if (method === 'run') return stmt.run(...params);
                if (method === 'get') return stmt.get(...params);
                if (method === 'all') return stmt.all(...params);
            }
            return await db[method](sql, params);
        }
    } catch (err) {
        console.error(`[Attendance V37.3] DB Error (${method}):`, err.message, 'SQL:', sql);
        throw err;
    }
    throw new Error(`Database method ${method} or ${asyncMethod} not found`);
};

// GET / - Get attendance history (Missing in V37.2)
router.get('/', authenticateToken, async (req, res) => {
    try {
        const db = req.db;
        const currentUser = req.user;
        
        console.log(`[Attendance V37.3] History request by ${currentUser.name} (${currentUser.role})`);
        
        // Return recent records (last 3 months) to avoid overloading
        // This is necessary because the frontend fetches ALL history
        const dateLimit = calc.addDaysStr(getTaiwanToday(), -90);

        // B1 fix: EMPLOYEE can only see own records; BOSS/MANAGER can see all
        let records;
        if (currentUser.role === 'EMPLOYEE') {
            records = await dbCall(db, 'all',
                'SELECT * FROM attendance_records WHERE date >= ? AND user_id = ? ORDER BY date DESC, clock_in DESC',
                [dateLimit, currentUser.id]
            );
        } else {
            records = await dbCall(db, 'all',
                'SELECT * FROM attendance_records WHERE date >= ? ORDER BY date DESC, clock_in DESC',
                [dateLimit]
            );
        }

        res.json({
            success: true,
            records: records || []
        });
    } catch (error) {
        console.error('[Attendance V37.3] History error:', error.message);
        res.status(500).json({ success: false, error: '取得出勤記錄失敗' });
    }
});

router.post('/clock-in', authenticateToken, async (req, res) => {
    try {
        const db = req.db;
        const currentUser = req.user;
        const { location_lat, location_lng, location_address, is_offline = false, client_timestamp } = req.body;
        
        const today = getTaiwanToday();
        console.log(`[Attendance V37.3] Clock-in attempt by ${currentUser.name} (${currentUser.id}) for date ${today}`);

        // 先標記殘留（可能忘記簽退）紀錄，解開死鎖（見 flagStaleOpenRecords 註解）
        await flagStaleOpenRecords(db, currentUser.id);

        const activeRecord = await dbCall(db, 'get',
            'SELECT id FROM attendance_records WHERE user_id = ? AND clock_out IS NULL AND date = ? ORDER BY clock_in DESC LIMIT 1',
            [currentUser.id, today]
        );

        if (activeRecord) {
            console.log(`[Attendance V37.3] Already clocked in today for ${currentUser.name}`);
            return res.status(400).json({ success: false, error: '今日已打卡，請先簽退' });
        }

        const id = 'att-' + Date.now() + '-' + Math.random().toString(36).substr(2, 9);
        const clockInTime = client_timestamp ? new Date(client_timestamp) : new Date();
        
        // 同步寫入（錯誤同步拋出，由下方 try/catch 回 500）
        attendanceStore.getRawDb(db).prepare(
            "INSERT INTO attendance_records (id, user_id, date, clock_in, status, location_lat, location_lng, location_address, is_offline) VALUES (?, ?, ?, ?, 'ONLINE', ?, ?, ?, ?)"
        ).run(id, currentUser.id, today, clockInTime.toISOString(), location_lat || null, location_lng || null, location_address || '', is_offline ? 1 : 0);
        
        console.log(`[Attendance V37.3] Clock-in success for ${currentUser.name}`);
        res.json({
            success: true,
            message: '打卡成功',
            record: { id, user_id: currentUser.id, date: today, clock_in: clockInTime.toISOString(), status: 'ONLINE' }
        });
    } catch (error) {
        console.error('[Attendance V37.3] Clock-in error:', error.message);
        res.status(500).json({ success: false, error: '打卡時發生伺服器錯誤' });
    }
});

router.post('/clock-out', authenticateToken, async (req, res) => {
    try {
        const db = req.db;
        const currentUser = req.user;
        const { location_lat, location_lng, location_address, is_offline = false, client_timestamp } = req.body;
        
        console.log(`[Attendance V37.3] Clock-out attempt by ${currentUser.name}`);

        const activeRecord = await dbCall(db, 'get',
            'SELECT * FROM attendance_records WHERE user_id = ? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1',
            [currentUser.id]
        );

        if (!activeRecord) {
            console.log(`[Attendance V37.3] No active record found for ${currentUser.name}`);
            return res.status(400).json({ success: false, error: '尚未打卡，請先簽到' });
        }

        // 若最近一筆開卡已超過 12 小時（+緩衝）＝可能忘記簽退：不記十幾小時工時，
        // 標記「可能未打卡」（0 工時），實際時數由主管手動補登。
        const activeClockInMs = calc.parseStored(activeRecord.clock_in, activeRecord.date);
        if (activeClockInMs === null || Date.now() - activeClockInMs > FORGOT_CLOCKOUT_MS) {
            const flaggedClockOut = activeClockInMs !== null ? activeRecord.clock_in : new Date().toISOString();
            attendanceStore.getRawDb(db).prepare(
                "UPDATE attendance_records SET clock_out = ?, duration_minutes = 0, status = 'OFFLINE', clockout_missing = 1 WHERE id = ?"
            ).run(flaggedClockOut, activeRecord.id);
            await flagStaleOpenRecords(db, currentUser.id); // 其他更舊的殘留一併標記
            console.log(`[Attendance] Clock-out on stale record ${activeRecord.id} → flagged missing-clockout`);
            return res.json({
                success: true,
                message: '偵測到此筆開卡已超過 12 小時未簽退，已標記為「可能未打卡」，實際工時請聯絡主管於後台補登。',
                record: { ...activeRecord, clock_out: flaggedClockOut, duration_minutes: 0, status: 'OFFLINE', clockout_missing: 1 }
            });
        }

        const clockOutTime = client_timestamp ? new Date(client_timestamp) : new Date();
        const durationMinutes = calc.minutesBetween(activeClockInMs, clockOutTime.getTime());

        attendanceStore.getRawDb(db).prepare(
            "UPDATE attendance_records SET clock_out = ?, duration_minutes = ?, status = 'OFFLINE', location_lat = ?, location_lng = ?, location_address = ?, is_offline = ? WHERE id = ?"
        ).run(clockOutTime.toISOString(), durationMinutes, location_lat || activeRecord.location_lat, location_lng || activeRecord.location_lng, location_address || activeRecord.location_address, is_offline ? 1 : 0, activeRecord.id);
        
        console.log(`[Attendance V37.3] Clock-out success for ${currentUser.name}, duration: ${durationMinutes} mins`);

        // B9 fix: Warn if shift exceeds 16 hours (960 minutes)
        const response = {
            success: true,
            message: '簽退成功',
            record: { ...activeRecord, clock_out: clockOutTime.toISOString(), duration_minutes: durationMinutes, status: 'OFFLINE' }
        };
        if (durationMinutes > 960) {
            response.warning = '班次超過16小時，請確認是否正確';
        }
        res.json(response);
    } catch (error) {
        console.error('[Attendance V37.3] Clock-out error:', error.message);
        res.status(500).json({ success: false, error: '簽退時發生伺服器錯誤' });
    }
});

router.get('/status', authenticateToken, async (req, res) => {
    try {
        // Prevent caching
        res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.set('Pragma', 'no-cache');
        res.set('Expires', '0');
        res.set('Surrogate-Control', 'no-store');

        const db = req.db;
        const currentUser = req.user;
        const today = getTaiwanToday();

        // 死鎖修復核心：status 讀取前先標記殘留（可能忘記簽退）紀錄，
        // 否則舊的未簽退紀錄會讓前端永遠顯示「工作中 已上 N 小時」且無法打卡
        await flagStaleOpenRecords(db, currentUser.id);

        let record = await dbCall(db, 'get',
            'SELECT * FROM attendance_records WHERE user_id = ? AND date = ? ORDER BY clock_in DESC LIMIT 1',
            [currentUser.id, today]
        );
        
        let status = 'NOT_CLOCKED_IN';
        let canClockIn = true;
        let canClockOut = false;
        
        if (record) {
            if (!record.clock_out) {
                status = 'CLOCKED_IN';
                canClockIn = false;
                canClockOut = true;
            } else {
                status = 'CLOCKED_OUT';
                canClockIn = true;
                canClockOut = false;
            }
        } else {
            const openRecord = await dbCall(db, 'get',
                'SELECT * FROM attendance_records WHERE user_id = ? AND clock_out IS NULL ORDER BY clock_in DESC LIMIT 1',
                [currentUser.id]
            );
            if (openRecord) {
                record = openRecord;
                status = 'CLOCKED_IN';
                canClockIn = false;
                canClockOut = true;
            }
        }
        
        // 週日起算（維持現行行為），以營業日計算、不受容器時區影響
        const weekStartStr = calc.weekStartSunday(today);
        
        const weekStats = await dbCall(db, 'get',
            'SELECT COUNT(DISTINCT date) as total_days, SUM(duration_minutes) as total_minutes FROM attendance_records WHERE user_id = ? AND date >= ?',
            [currentUser.id, weekStartStr]
        );
        
        const totalMinutes = weekStats ? (weekStats.total_minutes || 0) : 0;
        const totalHours = Math.floor(totalMinutes / 60);
        const remainingMinutes = totalMinutes % 60;
        
        res.json({
            success: true,
            today: { date: today, status, record: record || null, canClockIn, canClockOut },
            week: { total_days: weekStats ? (weekStats.total_days || 0) : 0, total_minutes: totalMinutes, total_work_time: totalHours + 'h ' + remainingMinutes + 'm' }
        });
    } catch (error) {
        console.error('[Attendance V37.3] Status error:', error.message);
        res.status(500).json({ success: false, error: '取得狀態失敗' });
    }
});


// POST /manual - Manual attendance entry by supervisor
// 同日有「待補登或未簽退」的那筆時，內部轉 resolveMissing（不再回「已有完整打卡記錄」）。
router.post('/manual', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { userId, date, clockIn, clockOut, reason } = req.body;

    // Permission check
    if (currentUser.role !== 'BOSS' && currentUser.role !== 'MANAGER' && currentUser.role !== 'SUPERVISOR') {
      return res.status(403).json({ error: '權限不足' });
    }

    // Validate required fields
    if (!userId || !date || !clockIn || !clockOut || !reason) {
      return res.status(400).json({ error: '缺少必要欄位' });
    }

    // Check if user exists
    const targetUser = await dbCall(db, 'get', 'SELECT * FROM users WHERE id = ?', [userId]);
    if (!targetUser) {
      return res.status(404).json({ error: '用戶不存在' });
    }

    // SUPERVISOR permission check
    if (currentUser.role === 'SUPERVISOR') {
      if (targetUser.department !== currentUser.department) {
        return res.status(403).json({ error: '只能為同部門下屬補登' });
      }
      if (targetUser.role !== 'EMPLOYEE') {
        return res.status(403).json({ error: '只能為一般員工補登' });
      }
    }

    // 同日要處理的那筆：待補登／未簽退優先，其次最晚的
    const raw = attendanceStore.getRawDb(db);
    const existing = raw
      .prepare(
        'SELECT * FROM attendance_records WHERE user_id = ? AND date = ? ORDER BY (clock_out IS NULL OR clockout_missing = 1) DESC, clock_in DESC'
      )
      .get(userId, date);

    if (existing) {
      if (existing.clock_out && Number(existing.clockout_missing) !== 1) {
        return res.status(400).json({ error: '該日期已有完整打卡記錄' });
      }
      const result = attendanceStore.resolveMissing(db, {
        id: existing.id,
        clockOut,
        reason,
        actor: currentUser,
      });
      if (!result.ok) return res.status(result.status).json({ error: result.error });
      return res.json({ success: true, mode: 'update', record: attendanceStore.formatRecord(result.row) });
    }

    // No existing record - CREATE mode
    const created = attendanceStore.insertManual(db, { userId, date, clockIn, clockOut, reason, actor: currentUser });
    if (!created.ok) return res.status(created.status).json({ error: created.error });
    res.json({ success: true, mode: 'create', record: attendanceStore.formatRecord(created.row) });
  } catch (error) {
    console.error('Manual attendance error:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});

// POST /:id/resolve - 補登下班（待補登或未簽退的那一筆）
// body: { clockOut:'HH:mm', clockOutDate?:'YYYY-MM-DD'（只能是紀錄當天或隔天，預設當天）, reason }
router.post('/:id/resolve', authenticateToken, (req, res) => {
  try {
    const { clockOut, clockOutDate, reason } = req.body || {};
    const result = attendanceStore.resolveMissing(req.db, {
      id: req.params.id,
      clockOut,
      clockOutDate,
      reason,
      actor: req.user,
    });
    if (!result.ok) return res.status(result.status).json({ success: false, error: result.error });
    res.json({ success: true, record: attendanceStore.formatRecord(result.row), before: result.before });
  } catch (error) {
    console.error('[Attendance] resolve error:', error.message);
    res.status(500).json({ success: false, error: '伺服器內部錯誤' });
  }
});


// GET /shift-rules - 各部門上班時間設定（遲到判定用）
// 非 EMPLOYEE 可讀；SUPERVISOR 只回自己的部門（部門為空則回空）。表不存在視為沒有規則。
router.get('/shift-rules', authenticateToken, (req, res) => {
  try {
    const currentUser = req.user;
    if (currentUser.role === 'EMPLOYEE') {
      return res.status(403).json({ success: false, error: '權限不足' });
    }
    let rules;
    if (currentUser.role === 'SUPERVISOR') {
      rules = currentUser.department ? attendanceStore.getShiftRules(req.db, currentUser.department) : [];
    } else {
      rules = attendanceStore.getShiftRules(req.db);
    }
    res.json({ success: true, rules });
  } catch (error) {
    console.error('[Attendance] shift-rules read error:', error.message);
    res.status(500).json({ success: false, error: '取得上班時間設定失敗' });
  }
});

// PUT /shift-rules/:departmentId - 設定或取消（startTime=null）某部門的上班時間；只有 BOSS／MANAGER
router.put('/shift-rules/:departmentId', authenticateToken, (req, res) => {
  try {
    const currentUser = req.user;
    if (currentUser.role !== 'BOSS' && currentUser.role !== 'MANAGER') {
      return res.status(403).json({ success: false, error: '只有老闆或經理可以設定上班時間' });
    }
    const { departmentId } = req.params;
    const { startTime, graceMinutes } = req.body || {};
    const result = attendanceStore.setShiftRule(req.db, { departmentId, startTime, graceMinutes, actor: currentUser });
    if (!result.ok) {
      return res.status(400).json({ success: false, error: result.error });
    }
    // 稽核失敗不影響主要操作（audit 內部已吞掉錯誤並記錄）
    attendanceStore.audit(req.db, currentUser, 'ATTENDANCE_RULE_SET', {
      departmentId,
      before: result.before,
      after: result.after,
    });
    res.json({ success: true, rule: result.after });
  } catch (error) {
    console.error('[Attendance] shift-rules write error:', error.message);
    res.status(500).json({ success: false, error: '儲存上班時間設定失敗' });
  }
});

// PUT /manual/:id - Update manual attendance record
router.put('/manual/:id', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { id } = req.params;
    const { clockIn, clockOut, reason } = req.body;

    // Permission check
    if (currentUser.role !== 'BOSS' && currentUser.role !== 'MANAGER' && currentUser.role !== 'SUPERVISOR') {
      return res.status(403).json({ error: '權限不足' });
    }

    // Get existing record
    const existing = await dbCall(db, 'get', 'SELECT * FROM attendance_records WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: '記錄不存在' });
    }

    // Only allow editing manual records
    if (!existing.is_manual) {
      return res.status(400).json({ error: '只能修改補登記錄' });
    }

    // SUPERVISOR 只能動同部門「一般員工」的紀錄，不能動自己的（與補登規則一致）
    if (currentUser.role === 'SUPERVISOR') {
      const targetUser = await dbCall(db, 'get', 'SELECT * FROM users WHERE id = ?', [existing.user_id]);
      const perm = attendanceStore.checkManagePermission(currentUser, targetUser);
      if (!perm.ok) return res.status(perm.status).json({ error: perm.error });
    }

    const date = existing.date;
    const existingInMs = calc.parseStored(existing.clock_in, date);
    const inProvided = Boolean(clockIn);
    const outProvided = Boolean(clockOut);
    const inMs = inProvided ? wallToMs(date, clockIn) : existingInMs;
    let outMs = outProvided ? wallToMs(date, clockOut) : null;
    if ((inProvided && inMs === null) || (outProvided && outMs === null)) {
      return res.status(400).json({ error: BAD_TIME_MSG });
    }

    const raw = attendanceStore.getRawDb(db);
    const now = new Date().toISOString();
    const newReason = reason || existing.manual_reason;

    // 佔位值不算下班：待補登紀錄的 clock_out 是複製 clock_in 的佔位值（見計畫 4.4）
    if (attendanceStore.isPlaceholderOut(existing, outProvided ? outMs : null)) {
      if (inProvided && inMs === null) return res.status(400).json({ error: BAD_TIME_MSG });
      raw
        .prepare('UPDATE attendance_records SET clock_in = ?, manual_reason = ?, manual_at = ? WHERE id = ?')
        .run(inProvided ? new Date(inMs).toISOString() : existing.clock_in, newReason, now, id);
      const updatedPh = raw.prepare('SELECT * FROM attendance_records WHERE id = ?').get(id);
      attendanceStore.audit(db, currentUser, 'ATTENDANCE_EDIT', {
        recordId: id,
        userId: existing.user_id,
        date: existing.date,
        before: attendanceStore.snapshot(existing),
        after: attendanceStore.snapshot(updatedPh),
        reason: reason || null,
        clockOutIgnored: true,
      });
      return res.json({
        success: true,
        clockOutIgnored: true,
        record: attendanceStore.formatRecord(updatedPh),
      });
    }

    let update;
    if (!inProvided && !outProvided) {
      // 只改原因：不動任何時間與工時
      update = { sql: 'UPDATE attendance_records SET manual_reason = ?, manual_at = ? WHERE id = ?', params: [newReason, now, id] };
    } else {
      if (!outProvided) outMs = calc.parseStored(existing.clock_out, date);
      if (inMs === null || outMs === null) return res.status(400).json({ error: BAD_TIME_MSG });
      const bad = attendanceStore.validateTimes(inMs, outMs, Date.now());
      if (bad) return res.status(400).json({ error: bad });
      const durationMinutes = calc.minutesBetween(inMs, outMs);
      update = {
        sql: 'UPDATE attendance_records SET clock_in = ?, clock_out = ?, duration_minutes = ?, work_hours = ?, status = ?, clockout_missing = 0, manual_reason = ?, manual_at = ? WHERE id = ?',
        params: [
          inProvided ? new Date(inMs).toISOString() : existing.clock_in,
          outProvided ? new Date(outMs).toISOString() : existing.clock_out,
          durationMinutes,
          (durationMinutes / 60).toFixed(2),
          'OFFLINE',
          newReason,
          now,
          id,
        ],
      };
    }
    raw.prepare(update.sql).run(...update.params);

    const updated = raw.prepare('SELECT * FROM attendance_records WHERE id = ?').get(id);
    attendanceStore.audit(db, currentUser, 'ATTENDANCE_EDIT', {
      recordId: id,
      userId: existing.user_id,
      date: existing.date,
      before: attendanceStore.snapshot(existing),
      after: attendanceStore.snapshot(updated),
      reason: reason || null,
    });

    res.json({ success: true, record: attendanceStore.formatRecord(updated) });
  } catch (error) {
    console.error('Update manual attendance error:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});


// DELETE /:id - Delete attendance record
router.delete('/:id', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { id } = req.params;

    // Permission check - only BOSS, MANAGER, SUPERVISOR can delete
    if (currentUser.role !== 'BOSS' && currentUser.role !== 'MANAGER' && currentUser.role !== 'SUPERVISOR') {
      return res.status(403).json({ error: '權限不足' });
    }

    // Get existing record
    const existing = await dbCall(db, 'get', 'SELECT * FROM attendance_records WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: '記錄不存在' });
    }

    // SUPERVISOR 只能刪同部門「一般員工」的紀錄，不能刪自己的（與補登規則一致）
    if (currentUser.role === 'SUPERVISOR') {
      const targetUser = await dbCall(db, 'get', 'SELECT * FROM users WHERE id = ?', [existing.user_id]);
      const perm = attendanceStore.checkManagePermission(currentUser, targetUser);
      if (!perm.ok) return res.status(perm.status).json({ error: perm.error });
    }

    // 同步刪除，成功後留稽核（含整筆刪除前的內容，可供備查還原）
    const info = attendanceStore.getRawDb(db).prepare('DELETE FROM attendance_records WHERE id = ?').run(id);
    if (info.changes === 0) return res.status(404).json({ error: '記錄不存在' });
    attendanceStore.audit(
      db,
      currentUser,
      'ATTENDANCE_DELETE',
      { recordId: id, userId: existing.user_id, date: existing.date, before: existing, after: null },
      'DANGER'
    );

    console.log('[Attendance] Deleted record:', id, 'by:', currentUser.name);

    res.json({
      success: true,
      message: '打卡記錄已刪除'
    });

  } catch (error) {
    console.error('Delete attendance error:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});


// PUT /api/attendance/:id - 編輯打卡紀錄（只有 BOSS）
router.put('/:id', authenticateToken, async (req, res) => {
  try {
    const db = req.db;
    const currentUser = req.user;
    const { id } = req.params;
    const { clock_in, clock_out, notes } = req.body;

    if (currentUser.role !== 'BOSS') {
      return res.status(403).json({ error: '只有老闆可以編輯打卡記錄' });
    }

    const existing = await db.get('SELECT * FROM attendance_records WHERE id = ?', [id]);
    if (!existing) {
      return res.status(404).json({ error: '打卡記錄不存在' });
    }

    // 時間字串一律以營業時區（+8）解析（無時區者當 +8），新寫入存 UTC ISO
    let inMs = null;
    let outMs = null;
    if (clock_in) {
      inMs = calc.parseStored(String(clock_in), existing.date);
      if (inMs === null) return res.status(400).json({ error: BAD_TIME_MSG });
    }
    if (clock_out) {
      outMs = calc.parseStored(String(clock_out), existing.date);
      if (outMs === null) return res.status(400).json({ error: BAD_TIME_MSG });
    }

    // 佔位值不算下班：待補登紀錄的 clock_out 是複製 clock_in 的佔位值，
    // 送來的下班時間空白或等於原本的 clock_in（到分鐘）→ 視為沒提供下班
    const clockOutIgnored = attendanceStore.isPlaceholderOut(existing, clock_out ? outMs : null);

    let newIn = existing.clock_in;
    let newOut = existing.clock_out;
    let durationMinutes = existing.duration_minutes;
    let clearFlag = false;
    if (clock_in) newIn = new Date(inMs).toISOString();

    if (!clockOutIgnored) {
      if (clock_out) newOut = new Date(outMs).toISOString();
      const effIn = clock_in ? inMs : calc.parseStored(existing.clock_in, existing.date);
      const effOut = clock_out ? outMs : null;
      if (clock_in || clock_out) {
        // 有改時間才驗證（下班晚於上班、不超過 16 小時、不晚於現在）；沒有下班（仍未簽退）就不驗
        const finalOut = clock_out ? outMs : calc.parseStored(existing.clock_out, existing.date);
        if (finalOut !== null && effIn !== null) {
          const bad = attendanceStore.validateTimes(effIn, finalOut, Date.now());
          if (bad) return res.status(400).json({ error: bad });
        }
        if (clock_in && clock_out) {
          durationMinutes = calc.minutesBetween(inMs, outMs);
        } else if (effOut !== null && Number(existing.clockout_missing) === 1 && effIn !== null) {
          // 待補登紀錄補上有效下班：工時一併算出，旗標歸零
          durationMinutes = calc.minutesBetween(effIn, effOut);
        }
        if (Number(existing.clockout_missing) === 1 && clock_out) clearFlag = true;
      }
    }

    // 老闆編輯不動 is_manual／manual_by／manual_at；有送非空白的 notes 才寫進 manual_reason
    const note = typeof notes === 'string' ? notes.trim() : '';
    const raw = attendanceStore.getRawDb(db);
    raw
      .prepare(
        'UPDATE attendance_records SET clock_in = ?, clock_out = ?, duration_minutes = ?, clockout_missing = ?, manual_reason = ? WHERE id = ?'
      )
      .run(
        newIn,
        newOut,
        durationMinutes,
        clearFlag ? 0 : existing.clockout_missing === undefined ? 0 : existing.clockout_missing,
        note ? note : existing.manual_reason,
        id
      );

    const updated = await db.get('SELECT * FROM attendance_records WHERE id = ?', [id]);
    attendanceStore.audit(db, currentUser, 'ATTENDANCE_EDIT', {
      recordId: id,
      userId: existing.user_id,
      date: existing.date,
      before: attendanceStore.snapshot(existing),
      after: attendanceStore.snapshot(updated),
      reason: note || null,
      clockOutIgnored: clockOutIgnored && Boolean(clock_out) ? true : undefined,
    });

    const body = { message: '打卡記錄已更新', record: updated };
    if (clockOutIgnored) body.clockOutIgnored = true;
    res.json(body);

  } catch (error) {
    console.error('編輯打卡記錄錯誤:', error);
    res.status(500).json({ error: '伺服器內部錯誤' });
  }
});

exports.attendanceRoutes = router;
console.log('[Attendance V37.3] Module export complete. Exported as attendanceRoutes.');


